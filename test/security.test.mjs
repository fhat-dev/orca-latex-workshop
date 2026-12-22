// A document from someone else must not be able to run commands or write outside its build.
// Each hostile project tries to create a harmless PWNED marker.
import assert from 'node:assert/strict'
import { chmod, mkdir, mkdtemp, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { buildSnapshot } from '../worker/build.mjs'
import { compileDocument, isSafeRoot } from '../worker/compile.mjs'
import { chooseEngine } from '../worker/discover.mjs'
import { detectTools } from '../worker/tools.mjs'

const { tools, dirs } = await detectTools()
const needs = (...names) => names.every((name) => tools[name]) && process.platform !== 'win32' ? false : `${names.join(', ')} required`
const article = (body, preamble = '') => `\\documentclass{article}${preamble}\\begin{document}${body}\\end{document}\n`
const BIB = '@book{k,title={T},author={A B},year={2000},publisher={P}}\n'

async function project(t, files) {
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), 'orca-security-')))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const source = path.join(directory, 'source')
  await mkdir(source)
  for (const [name, text] of Object.entries(files)) await writeFile(path.join(source, name), text)
  const marks = async () => (await readdir(directory, { recursive: true })).filter((file) => path.basename(file).startsWith('PWNED'))
  // The failed build folder is deleted, so commands climb to `directory` before leaving a marker.
  const build = (root = 'main.tex', settings = {}, options) => buildSnapshot(path.join(directory, 'builds'), source, root, undefined, settings, options)
  return { directory, source, marks, build }
}

// From builds/<id>/{source,output} to the test's own folder.
const command = 'cd ..;cd ..;cd ..;touch PWNED'

test('latexmk refuses index names that would run a command', { skip: needs('latexmk', 'pdflatex') }, async (t) => {
  const name = 'a`' + command + '`.idx'
  const { build, marks } = await project(t, {
    'main.tex': `\\documentclass{article}\\newwrite\\w\\immediate\\openout\\w="${name}"\\immediate\\write\\w{\\string\\indexentry{a}{1}}\\immediate\\closeout\\w\\typeout{Writing index file ${name}}\\begin{document}hi\\end{document}\n`
  })
  const result = await build()
  assert.deepEqual(await marks(), [])
  assert.match(result.error, /file name that could run a command/)
})

test('latexmk ignores .aux and bibliography names that would run a command', { skip: needs('latexmk', 'pdflatex', 'bibtex') }, async (t) => {
  const { build, marks } = await project(t, {
    'refs.bib': BIB,
    'main.tex': `\\documentclass{article}\\makeatletter\\begin{document}\\cite{k}
\\immediate\\write\\@auxout{\\string\\@input{x;cd ..;touch PWNED1|}}
\\bibliographystyle{plain}\\bibliography{refs}
\\immediate\\write\\@auxout{\\string\\bibdata{k\`touch$IFS''PWNED2\`}}
\\immediate\\write\\@auxout{\\string\\bibdata{-x;touch$IFS''PWNED3;}}
\\end{document}\n`
  })
  const seen = []
  // Markers inside the build folder vanish with a failed build, so look while the files exist.
  const watch = setInterval(() => void marks().then((found) => seen.push(...found)).catch(() => {}), 50)
  await build().catch(() => {})
  clearInterval(watch)
  assert.deepEqual([...seen, ...await marks()], [])
})

for (const engine of ['pdflatex', 'xelatex', 'lualatex']) {
  for (const useLatexmk of [true, false]) {
    test(`${engine} ${useLatexmk ? 'with' : 'without'} latexmk refuses a main file name that would run a command`, { skip: needs(engine) }, async (t) => {
      const root = 'a`' + command + '`.tex'
      const { build, marks } = await project(t, { [root]: article('hi') })
      await assert.rejects(build(root, { engine, useLatexmk }), /Rename the main document/)
      assert.deepEqual(await marks(), [])
    })
  }
}

test('main document names', () => {
  for (const name of ['main.tex', 'résumé (final) v2, new.tex', "it's & more.tex", '章/主.tex', 'a;b|c.tex', '-dir/main.tex']) assert.ok(isSafeRoot(name), name)
  for (const name of ['a`id`.tex', 'a$(id).tex', 'a"b.tex', 'a\nb.tex', 'x\n/main.tex', '-shell-escape.tex', '-pdflatex=id;.tex', '&fmt.tex', '|id.tex']) assert.ok(!isSafeRoot(name), name)
})

for (const useLatexmk of [true, false]) {
  test(`Biber ${useLatexmk ? 'with' : 'without'} latexmk ignores the project's biber.conf`, { skip: needs('latexmk', 'pdflatex', 'biber') }, async (t) => {
    const { directory, source, build, marks } = await project(t, {
      'refs.bib': BIB,
      'main.tex': article('\\cite{k}\\printbibliography', '\\usepackage[backend=biber]{biblatex}\\addbibresource{refs.bib}')
    })
    for (const name of ['biber.conf', '.biber.conf']) {
      await writeFile(path.join(source, name), `<config><output_file>${directory}/PWNED.bbl</output_file><logfile>${directory}/PWNED</logfile></config>`)
    }
    const { revision, error } = await build('main.tex', { useLatexmk })
    assert.ok(revision, error)
    assert.deepEqual(await marks(), [])
  })
}

test('an inline diff does not run names from a document declared as ASCII', { skip: needs('latexdiff', 'pdflatex') }, async (t) => {
  const preamble = '\\usepackage[ascii]{inputenc}\\usepackage{verbatim}'
  const { directory, source, build, marks } = await project(t, { 'main.tex': article(`hi\n\\verbatiminput{x;cd ..;cd ..;touch PWNED|}\n`, preamble) })
  const old = path.join(directory, 'old.tex')
  await writeFile(old, article('hi\n', preamble))
  await build('main.tex', {}, { diffBase: old }).catch(() => {})
  assert.deepEqual(await marks(), [])
  // An ordinary ASCII document still gets its diff.
  await writeFile(path.join(source, 'main.tex'), article('hi there\n', preamble))
  const { revision, error } = await build('main.tex', {}, { diffBase: old })
  assert.ok(revision, error)
})

test('guarded latexmk still builds an index, citations and accented file names', { skip: needs('latexmk', 'pdflatex', 'bibtex') }, async (t) => {
  const { build } = await project(t, {
    'refs.bib': BIB,
    'Mémoire v2.tex': article('x\\index{x}\\cite{k}\\bibliographystyle{plain}\\bibliography{refs}\\printindex', '\\usepackage{makeidx}\\makeindex')
  })
  const { revision, error, issues } = await build('Mémoire v2.tex')
  assert.ok(revision, error)
  assert.deepEqual(issues.filter(({ severity }) => severity !== 'info'), [])
  const output = await readdir(path.dirname(revision.pdf))
  assert.ok(output.some((file) => file.endsWith('.ind')) && output.some((file) => file.endsWith('.bbl')))
})

test("the user's own latexmkrc still works", { skip: needs('latexmk', 'pdflatex') }, async (t) => {
  const { directory, source, build } = await project(t, {
    'main.tex': article('hi\\IfFileExists{\\jobname.gls}{\\input{\\jobname.gls}}{\\typeout{No file \\jobname.gls.}}',
      '\\newwrite\\w\\immediate\\openout\\w=\\jobname.glo\\immediate\\write\\w{made by a custom rule}\\immediate\\closeout\\w')
  })
  const { HOME, XDG_CONFIG_HOME } = process.env
  t.after(() => Object.assign(process.env, { HOME }, XDG_CONFIG_HOME === undefined ? {} : { XDG_CONFIG_HOME }))
  process.env.HOME = directory
  delete process.env.XDG_CONFIG_HOME
  const rc = path.join(directory, '.latexmkrc')
  await writeFile(rc, `add_cus_dep('glo', 'gls', 0, 'copy_glossary');
sub copy_glossary { return system("cp \\"$_[0].glo\\" \\"$_[0].gls\\""); }
`)
  // With and without a project rc file, which makes Workshop pass the user's rc itself.
  for (const projectRc of [false, true]) {
    if (projectRc) await writeFile(path.join(source, '.latexmkrc'), 'die "project rc ran";')
    const { revision, error } = await build()
    assert.ok(revision, error)
    assert.ok((await readdir(path.dirname(revision.pdf))).includes('main.gls'))
  }
  // Unquoted names cannot be made safe, so latexmk is not used.
  await writeFile(rc, '$quote_filenames = 0;')
  const run = await compileDocument({ root: path.join(source, 'main.tex'), engine: 'pdflatex', tools, tex: {}, searchDirs: dirs, outDir: path.join(directory, 'out'), useLatexmk: true, shellEscape: false })
  assert.ok(run.ok)
  assert.equal(run.usedLatexmk, false)
})

test('latexmk refuses generated names that read as options', { skip: needs('latexmk', 'pdflatex') }, async (t) => {
  const { build } = await project(t, {
    'main.tex': '\\documentclass{article}\\newwrite\\w\\immediate\\openout\\w="-oother.idx"\\immediate\\write\\w{\\string\\indexentry{a}{1}}\\immediate\\closeout\\w\\typeout{Writing index file -oother.idx}\\begin{document}hi\\end{document}\n'
  })
  assert.match((await build()).error, /file name that could run a command/)
})

test('a latexmk the guard does not know is not used', { skip: needs('pdflatex') }, async (t) => {
  const { directory, source } = await project(t, { 'main.tex': article('hi') })
  const latexmk = path.join(directory, 'latexmk')
  await writeFile(latexmk, '#!/bin/sh\necho "WORKSHOP-GUARD-UNSUPPORTED Run_subst"\nexit 1\n')
  await chmod(latexmk, 0o755)
  const run = await compileDocument({ root: path.join(source, 'main.tex'), engine: 'pdflatex', tools: { ...tools, latexmk }, tex: {}, searchDirs: dirs, outDir: path.join(directory, 'out'), useLatexmk: true, shellEscape: false })
  assert.ok(run.ok)
  assert.equal(run.usedLatexmk, false)
})

test('choosing the engine stays fast on hostile input', async (t) => {
  const { source } = await project(t, {})
  const file = path.join(source, 'main.tex')
  for (const [text, size] of [['\\usepackage{', 1e6], ['\\usepackage[', 1e6], ['\n', 1e6], ['%', 1e6], [' ', 1e6]]) {
    await writeFile(file, text.repeat(Math.ceil(size / text.length)))
    const started = performance.now()
    assert.equal(await chooseEngine(file, 'auto'), 'pdflatex')
    assert.ok(performance.now() - started < 3000, `${JSON.stringify(text)} took ${performance.now() - started} ms`)
  }
  await writeFile(file, '% !TEX program = xelatex \r\n\\documentclass{article}')
  assert.equal(await chooseEngine(file, 'auto'), 'xelatex')
  await writeFile(file, '\\documentclass{article}\n\\usepackage[no-math]{amsmath, fontspec}\n')
  assert.equal(await chooseEngine(file, 'auto'), 'xelatex')
})

for (const useLatexmk of [true, false]) {
  test(`% !TEX options values cannot run commands ${useLatexmk ? 'with' : 'without'} latexmk`, { skip: needs('latexmk', 'pdflatex', 'xelatex') }, async (t) => {
    const { source, build, marks } = await project(t, {})
    await Promise.all([
      ['pdflatex', '"-output-comment=$(cd ..;cd ..;touch PWNED1)"'], ['pdflatex', '-enc="x;cd ..;cd ..;touch PWNED2;"'],
      ['xelatex', '-papersize="a4;cd ..;cd ..;touch PWNED3;"'], ['xelatex', '"-papersize=a4`cd ..;cd ..;touch PWNED4`"']
    ].map(async ([engine, options], index) => {
      await writeFile(path.join(source, `m${index}.tex`), `% !TEX options = ${options}\n${article('hi')}`)
      const { revision, error, issues } = await build(`m${index}.tex`, { engine, useLatexmk, buildMagicOptions: true })
      assert.ok(revision, error)
      assert.match(issues[0].message, /Ignored .* from % !TEX options/)
    }))
    assert.deepEqual(await marks(), [])
  })
}

test('every file name works on Windows, as Orca requires to list the plugin', async (t) => {
  const { execFile } = await import('node:child_process')
  const { promisify } = await import('node:util')
  const cwd = new URL('..', import.meta.url)
  const listed = await promisify(execFile)('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd }).catch(() => null)
  if (!listed) return t.skip('not a Git checkout')
  const files = listed.stdout.split('\0').filter(Boolean)
  const reserved = /^(?:con|prn|aux|nul|clock\$|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³])(?:\..*)?$/i
  const bad = files.filter((file) => file.split('/').some((part) => reserved.test(part) || /[<>:"|?*\\]|[. ]$/.test(part)))
  assert.deepEqual(bad, [])
  assert.equal(new Set(files.map((file) => file.toLowerCase())).size, files.length, 'no two names differ only in case')
})
