import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { describe, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { buildSnapshot } from '../worker/build.mjs'
import { compileFromLast } from '../worker/reuse.mjs'
import { Session } from '../worker/session.mjs'
import { detectTools } from '../worker/tools.mjs'

const { tools } = await detectTools()
const skip = tools.latexmk && tools.pdflatex ? false : 'latexmk and pdfLaTeX required'

async function project(t, files, settings = {}) {
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), 'orca-reuse-')))
  const source = path.join(directory, 'source')
  t.after(() => rm(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 20 }))
  const write = async (changes) => {
    for (const [name, text] of Object.entries(changes)) {
      await mkdir(path.dirname(path.join(source, name)), { recursive: true })
      await writeFile(path.join(source, name), text)
    }
  }
  await write(files)
  let count = 0
  const build = async (options) => {
    const result = await buildSnapshot(path.join(directory, 'builds-' + count++), source, 'main.tex', undefined, settings, options)
    assert.ok(result.revision, result.error)
    return result
  }
  /** Saves `changes` and checks the live rebuild against a clean one, page for page. */
  const save = async (last, changes) => {
    await write(changes)
    const [live, clean] = await Promise.all([build({ live: true, last: last.build }), build()])
    assert.deepEqual(await contents(live), await contents(clean))
    return live
  }
  return { directory, source, write, build, save }
}

const hasPdftotext = await promisify(execFile)('pdftotext', ['-v']).then(() => true, () => false)

/** What a reader sees: the text with its layout, and the auxiliary files TeX settled on. */
async function contents({ revision }) {
  const output = path.dirname(revision.pdf)
  const used = await readFile(path.join(output, 'main.fls'), 'utf8')
  const read = (extension) => used.includes('/main' + extension + '\n') ? readFile(path.join(output, 'main' + extension), 'utf8') : null
  const pdf = await readFile(revision.pdf, 'latin1')
  return {
    pages: pdf.match(/\/Type\s*\/Page\b/g)?.length, size: pdf.length,
    text: hasPdftotext ? (await promisify(execFile)('pdftotext', ['-bbox', revision.pdf, '-'])).stdout.replace(/<meta[^>]*>/g, '') : null,
    aux: await read('.aux'), toc: await read('.toc'), bbl: await read('.bbl')
  }
}

const article = (body, preamble = '') => `\\pdfinfoomitdate=1 \\pdftrailerid{} \\pdfsuppressptexinfo=-1
\\documentclass{article}
${preamble}
\\begin{document}
\\tableofcontents
${body}
\\end{document}
`
const paragraphs = (count) => 'Some words that fill the page with text again and again. '.repeat(12).concat('\n\n').repeat(count)

/** A session whose builds run one at a time. `run(automatic)` tells whether the build reused files. */
async function open(t) {
  const { directory, source, write } = await project(t, { 'main.tex': article('\\section{One}Text.') })
  const session = new Session({ workspace: { path: source }, root: 'main.tex', directory: path.join(directory, 'store'), settings: { autoCompile: false } })
  t.after(() => session.close())
  await session.open({ build: false })
  const run = async (automatic) => {
    const number = session.buildNumber
    session.pending = { automatic, due: 0 }
    session.armBuild()
    while (session.buildNumber === number) await delay(20)
    return session.reused
  }
  return { session, write, run }
}

describe('live rebuilds', { concurrency: 2 }, () => {
test('a live rebuild gives the same PDF as a clean build', { skip }, async (t) => {
  const { build, save } = await project(t, {
    'main.tex': article(`\\section{One}See page~\\pageref{two}.\n\n${paragraphs(4)}\\section{Two}\\label{two}Text.`)
  })
  const first = await build({ live: true })
  assert.equal(first.reused, false)
  const words = await save(first, { 'main.tex': article(`\\section{One}Look at page~\\pageref{two}.\n\n${paragraphs(4)}\\section{Two}\\label{two}Text.`) })
  assert.equal(words.reused, true)
  // Section Two moves to another page: its number, the contents and the reference must follow.
  const moved = await save(words, { 'main.tex': article(`\\section{Uno}See page~\\pageref{two}.\n\n${paragraphs(14)}\\section{Two}\\label{two}Text.`) })
  assert.equal(moved.reused, true)
  // A chapter's own .aux and an undefined reference are the same too.
  const chapter = await save(moved, { 'part/chapter.tex': '\\section{Three}\\label{three}', 'main.tex': article('\\include{part/chapter}\\ref{three} \\ref{missing}') })
  assert.ok(chapter.issues.some(({ message }) => /missing/.test(message)))
  // Nothing of the removed contents list or chapter is left behind.
  await save(chapter, { 'main.tex': article('Short.').replace('\\tableofcontents', '') })
})

test('a new citation reuses files, and a changed bibliography is built from scratch', { skip: skip || !tools.bibtex }, async (t) => {
  const bib = (title) => `@book{knuth, author={Donald Knuth}, title={${title}}, year={1984}, publisher={AW}}
@book{lamport, author={Leslie Lamport}, title={LaTeX}, year={1994}, publisher={AW}}\n`
  const main = (body) => article(`${body}\\cite{nobody}\\bibliographystyle{plain}\\bibliography{refs}`)
  const { build, save } = await project(t, { 'main.tex': main('One \\cite{knuth}.'), 'refs.bib': bib('The TeXbook') })
  const first = await build({ live: true })
  const words = await save(first, { 'main.tex': main('Uno \\cite{knuth}.') })
  assert.equal(words.reused, true)
  // BibTeX was not due again, but what it said about the unknown entry still holds.
  assert.ok(words.issues.some(({ message }) => /database entry for "nobody"/.test(message)), JSON.stringify(words.issues))
  const cited = await save(words, { 'main.tex': main('Uno \\cite{knuth} \\cite{lamport}.') })
  assert.equal(cited.reused, true)
  assert.match((await contents(cited)).bbl, /Lamport/)
  const entry = await save(cited, { 'refs.bib': bib('Another title') })
  assert.equal(entry.reused, false)
  assert.match((await contents(entry)).bbl, /Another title/)
  // Without the bibliography, BibTeX and its warnings have to go too.
  assert.equal((await save(entry, { 'main.tex': article('Uno.') })).reused, false)
})

test('sources that write their own files are never rebuilt from earlier ones', { skip }, async (t) => {
  const main = (text) => `\\begin{filecontents}{\\jobname.toc.tex}\n${text}\n\\end{filecontents}\n` + article('\\input{\\jobname.toc}')
  const { build, save } = await project(t, { 'main.tex': main('First.') })
  const first = await build({ live: true })
  assert.equal(first.build, null)
  assert.equal((await save(first, { 'main.tex': main('Second.') })).reused, false)
})

test('a broken earlier file is repaired', { skip }, async (t) => {
  const { build, save } = await project(t, { 'main.tex': article('\\section{One}Text.') })
  const first = await build({ live: true })
  await writeFile(path.join(first.build.output, 'main.aux'), '\\relax\n\\undefinedInAux\n')
  const repaired = await save(first, { 'main.tex': article('\\section{One}More text.') })
  assert.ok(!(await contents(repaired)).aux.includes('undefinedInAux'))
})

test('files that a package or the document writes for itself are followed', { skip }, async (t) => {
  const write = (file, text) => `\\immediate\\openout\\own=${file} \\immediate\\write\\own{${text}}\\immediate\\closeout\\own `
  // Written, then read in the same pass, as the comment package does it.
  const cut = (text) => article(`\\newwrite\\own ${write('comment.cut', text)}\\input{comment.cut}`)
  // Read at the start and written at the end: the number is right one pass later.
  const total = (sections) => article(`\\newwrite\\own\\def\\total{unknown}\\InputIfFileExists{\\jobname.own}{}{}Parts: \\total.
${'\\section{Part}'.repeat(sections)}${write('\\jobname.own', '\\string\\gdef\\string\\total{\\arabic{section}}')}`)
  // The bibliography comes from the document too. BibTeX would still find it when it is no longer written.
  const bib = (body) => article(`${body}\\cite{note}\\bibliographystyle{plain}\\bibliography{notes}`)
  const notes = (title) => bib('\\newwrite\\own ' + write('notes.bib', `@book{note, author={A. Name}, title={${title}}, publisher={House}, year={2001}}`))
  for (const [versions, reused] of [
    [[cut('River.'), cut('Harbor.'), cut('Harbor and more.')], [true, true]],
    [[total(2), total(3), total(3).replace('Parts', 'Sections')], [true, true]],
    // Something the document keeps from the PDF of its last pass can't be followed.
    [['One', 'Two'].map((word) => article(`\\IfFileExists{\\jobname.pdf}{Again}{First} ${word}`)), [false]],
    ...tools.bibtex ? [[[notes('River'), notes('Ocean'), bib('')], [true, false]]] : []
  ]) {
    const { build, save } = await project(t, { 'main.tex': versions[0] })
    let last = await build({ live: true })
    for (const [index, text] of versions.slice(1).entries()) {
      last = await save(last, { 'main.tex': text })
      assert.equal(last.reused, reused[index], text)
    }
  }
})

test('a file that Lua code keeps beside the sources is not missed', { skip: skip || !tools.lualatex }, async (t) => {
  const main = (word) => `\\documentclass{article}\\begin{document}\\tableofcontents\\section{One}${word}
\\directlua{local f = io.open("state.txt") tex.print(f and "Again" or "First") f = io.open("state.txt", "w") f:close()}\\end{document}`
  const { build, save } = await project(t, { 'main.tex': main('Text.') }, { engine: 'lualatex' })
  assert.equal((await save(await build({ live: true }), { 'main.tex': main('Words.') })).reused, false)
})

test('files of an earlier build that break the new one are left behind', { skip }, async (t) => {
  const { build, save, write } = await project(t, { 'main.tex': article('\\section{\\product}Text.', '\\DeclareRobustCommand{\\product}{Compass}') })
  const first = await build({ live: true })
  // The earlier table of contents uses a command that the document no longer has: TeX stops there.
  const renamed = await save(first, { 'main.tex': article('\\section{Compass}Text.') })
  assert.deepEqual([renamed.reused, renamed.missedReuse], [false, true])
  assert.ok(!renamed.issues.some(({ severity }) => severity === 'error'))
  // The outline that hyperref writes has no use without it.
  await write({ 'main.tex': article('\\section{Compass}Text.', '\\usepackage{hyperref}') })
  const outline = await build({ live: true })
  const plain = await save(outline, { 'main.tex': article('\\section{Compass}Text.') })
  assert.equal(plain.reused, true)
  assert.equal((await save(plain, { 'main.tex': article('\\section{Compass}Words.') })).reused, true)
})

test('the index follows its entries, and a list of todos is no obstacle', { skip }, async (t) => {
  // The list is written as the todonotes package does it.
  const todos = '\\makeatletter\\@starttoc{tdo}\\newcommand\\l@todo[2]{#1}\\addcontentsline{tdo}{todo}{Check this}'
  const main = (body) => article(`${todos} ${body}\\printindex`, '\\usepackage{makeidx}\\makeindex')
  const { build, save } = await project(t, { 'main.tex': main('Text\\index{river}.') })
  const first = await build({ live: true })
  const more = await save(first, { 'main.tex': main('Text\\index{river}\\index{harbor}.') })
  const none = await save(more, { 'main.tex': main('Text.') })
  const words = await save(none, { 'main.tex': main('Words.') })
  assert.deepEqual([more, none, words].map(({ reused }) => reused), [true, true, true])
})

test('a file that only an earlier version wrote is not read again', { skip }, async (t) => {
  const index = '\\usepackage{makeidx}'
  for (const [before, after] of [
    // The references to the chapter that is left out are unknown in a clean build.
    [article('\\include{one}\\include{two}\\ref{two}'), article('\\include{one}\\include{two}\\ref{two}', '\\includeonly{one}')],
    [article('Text\\index{river}.\\printindex', index + '\\makeindex'), article('Text\\index{river}.\\printindex', index)]
  ]) {
    const { build, save } = await project(t, { 'main.tex': before, 'one.tex': '\\section{One}', 'two.tex': '\\section{Two}\\label{two}' })
    assert.equal((await save(await build({ live: true }), { 'main.tex': after })).reused, false)
  }
})

test('an old index that latexmk left in place is not used', async (t) => {
  const { directory } = await project(t, {})
  const [last, build] = ['last', 'new'].map((name) => ({ key: 'same', name: 'main', base: path.join(directory, name), source: directory, snapshot: directory, output: path.join(directory, name) }))
  // latexmk 4.77 does this when the last entry is removed.
  const write = async (output, entries) => {
    await mkdir(output, { recursive: true })
    for (const [name, text] of Object.entries({ 'main.aux': '\\relax', 'main.idx': entries, 'main.ind': 'river, 1', 'main.fdb_latexmk': '', 'main.fls': `PWD ${output}\nINPUT main.aux\nOUTPUT main.aux\nOUTPUT main.idx\nINPUT main.ind\n` })) {
      await writeFile(path.join(output, name), text)
    }
    return { ok: true, steps: [{ tool: 'latexmk', code: 0, passes: 1 }] }
  }
  await write(last.output, '\\indexentry{river}{1}')
  assert.ok(await compileFromLast({ last, build, compile: () => write(build.output, '\\indexentry{river}{2}') }))
  assert.equal(await compileFromLast({ last, build, compile: () => write(build.output, '') }), null)
})

test('latexmk compares a file by content when it was written again within a second', { skip: !tools.latexmk }, async (t) => {
  const { directory } = await project(t, {})
  const file = path.join(directory, 'main.aux')
  // Stands in for latexmk before 4.82, whose times are whole seconds: what it knows of a file stays.
  const script = `sub Run_subst {} sub kpsewhich {} sub do_cusdep {} sub parse_aux1 {}
    sub fdb_get { my $file = shift; $fdb_current{$file} //= do { open(my $in, '<', $file); <$in> } }
    sub put { open(my $out, '>', $ARGV[1]); print $out shift; close $out }
    put('old'); fdb_get($ARGV[1]); do $ARGV[0]; put('new'); print fdb_get($ARGV[1]);`
  const guard = fileURLToPath(new URL('../worker/latexmk-guard.pl', import.meta.url))
  assert.equal((await promisify(execFile)('perl', ['-e', script, guard, file])).stdout, 'new')
})

test('whatever goes wrong in the attempt leads to a build from scratch, only a stop does not', async (t) => {
  const { directory } = await project(t, {})
  const last = { key: 'same', base: path.join(directory, 'last'), output: path.join(directory, 'last'), name: 'main' }
  const build = { key: 'same', base: path.join(directory, 'new'), output: path.join(directory, 'new'), name: 'main' }
  await mkdir(last.output)
  for (const [name, text] of Object.entries({ 'main.aux': '\\relax', 'main.fdb_latexmk': '', 'main.fls': `PWD ${last.output}\nOUTPUT main.aux\n` })) {
    await writeFile(path.join(last.output, name), text)
  }
  const failed = { ok: false, steps: [{ tool: 'latexmk', code: -1 }] }
  const attempt = (compile, signal) => compileFromLast({ last, build, compile, signal })
  assert.equal(await attempt(async () => { throw new Error('No disk space') }), null)
  assert.equal(await attempt(async () => ({ ok: false, steps: [{ tool: 'latexmk', code: -1, timedOut: true }] })), null)
  assert.equal(await attempt(async () => failed), null)
  assert.equal(await attempt(async () => failed, AbortSignal.abort()), failed)
  await assert.rejects(attempt(async () => { throw new Error('Stopped') }, AbortSignal.abort()), /Stopped/)
})

test('only automatic rebuilds of the preview reuse files, and a failed one keeps the last good files', { skip }, async (t) => {
  const { session, write, run } = await open(t)
  assert.equal(await run(true), false)
  await write({ 'main.tex': article('\\section{One}Other text.') })
  assert.equal(await run(true), true)
  await write({ 'main.tex': article('\\undefinedHere') })
  await run(true)
  assert.equal(session.status, 'failed')
  assert.match(session.error, /Undefined control sequence/)
  await write({ 'main.tex': article('\\section{One}Fixed text.') })
  assert.equal(await run(true), true)
  assert.equal(session.status, 'ready')
  const kept = session.latest.id
  const inLatest = () => path.dirname(session.latest.snapshot) === session.lastBuild.base
  // A Rebuild with the same result is removed again, and the next one starts from the kept files.
  assert.equal(await run(false), false)
  assert.equal(session.latest.id, kept)
  assert.ok(inLatest())
  await write({ 'main.tex': article('\\section{One}New text.') })
  assert.equal(await run(true), true)
  assert.ok(inLatest())
  // A stopped build changes nothing for the next one, and other settings start from scratch.
  await write({ 'main.tex': article('\\section{One}Stopped text.') })
  const stopped = run(true)
  while (session.status !== 'building') await delay(2)
  session.stopBuild()
  await stopped
  assert.ok(session.stopped)
  assert.equal(await run(true), true)
  session.updateSettings({ autoCompile: false, engine: 'pdflatex', badboxes: 'none' })
  assert.equal(await run(true), false)
})

test('an error that stays costs three attempts, and the build that repairs it allows them again', { skip }, async (t) => {
  const { session, write, run } = await open(t)
  await run(true)
  const misses = []
  for (let save = 0; save < 5; save += 1) {
    await write({ 'main.tex': article(`\\undefinedHere ${save}`) })
    await run(true)
    misses.push(session.missedReuse)
  }
  assert.deepEqual(misses, [1, 2, 3, 3, 3])
  for (const [text, reused] of [['Repaired', false], ['Changed', true]]) {
    await write({ 'main.tex': article(`\\section{One}${text} text.`) })
    assert.equal(await run(true), reused)
    assert.deepEqual([session.status, session.missedReuse], ['ready', 0])
  }
})
})
