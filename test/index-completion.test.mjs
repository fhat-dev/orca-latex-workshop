import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { parseAux, readAux } from '../worker/index/aux-file.mjs'
import { parseBib } from '../worker/index/bib.mjs'
import { cleanTex, readGroup, readOptional } from '../worker/index/tex.mjs'
import { documentArgs, indexProject } from '../worker/project-index.mjs'
import { registerCompletion } from '../worker/completion.mjs'
import { atShortcuts, complete, describeNumber, fold, openEnvironment, packageFilter, relativePath, shortAuthors } from '../editor/features/completion-sources.js'
import { latexCompletion } from '../editor/features/completion.js'
import { EditorState, StreamLanguage, stex } from '../editor/vendor/codemirror.mjs'

/** Runs the editor's completion source the way CodeMirror would, with `|` marking the cursor. */
async function editorCompletion(text, request = () => sample, enabled) {
  const pos = text.indexOf('|')
  const state = EditorState.create({
    doc: text.replace('|', ''),
    extensions: [StreamLanguage.define(stex), latexCompletion({ request, enabled })]
  })
  const sources = state.languageDataAt('autocomplete', pos).filter((item) => typeof item === 'function')
  assert.equal(sources.length, 1)
  return sources[0]({ state, pos, explicit: false, aborted: false })
}

async function project(t, files) {
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), 'orca-latex-index-')))
  t.after(() => rm(directory, { recursive: true, force: true }))
  for (const [name, content] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(directory, name)), { recursive: true })
    await writeFile(path.join(directory, name), content)
  }
  return directory
}

test('cleanTex removes comments and verbatim content but keeps line numbers', () => {
  const source = [
    'a % comment \\label{no}',
    '50\\% kept \\label{yes}',
    '\\\\% after a line break',
    '\\begin{verbatim}',
    '\\label{hidden}',
    '\\end{verbatim} \\label{after}',
    '\\verb|\\label{inline}| % \\begin{verbatim}',
    '\\label{last}'
  ].join('\r\n')
  const clean = cleanTex(source)
  const lines = clean.split('\n')
  assert.equal(lines.length, 8)
  assert.equal(lines[0], 'a ')
  assert.match(lines[1], /\\label\{yes\}/)
  assert.equal(lines[2], '\\\\')
  assert.equal(lines[4], '')
  assert.match(lines[5], /\\end\{verbatim\} \\label\{after\}/)
  assert.doesNotMatch(lines[6], /inline/)
  assert.match(lines[7], /\\label\{last\}/)
})

test('argument readers balance braces and brackets', () => {
  assert.deepEqual(readGroup('  {a{b}\\}c} rest', 0), { value: 'a{b}\\}c', end: 11 })
  assert.equal(readGroup('x{a}', 0), null)
  assert.deepEqual(readOptional('[a={x]y}, b]{c}', 0), { value: 'a={x]y}, b', end: 12 })
  assert.deepEqual(documentArgs('s m O{default} m'), { args: 4, mandatory: 2, optional: true })
  assert.deepEqual(documentArgs('m m'), { args: 2, mandatory: 2 })
})

test('parseBib reads entries, strings, concatenation and skips comments', () => {
  const entries = parseBib([
    '@string{ acm = "ACM Press" }',
    '@comment{ @article{ignored, title={x}} }',
    '@Article{knuth84,',
    '  author = {Donald E. Knuth},',
    '  title = "{Literate} Programming",',
    '  publisher = acm # { New York},',
    '  year = 1984, month = jan,',
    '}',
    '@book(lamport, title = {\\LaTeX{}: A Document', '   Preparation System}, year={1994})',
    '@misc{broken'
  ].join('\n'), 'refs.bib')
  assert.equal(entries.length, 2)
  assert.deepEqual(entries[0], {
    key: 'knuth84', type: 'article', file: 'refs.bib', line: 3,
    fields: { author: 'Donald E. Knuth', title: '{Literate} Programming', publisher: 'ACM Press New York', year: '1984', month: 'January' }
  })
  assert.equal(entries[1].key, 'lamport')
  assert.equal(entries[1].line, 9)
  assert.equal(entries[1].fields.title, '\\LaTeX{}: A Document Preparation System')
})

test('parseAux reads label numbers, hyperref types and contents lines', () => {
  const aux = parseAux([
    '\\relax',
    '\\newlabel{sec:intro}{{1}{1}{Introduction}{section.1}{}}',
    '\\newlabel{sec:intro@cref}{{[section][1][]1}{[1][1][]1}}',
    '\\newlabel{eq:main}{{2.1}{3}}',
    '\\@writefile{toc}{\\contentsline {section}{\\numberline {1}Introduction}{1}{section.1}\\protected@file@percent }',
    '\\@writefile{lof}{\\contentsline {figure}{\\numberline {1}{\\ignorespaces A plot}}{2}}',
    '\\@input{chapters/one.aux}'
  ].join('\n'))
  assert.deepEqual(aux.labels.get('sec:intro'), { number: '1', page: '1', type: 'section' })
  assert.deepEqual(aux.labels.get('eq:main'), { number: '2.1', page: '3' })
  assert.equal(aux.labels.has('sec:intro@cref'), false)
  assert.deepEqual(aux.contents.map(({ list, type, number }) => [list, type, number]), [['toc', 'section', '1'], ['lof', 'figure', '1']])
  assert.deepEqual(aux.inputs, ['chapters/one.aux'])
})

test('indexProject follows inputs and collects the project index', async (t) => {
  const root = await project(t, {
    'main.tex': [
      '\\documentclass[11pt]{article}',
      '\\usepackage[utf8]{inputenc}',
      '\\usepackage{amsmath, graphicx}',
      '\\graphicspath{{figs/}}',
      '\\newcommand{\\R}{\\mathbb{R}}',
      '\\newcommand\\pair[2][x]{(#1,#2)\\label{template#1}}',
      '\\DeclareMathOperator{\\argmax}{arg\\,max}',
      '\\NewDocumentCommand{\\norm}{s m}{\\lVert #2\\rVert}',
      '\\newenvironment{note}[1]{\\par #1}{\\par}',
      '\\newtheorem{theorem}{Theorem}',
      '\\newglossaryentry{tex}{name={TeX}, description={A typesetting system}}',
      '\\newacronym{gpu}{GPU}{graphics processing unit}',
      '\\begin{document}',
      '\\section[Intro]{Introduction to \\TeX}\\label{sec:intro}',
      '% \\input{ignored}',
      '\\input{chapters/one}',
      '\\input chapters/two',
      '\\import{parts/}{three}',
      '\\include{missing}',
      '\\begin{figure}',
      '  \\includegraphics[width=3cm]{plot}',
      '  \\caption{A \\emph{plot}}\\label{fig:plot}',
      '\\end{figure}',
      '\\bibliography{refs,absent}',
      '\\end{document}'
    ].join('\n'),
    'chapters/one.tex': '\\section*{Unnumbered}\n\\begin{equation}\\label{eq:one}x\\end{equation}\n\\input{chapters/one}\n',
    'chapters/two.tex': '\\subsection{Two}\\label{sec:two}\n',
    'parts/three.tex': '\\input{four}\n',
    'parts/four.tex': '\\label{four}\n',
    'figs/plot.pdf': '%PDF',
    'refs.bib': '@book{knuth, title={The TeXbook}, author={Knuth}, year={1984}}\n'
  })
  const index = await indexProject({ root, rootFile: 'main.tex' })
  assert.deepEqual(index.files.map(({ path, kind }) => [path, kind]), [
    ['main.tex', 'tex'], ['chapters/one.tex', 'tex'], ['chapters/two.tex', 'tex'],
    ['parts/three.tex', 'tex'], ['parts/four.tex', 'tex'], ['refs.bib', 'bib']
  ])
  assert.deepEqual(index.labels.map(({ name, file, line }) => [name, file, line]), [
    ['sec:intro', 'main.tex', 14], ['eq:one', 'chapters/one.tex', 2], ['sec:two', 'chapters/two.tex', 1],
    ['four', 'parts/four.tex', 1], ['fig:plot', 'main.tex', 22]
  ])
  assert.equal(index.labels[0].context, '\\section[Intro]{Introduction to \\TeX}\\label{sec:intro}')
  assert.deepEqual(index.macros.map(({ name, args, mandatory }) => [name, args, mandatory]), [
    ['R', 0, 0], ['pair', 2, 1], ['argmax', 0, 0], ['norm', 2, 1]
  ])
  assert.equal(index.macros[0].definition, '\\mathbb{R}')
  assert.deepEqual(index.packages.map(({ name, options }) => [name, options]), [['inputenc', 'utf8'], ['amsmath', ''], ['graphicx', '']])
  assert.deepEqual(index.documentClass, { name: 'article', options: '11pt', file: 'main.tex', line: 1 })
  assert.deepEqual(index.environments.map(({ name }) => name), ['note', 'theorem'])
  assert.deepEqual(index.sections.map(({ level, title, starred, short }) => [level, title, starred, short]), [
    [2, 'Introduction to \\TeX', false, 'Intro'], [2, 'Unnumbered', true, undefined], [3, 'Two', false, undefined]
  ])
  assert.deepEqual(index.floats, [{ kind: 'figure', caption: 'A \\emph{plot}', label: 'fig:plot', file: 'main.tex', line: 20, order: 3 }])
  assert.deepEqual(index.graphics, [{ path: 'plot', file: 'main.tex', line: 21, resolved: 'figs/plot.pdf' }])
  assert.deepEqual(index.graphicsPaths, ['figs/'])
  assert.deepEqual(index.glossary.map(({ name, text, description }) => [name, text, description]), [
    ['tex', 'TeX', 'A typesetting system'], ['gpu', 'GPU', 'graphics processing unit']
  ])
  assert.deepEqual(index.bib.map(({ key, file, line }) => [key, file, line]), [['knuth', 'refs.bib', 1]])
  assert.deepEqual(index.missing.map(({ path, line }) => [path, line]), [['missing', 19], ['absent.bib', 24]])
  // The cyclic \\input in chapters/one.tex is not followed again.
  assert.deepEqual(index.includes, [
    { file: 'main.tex', line: 16, name: 'chapters/one', target: 'chapters/one.tex' },
    { file: 'main.tex', line: 17, name: 'chapters/two', target: 'chapters/two.tex' },
    { file: 'main.tex', line: 18, name: 'three', target: 'parts/three.tex' },
    { file: 'parts/three.tex', line: 1, name: 'four', target: 'parts/four.tex' }
  ])
})

test('indexProject reads unsaved text from overrides instead of the saved file', async (t) => {
  const root = await project(t, {
    'main.tex': '\\documentclass{article}\n\\input{ch}\n',
    'ch.tex': '\\label{saved}\n',
    'refs.bib': '@misc{saved, title={x}}\n'
  })
  const index = await indexProject({
    root, rootFile: 'main.tex',
    overrides: { 'ch.tex': '\n\\label{unsaved}\n\\bibliography{refs}\n', 'refs.bib': '@misc{draft, title={y}}\n' }
  })
  assert.deepEqual(index.labels.map(({ name, line }) => [name, line]), [['unsaved', 2]])
  assert.deepEqual(index.bib.map(({ key }) => key), ['draft'])
})

test('indexProject adds numbers from the build aux, including chapter aux files', async (t) => {
  const root = await project(t, {
    'main.tex': [
      '\\documentclass{book}',
      '\\begin{document}',
      '\\chapter{Start}\\label{ch:start}',
      '\\section{Methods \\& data}',
      '\\section{\\Name{} results}',
      '\\begin{table}\\caption{Scores}\\end{table}',
      '\\end{document}'
    ].join('\n'),
    'out/main.aux': [
      '\\newlabel{ch:start}{{1}{1}{Start}{chapter.1}{}}',
      '\\@writefile{toc}{\\contentsline {chapter}{\\numberline {1}Start}{1}{chapter.1}}',
      '\\@input{part.aux}'
    ].join('\n'),
    'out/part.aux': [
      '\\@writefile{toc}{\\contentsline {section}{\\numberline {1.1}Methods \\& data}{1}}',
      '\\@writefile{toc}{\\contentsline {section}{\\numberline {1.2}Ada results}{2}}',
      '\\@writefile{lot}{\\contentsline {table}{\\numberline {1.1}{\\ignorespaces Scores}}{2}}'
    ].join('\n')
  })
  const index = await indexProject({ root, rootFile: 'main.tex', auxFile: path.join(root, 'out', 'main.aux') })
  assert.deepEqual(index.labels.map(({ name, number, type }) => [name, number, type]), [['ch:start', '1', 'chapter']])
  assert.deepEqual(index.sections.map(({ number }) => number), ['1', '1.1', '1.2'])
  assert.equal(index.floats[0].number, '1.1')
})

test('indexProject keeps inputs inside the worktree and honours limits and cancellation', async (t) => {
  const outside = await project(t, { 'secret.tex': '\\label{secret}\n', 'other.bib': '@misc{b, title={y}}\n' })
  const root = await project(t, {
    'main.tex': '\\documentclass{article}\n\\input{../' + path.basename(outside) + '/secret}\n\\input{link}\n\\bibliography{big,other}\n',
    'big.bib': '@misc{a, title={x}}\n' + ' '.repeat(4096)
  })
  await symlink(path.join(outside, 'secret.tex'), path.join(root, 'link.tex'))
  await symlink(path.join(outside, 'other.bib'), path.join(root, 'other.bib'))
  const index = await indexProject({ root, rootFile: 'main.tex', bibMaxBytes: 1024 })
  assert.deepEqual(index.labels, [])
  assert.deepEqual(index.bib, [])
  assert.deepEqual(index.missing.map(({ path: file, reason }) => [path.basename(file), reason]), [
    ['secret', undefined], ['link', undefined], ['big.bib', 'too large'], ['other.bib', undefined]
  ])
  await assert.rejects(indexProject({ root, rootFile: '../x.tex' }), /inside this worktree/)
  const controller = new AbortController()
  controller.abort(new Error('stop'))
  await assert.rejects(indexProject({ root, rootFile: 'main.tex', signal: controller.signal }), /stop/)
})

function completionWorker(sessions, settings = {}) {
  const handlers = new Map()
  registerCompletion({ panels: { handle: (name, handler) => handlers.set(name, handler) } }, {
    session: async (key) => sessions.get(key) ?? null, settings: () => settings
  })
  return handlers.get('complete.index')
}

test('complete.index serves a cached, trimmed index for a review session', async (t) => {
  const root = await project(t, {
    'paper/main.tex': '\\documentclass{article}\n\\begin{document}\n\\label{one}\n\\cite{k}\n\\bibliography{refs}\n\\end{document}\n',
    'paper/refs.bib': '@article{k, title={T}, author={A}, year={2020}, abstract={long text}, note={N}}\n',
    'paper/fig.png': '',
    'node_modules/x.tex': ''
  })
  let touched = 0
  const session = { workspace: { path: root }, root: path.join('paper', 'main.tex'), signal: undefined, latest: null, touch: () => { touched += 1 } }
  const handler = completionWorker(new Map([['k1', session]]), { completeCitationFields: 'author note' })
  const payload = await handler({ key: 'k1' })
  assert.equal(touched, 1)
  assert.equal(payload.rootDir, 'paper')
  assert.deepEqual(payload.labels.map(({ name }) => name), ['one'])
  assert.deepEqual(payload.bib[0].fields, { title: 'T', author: 'A', year: '2020', note: 'N' })
  assert.deepEqual(payload.settings.citationFields, ['author', 'note'])
  assert.deepEqual(payload.paths, ['paper/fig.png', 'paper/main.tex', 'paper/refs.bib'])
  assert.equal(await handler({ key: 'k1' }), payload)
  // A client that names its version is told when nothing changed.
  assert.match(payload.version, /^[0-9a-f]{32}$/)
  assert.deepEqual(await handler({ key: 'k1', version: payload.version }), { unchanged: true, version: payload.version })
  assert.equal(await handler({ key: 'k1', version: 'older' }), payload)
  // The index is reused while the indexed files are unchanged, and rebuilt when one changes.
  const realNow = Date.now
  t.after(() => { Date.now = realNow })
  Date.now = () => realNow() + 5000
  assert.equal(await handler({ key: 'k1' }), payload)
  await writeFile(path.join(root, 'paper/main.tex'), '\\documentclass{article}\n\\label{two}\n')
  Date.now = () => realNow() + 10_000
  const changed = await handler({ key: 'k1', version: payload.version })
  assert.deepEqual(changed.labels.map(({ name }) => name), ['two'])
  assert.notEqual(changed.version, payload.version)
  // A missing input that appears is noticed before the periodic rescan, through its folder.
  await writeFile(path.join(root, 'paper/main.tex'), '\\documentclass{article}\n\\label{two}\n\\input{chap}\n')
  Date.now = () => realNow() + 15_000
  assert.deepEqual((await handler({ key: 'k1' })).labels.map(({ name }) => name), ['two'])
  await new Promise((resolve) => setTimeout(resolve, 20))
  await writeFile(path.join(root, 'paper/chap.tex'), '\\label{chap}\n')
  Date.now = () => realNow() + 20_000
  const grown = await handler({ key: 'k1' })
  assert.deepEqual(grown.labels.map(({ name }) => name), ['two', 'chap'])
  assert.ok(grown.paths.includes('paper/chap.tex'))
  // Inside a folder the path scan skips, the nearest existing folder is watched instead.
  await mkdir(path.join(root, 'paper/out'))
  await writeFile(path.join(root, 'paper/main.tex'), '\\documentclass{article}\n\\input{out/gen}\n')
  Date.now = () => realNow() + 25_000
  assert.deepEqual((await handler({ key: 'k1' })).labels, [])
  await new Promise((resolve) => setTimeout(resolve, 20))
  await writeFile(path.join(root, 'paper/out/gen.tex'), '\\label{gen}\n')
  Date.now = () => realNow() + 30_000
  assert.deepEqual((await handler({ key: 'k1' })).labels.map(({ name }) => name), ['gen'])
  assert.equal(await handler({ key: 'missing' }), null)
  assert.deepEqual(await completionWorker(new Map(), { completeEnabled: false })({ key: 'k1' }), { enabled: false })
})

const sample = {
  labels: [
    { name: 'eq:main', file: 'main.tex', line: 4, context: '\\begin{equation}\\label{eq:main}', number: '2.1', page: '3', type: 'equation' },
    { name: 'fig:plot', file: 'main.tex', line: 9, context: '', number: '1', type: 'figure' },
    { name: 'sec:x', file: 'a.tex', line: 1 }
  ]
}

test('reference completion offers labels with their numbers', () => {
  const before = 'See \\cref{fig:plot, eq'
  const result = complete(before, '}', sample, { bufferLabels: () => new Set(['new:label', 'sec:x']) })
  assert.equal(result.from, before.length - 2)
  assert.equal(result.to, before.length)
  assert.deepEqual(result.options.map(({ label, detail }) => [label, detail]), [
    ['eq:main', '(2.1) · p. 3'], ['fig:plot', 'Figure 1'], ['sec:x', ''], ['new:label', 'unsaved']
  ])
  assert.equal(result.options[0].info, '\\begin{equation}\\label{eq:main}\nmain.tex:4')
  for (const text of ['\\ref{', '\\eqref{', '\\autoref{', '\\pageref*{', '\\Cref[x]{a,', '\\labelcref{']) {
    assert.ok(complete(text, '', sample), text)
  }
  assert.equal(complete('\\href{', '', sample), null)
  assert.equal(complete('\\ref{done} ', '', sample), null)
  assert.equal(describeNumber({ number: '4', type: 'unknown' }), '4')
})

test('the editor extension answers through CodeMirror language data', async () => {
  const result = await editorCompletion('\\label{draft}\nSee \\ref{|}')
  assert.equal(result.from, 'x\\label{draft}\nSee \\ref{'.length - 1)
  assert.deepEqual(result.options.map(({ label }) => label), ['eq:main', 'fig:plot', 'sec:x', 'draft'])
  assert.equal(await editorCompletion('\\ref{|', () => ({ enabled: false })), null)
  // The frame's own setting wins even before (or without) a worker reply.
  assert.equal(await editorCompletion('\\fr|', () => null, async () => false), null)
  assert.ok(await editorCompletion('\\fr|', () => null, async () => true))
  assert.ok(await editorCompletion('\\fr|', () => null, async () => { throw new Error('no settings') }))
  const warn = console.warn
  console.warn = () => {}
  try {
    // Without an index only labels in the buffer remain; here there are none.
    assert.equal(await editorCompletion('\\ref{|', () => { throw new Error('offline') }), null)
  } finally {
    console.warn = warn
  }
})

const bibliography = {
  settings: { citationFields: ['author', 'year', 'title'] },
  bib: [
    { key: 'lamport94', type: 'book', fields: { author: 'Lamport, Leslie', title: 'LaTeX: A Document Preparation System', year: '1994' } },
    { key: 'knuth84', type: 'book', fields: { author: 'Donald E. Knuth', title: 'The TeXbook', year: '1984', publisher: 'AW' } },
    { key: 'erdos', type: 'article', fields: { author: "Paul Erd{\\H{o}}s and A. R\\'enyi and X. Y", title: 'On random graphs', date: '1959-01' } }
  ]
}

test('citation completion searches keys and configured fields', () => {
  const labels = (text) => complete(text, '}', bibliography)?.options.map(({ label }) => label)
  assert.deepEqual(labels('\\cite{'), ['lamport94', 'knuth84', 'erdos'])
  assert.deepEqual(labels('\\citep[see][p.~3]{knuth84, '), ['lamport94', 'erdos'])
  assert.deepEqual(labels('\\parencite{texbook'), ['knuth84'])
  assert.deepEqual(labels('\\textcite{1959 erdos'), ['erdos'])
  assert.deepEqual(labels('\\Autocite{renyi'), ['erdos'])
  // Key prefixes rank first; the others match "l" in an author name.
  assert.deepEqual(labels('\\nocite{l'), ['lamport94', 'knuth84', 'erdos'])
  assert.deepEqual(labels('\\cite{AW'), [])
  const result = complete('\\citet{kn', '', bibliography)
  assert.equal(result.filter, false)
  assert.equal(result.from, '\\citet{'.length)
  assert.deepEqual(result.options[0], {
    label: 'knuth84', type: 'text', detail: 'Knuth 1984', info: '@book\nauthor: Donald E. Knuth\nyear: 1984\ntitle: The TeXbook'
  })
  assert.equal(complete('\\cite{er', '', bibliography).options[0].detail, 'Erdos et al. 1959')
  assert.equal(shortAuthors('A. One and B. Two'), 'One and Two')
  assert.equal(fold('Erd{\\H{o}}s Ré'), 'erdos re')
})

test('file completion lists project files relative to the main document', () => {
  const data = {
    rootDir: 'paper', rootFile: 'paper/main.tex', graphicsPaths: ['figs/'],
    paths: ['notes.tex', 'paper/chapters/one.tex', 'paper/figs/plot.pdf', 'paper/main.tex', 'paper/refs.bib', 'shared/logo.png']
  }
  const labels = (text) => complete(text, '}', data)?.options.map(({ label }) => label)
  assert.deepEqual(labels('\\input{'), ['../notes', 'chapters/one'])
  assert.deepEqual(labels('\\include{chap'), ['../notes', 'chapters/one'])
  assert.deepEqual(labels('\\includegraphics[width=3cm]{'), ['figs/plot.pdf', 'plot.pdf', '../shared/logo.png'])
  assert.deepEqual(labels('\\bibliography{a,'), ['refs'])
  assert.deepEqual(labels('\\addbibresource{'), ['refs.bib'])
  assert.deepEqual(labels('\\includepdf[pages=-]{'), ['figs/plot.pdf'])
  assert.equal(complete('\\bibliography{a, r', '', data).from, '\\bibliography{a, '.length)
  assert.equal(complete('\\input{chap', '', data).from, '\\input{'.length)
  assert.equal(complete('\\input{', '', data).options[0].detail, 'notes.tex')
  assert.equal(relativePath('.', 'a/b.tex'), 'a/b.tex')
  assert.equal(relativePath('a/b', 'a/c/d.tex'), '../c/d.tex')
})

test('environment completion inserts the matching \\end and respects loaded packages', () => {
  const data = { packages: ['graphicx'], documentClass: 'article', environments: [{ name: 'note', mandatory: 1 }] }
  const begin = complete('  \\begin{it', '}', data, {})
  assert.equal(begin.from, '  \\begin{'.length)
  assert.equal(begin.to, '  \\begin{it'.length)
  assert.equal(begin.extend, 1)
  const byLabel = new Map(begin.options.map((option) => [option.label, option]))
  assert.equal(byLabel.get('itemize').snippet, 'itemize}\n\t\\item ${}\n\\end{itemize}')
  assert.equal(byLabel.get('note').snippet, 'note}{${}}\n\t${}\n\\end{note}')
  assert.equal(byLabel.get('note').detail, 'defined in project')
  assert.equal(byLabel.has('align'), false)
  assert.equal(byLabel.has('frame'), false)
  const beamer = complete('\\begin{', '', { packages: [], documentClass: 'beamer' }, {}).options.map(({ label }) => label)
  assert.ok(beamer.includes('frame') && beamer.includes('align'))
  assert.ok(complete('\\begin{', '', null, {}).options.some(({ label }) => label === 'align*'))
  // Renaming an existing environment inserts only the name.
  const rename = complete('\\begin{ite', '}[label]', data, {})
  assert.equal(rename.to, '\\begin{ite'.length)
  assert.equal(rename.options.find(({ label }) => label === 'itemize').snippet, undefined)

  const text = '\\begin{document}\n\\begin{figure}\n% \\begin{table}\n\\begin{center}\\end{center}\n'
  assert.equal(openEnvironment(text), 'figure')
  const end = complete('\\end{', '}', data, { textBefore: () => text })
  // The closing brace is replaced along with the name.
  assert.deepEqual(end.options[0], { label: 'figure', type: 'type', detail: 'open', apply: 'figure}', boost: 99 })
  assert.equal(end.to, '\\end{'.length)
  assert.equal(end.extend, 1)
  assert.equal(complete('\\end{', '', data, { textBefore: () => text }).options[0].apply, 'figure}')
  assert.equal(packageFilter({ packages: ['pgfplots'] })('tikz'), true)
})

test('command completion offers built-in commands for loaded packages and project macros', async () => {
  const data = {
    packages: ['amsmath'], documentClass: 'article',
    macros: [{ name: 'R', args: 0, mandatory: 0, definition: '\\mathbb{R}' }, { name: 'pair', args: 2, mandatory: 1, definition: '(#1,#2)' }]
  }
  const result = complete('Let \\fr', 'ac', data)
  assert.equal(result.from, 4)
  assert.equal(result.to, 'Let \\fr'.length)
  assert.equal(result.extend, 2)
  const byLabel = new Map(result.options.map((option) => [option.label, option]))
  assert.deepEqual(byLabel.get('\\R'), { label: '\\R', type: 'function', detail: 'defined in project', info: '\\mathbb{R}' })
  assert.equal(byLabel.get('\\pair').snippet, '\\pair{${}}')
  assert.equal(byLabel.get('\\frac').snippet, '\\frac{${}}{${}}')
  assert.equal(byLabel.get('\\eqref').restart, true)
  assert.equal(byLabel.get('\\alpha').snippet, undefined)
  assert.equal(byLabel.has('\\SI'), false)
  assert.equal(byLabel.has('\\citep'), false)
  assert.equal(complete('a\\\\', '', data), null)
  assert.equal(complete('\\\\\\it', '', data).from, 2)

  // Through CodeMirror: snippets become apply functions, restart keeps them.
  const wired = await editorCompletion('\\eq|', () => data)
  const eqref = wired.options.find(({ label }) => label === '\\eqref')
  assert.equal(typeof eqref.apply, 'function')
})

test('@ shortcuts are off by default and can be extended', () => {
  const on = { settings: { atShortcuts: true, atShortcutsCustom: '' } }
  assert.equal(complete('x @a', '', {}), null)
  assert.equal(complete('x @a', '', { settings: { atShortcuts: false } }), null)
  const alpha = complete('x @a', '', on)
  assert.equal(alpha.from, 2)
  assert.equal(alpha.filter, false)
  assert.deepEqual(alpha.options, [{ label: '@a', type: 'constant', detail: '\\alpha', snippet: '\\alpha' }])
  assert.equal(complete('x @/', '', on).options[0].detail, '\\frac{}{}')
  const brace = complete('$@{', '}', on)
  assert.equal(brace.extend, 1)
  assert.equal(brace.options[0].detail, '\\left\\{  \\right\\}')
  assert.equal(complete('mail me@a', '', on), null)
  // \\@a is a command name, not a shortcut.
  assert.equal(complete('\\@a', '', on).options.some(({ label }) => label.startsWith('@')), false)
  assert.ok(complete('@', '', on).options.length > 40)
  const custom = { settings: { atShortcuts: true, atShortcutsCustom: '{"@R": "\\\\mathbb{R}", "a": null, "bad key": "x"}' } }
  assert.deepEqual(complete('@R', '', custom).options.map(({ label, snippet }) => [label, snippet]), [['@R', '\\mathbb{R}']])
  assert.deepEqual(complete('@a', '', custom).options, [])
  const warn = console.warn
  console.warn = () => {}
  try {
    assert.equal(atShortcuts('[1]').a, '\\alpha')
    assert.equal(atShortcuts('{oops').a, '\\alpha')
  } finally {
    console.warn = warn
  }
})

test('glossary, package and class names complete in their commands', () => {
  const data = {
    packages: ['mypkg'],
    glossary: [{ name: 'tex', text: 'TeX', description: 'A typesetting system' }, { name: 'gpu', text: 'gpu', description: '' }]
  }
  const glossary = complete('\\Glspl{t', '}', data)
  assert.equal(glossary.from, '\\Glspl{'.length)
  assert.deepEqual(glossary.options, [
    { label: 'tex', type: 'variable', detail: 'TeX', info: 'A typesetting system' },
    { label: 'gpu', type: 'variable', detail: undefined, info: undefined }
  ])
  for (const text of ['\\gls{', '\\acrshort{', '\\ac{', '\\Acp{', '\\glsdesc[x]{']) assert.ok(complete(text, '', data).options.length, text)
  const packages = complete('\\usepackage[utf8]{amsmath, my', '}', data)
  assert.equal(packages.from, '\\usepackage[utf8]{amsmath, '.length)
  assert.equal(packages.options[0].label, 'mypkg')
  assert.ok(packages.options.some(({ label }) => label === 'hyperref'))
  assert.ok(complete('\\documentclass[11pt]{', '', data).options.some(({ label }) => label === 'beamer'))
})

test('no completion inside comments', () => {
  assert.equal(complete('% see \\ref{', '', sample), null)
  assert.equal(complete('text % \\sec', '', null), null)
  assert.ok(complete('50\\% see \\ref{', '', sample))
  assert.equal(complete('\\\\% \\ref{', '', sample), null)
})

test('kpsewhich gets only bare names, and its relative answers resolve from the root folder', async (t) => {
  const outside = await project(t, { 'secret.bib': '@misc{SECRET, title={x}}\n' })
  const root = await project(t, {
    'main.tex': [
      '\\documentclass{article}',
      `\\addbibresource{-expand-var=${outside}/secret.bib}`,
      '\\bibliography{../shared/refs}',
      '\\addbibresource{lib.bib}',
      '\\addbibresource{texmf.cnf}',
      '\\addbibresource{référence.bib}'
    ].join('\n'),
    'elsewhere/lib.bib': '@misc{lib, title={y}}\n'
  })
  const log = path.join(root, 'kpsewhich.log')
  const program = path.join(root, 'kpsewhich')
  // Logs its arguments and answers with a path relative to its working folder, or echoes the argument.
  await writeFile(program, `#!/bin/sh\necho "$@" >> '${log}'\nif [ "$1" = lib.bib ]; then echo elsewhere/lib.bib; else echo "$1"; fi\n`)
  await chmod(program, 0o755)
  const index = await indexProject({ root, rootFile: 'main.tex', kpsewhich: program })
  assert.deepEqual(index.bib.map(({ key }) => key), ['lib'])
  assert.deepEqual(index.bibFiles, ['elsewhere/lib.bib'])
  assert.deepEqual((await readFile(log, 'utf8')).trim().split('\n'), ['lib.bib', 'référence.bib'])
  // Cached answers do not use up the lookup limit; past it, names are reported with a reason.
  const names = Array.from({ length: 10 }, (_, i) => `n${i}.bib`)
  await writeFile(path.join(root, 'main.tex'), '\\documentclass{article}\n\\addbibresource{lib.bib}\n' +
    names.map((name) => `\\addbibresource{${name}}`).join('\n'))
  const limited = await indexProject({ root, rootFile: 'main.tex', kpsewhich: program })
  assert.deepEqual(limited.bib.map(({ key }) => key), ['lib'])
  assert.deepEqual(limited.missing.filter(({ reason }) => reason === 'lookup limit').map(({ path: name }) => name), [])
  const more = await indexProject({
    root, rootFile: 'main.tex', kpsewhich: program,
    overrides: { 'main.tex': '\\documentclass{article}\n' + names.map((name) => `\\addbibresource{x${name}}`).join('\n') + '\n\\addbibresource{last.bib}' }
  })
  assert.deepEqual(more.missing.filter(({ reason }) => reason === 'lookup limit').map(({ path: name }) => name), ['last.bib'])
})

test('readAux reads only regular files inside the main .aux folder', async (t) => {
  const outside = await project(t, { 'x.aux': '\\newlabel{outside}{{9}{9}}\n' })
  const root = await project(t, {
    'out/main.aux': [
      '\\newlabel{inside}{{1}{1}}',
      '\\@input{/dev/zero}',
      `\\@input{${outside}/x.aux}`,
      '\\@input{../escape.aux}',
      '\\@input{fifo.aux}',
      '\\@input{chapter.aux}'
    ].join('\n'),
    'out/chapter.aux': '\\newlabel{chapter}{{2}{2}}\n',
    'escape.aux': '\\newlabel{escape}{{3}{3}}\n'
  })
  execFileSync('mkfifo', [path.join(root, 'out', 'fifo.aux')])
  const { labels } = await readAux(path.join(root, 'out', 'main.aux'))
  assert.deepEqual([...labels.keys()], ['inside', 'chapter'])
})

test('unclosed groups do not make indexing quadratic', async (t) => {
  const size = 200 * 1024
  const repeat = (unit) => unit.repeat(Math.ceil(size / unit.length))
  const root = await project(t, {
    'labels.tex': '\\documentclass{article}\n' + repeat('\\label{'),
    'sections.tex': '\\documentclass{article}\n' + repeat('\\section['),
    'bib.tex': '\\documentclass{article}\n\\bibliography{broken}\n',
    'broken.bib': repeat('@misc{a, title={'),
    'quoted.tex': '\\documentclass{article}\n\\bibliography{quoted}\n',
    'quoted.bib': repeat('@misc{a, title="'),
    'out/main.aux': repeat('\\newlabel{')
  })
  for (const rootFile of ['labels.tex', 'sections.tex', 'bib.tex', 'quoted.tex']) {
    const started = performance.now()
    await indexProject({ root, rootFile, auxFile: path.join(root, 'out', 'main.aux') })
    const elapsed = performance.now() - started
    assert.ok(elapsed < 1500, `${rootFile} took ${Math.round(elapsed)} ms`)
    if (process.env.INDEX_TIMING) console.log(rootFile, Math.round(elapsed), 'ms')
  }
})

test('floats match the list of figures by their short caption', async (t) => {
  const root = await project(t, {
    'main.tex': [
      '\\documentclass{article}',
      '\\begin{figure}\\caption[Short]{A much longer caption}\\end{figure}',
      '\\begin{figure}\\caption{Second}\\end{figure}'
    ].join('\n'),
    'main.aux': [
      '\\@writefile{lof}{\\contentsline {figure}{\\numberline {1}{\\ignorespaces Short}}{1}}',
      '\\@writefile{lof}{\\contentsline {figure}{\\numberline {2}{\\ignorespaces Second}}{1}}'
    ].join('\n')
  })
  const index = await indexProject({ root, rootFile: 'main.tex' })
  assert.deepEqual(index.floats.map(({ caption, long, number }) => [caption, long, number]), [
    ['Short', 'A much longer caption', '1'], ['Second', undefined, '2']
  ])
})

test('cleanTex keeps text after unclosed or escaped verbatim commands', () => {
  assert.equal(cleanTex('\\verb|a%b| c \\verb+d % e'), ' '.repeat(10) + ' c \\verb+d ')
  assert.equal(cleanTex('\\verb%x'), '\\verb')
  assert.equal(cleanTex('a\\\\verb|b|'), 'a\\\\verb|b|')
  assert.equal(cleanTex('\\begin{comment}x\\end{comment}y\\begin{verbatim} % z\n\\end{verbatim*}\n\\end{verbatim}w'),
    '\\begin{comment}\\end{comment}y\\begin{verbatim}\n\n\\end{verbatim}w')
})

test('hostile lines are indexed in linear time', async (t) => {
  const size = 200 * 1024
  const repeat = (unit) => unit.repeat(Math.ceil(size / unit.length))
  const nested = (unit) => unit.repeat(size / 2 / unit.length) + '}'.repeat(size / 2 / unit.length)
  let verbs = ''
  for (let code = 0x3000; verbs.length < size; code += 1) verbs += '\\verb' + String.fromCharCode(code)
  const cases = {
    comments: repeat('\\begin{comment}\\end{comment}'), verbs, unclosed: repeat('\\verb|x|\\verb+'), labels: repeat('\\label{a}'),
    sections: nested('\\section{'), captions: '\\begin{figure}' + nested('\\caption{'), packages: nested('\\usepackage{'), glossary: nested('\\newglossaryentry{a}{')
  }
  const root = await project(t, Object.fromEntries(Object.entries(cases).map(([name, text]) => [name + '.tex', text])))
  for (const name of Object.keys(cases)) {
    const started = performance.now()
    await indexProject({ root, rootFile: name + '.tex' })
    const elapsed = performance.now() - started
    if (process.env.INDEX_TIMING) console.log(name, Math.round(elapsed), 'ms')
    assert.ok(elapsed < 2000, `${name} took ${Math.round(elapsed)} ms`)
  }
})

test('a heading missing from the build does not take the next number', async (t) => {
  const toc = (number, title) => `\\@writefile{toc}{\\contentsline {section}{\\numberline {${number}}${title}}{1}}`
  const root = await project(t, {
    'main.tex': '\\section{New \\emph{unbuilt} one}\n\\section{Intro}\n\\section{Other}\n\\section{Renamed}\\label{sec:r}\n' +
      '\\section{A}\n\\begin{equation}\\label{eq}\\end{equation}\n\\section{\\Name{} results}\n',
    'main.aux': ['\\newlabel{sec:r}{{2}{1}}', '\\newlabel{eq}{{7}{1}}', toc(1, 'Intro'), toc(2, 'Old name'), toc(3, 'A'), toc(4, 'Ada results')].join('\n')
  })
  const index = await indexProject({ root, rootFile: 'main.tex' })
  assert.deepEqual(index.sections.map(({ number }) => number), [undefined, '1', undefined, '2', '3', '4'])
  assert.deepEqual(index.sections.map(({ label }) => label), [undefined, undefined, undefined, 'sec:r', undefined, undefined])
})

test('subfigures do not label the figure, and environment definitions add no floats', async (t) => {
  const root = await project(t, {
    'main.tex': ['\\newenvironment{wide}[1][x]{\\begin{figure}\\label{t}}{\\end{figure}}',
      '\\NewDocumentEnvironment{tall}{m}{\\begin{table}}{\\end{table}}',
      '\\begin{figure}\\begin{subfigure}{1cm}\\caption{L}\\label{fig:a}\\end{subfigure}\\caption{Whole}\\label{fig:whole}\\end{figure}',
      '\\begin{figure}\\caption{Top}\\label{fig:top}\\begin{subfigure}{1cm}\\caption{R}\\label{fig:b}\\end{subfigure}\\end{figure}',
      '\\begin{figure}\\subfloat[S\\label{fig:c}]{}\\caption{Old}\\label{fig:old}\\end{figure}'].join('\n'),
    'main.aux': '\\newlabel{fig:a}{{1a}{1}}\\newlabel{fig:whole}{{1}{1}}\\newlabel{fig:old}{{3}{1}}'
  })
  const index = await indexProject({ root, rootFile: 'main.tex' })
  assert.deepEqual(index.floats.map(({ caption, label, number }) => [caption, label, number]), [
    ['Whole', 'fig:whole', '1'], ['Top', 'fig:top', undefined], ['Old', 'fig:old', '3']
  ])
  assert.deepEqual(index.environments.map(({ name }) => name), ['wide', 'tall'])
})

test('a subfile opened alone has the preamble of its main document', async (t) => {
  const root = await project(t, {
    'main.tex': '\\documentclass{book}\n\\usepackage{siunitx}\n\\newcommand{\\vect}[1]{#1}\n\\addbibresource{\\subfix{refs.bib}}\n' +
      '\\graphicspath{{figs/}}\n\\input{defs}\n\\begin{document}\n\\newcommand{\\late}{}\\section{Main}\n\\subfile{ch/one}\n\\end{document}',
    'defs.tex': '\\newcommand{\\R}{}', 'refs.bib': '@misc{k,}', 'figs/p.png': '',
    'ch/one.tex': '\\documentclass[../main]{subfiles}\n\\begin{document}\n\\section{One}\\includegraphics{p}\n\\end{document}'
  })
  const index = await indexProject({ root, rootFile: 'ch/one.tex' })
  assert.deepEqual(index.macros.map(({ name }) => name), ['vect', 'R'])
  assert.deepEqual(index.packages.map(({ name }) => name), ['siunitx'])
  assert.equal(index.documentClass.name, 'book')
  assert.deepEqual(index.bib.map(({ key }) => key), ['k'])
  assert.deepEqual(index.sections.map(({ title }) => title), ['One'])
  assert.equal(index.graphics[0].resolved, 'figs/p.png')
  assert.deepEqual(index.files.slice(0, 2), [{ path: 'ch/one.tex', kind: 'tex' }, { path: 'main.tex', kind: 'preamble' }])
  // From the main document, the subfile adds nothing twice.
  assert.deepEqual((await indexProject({ root, rootFile: 'main.tex' })).sections.map(({ title }) => title), ['Main', 'One'])
})

test('oversized inputs are reported as missing', async (t) => {
  const root = await project(t, {
    'main.tex': '\\documentclass{article}\n\\input{huge}\n',
    'huge.tex': '%'.repeat(4 * 1024 * 1024 + 1)
  })
  const index = await indexProject({ root, rootFile: 'main.tex' })
  assert.deepEqual(index.missing, [{ path: 'huge.tex', file: 'main.tex', line: 2, reason: 'too large' }])
})

test('well-formed .aux files, many inputs, huge .bib files and many [ stay fast', async (t) => {
  const timed = async (label, run) => {
    const started = performance.now()
    const result = await run()
    const elapsed = performance.now() - started
    assert.ok(elapsed < 1500, `${label} took ${Math.round(elapsed)} ms`)
    if (process.env.INDEX_TIMING) console.log(label, Math.round(elapsed), 'ms')
    return result
  }
  const aux = []
  for (let i = 1; i <= 5000; i += 1) {
    aux.push(`\\newlabel{eq:${i}}{{${i}}{${i}}{}{equation.${i}}{}}`, `\\newlabel{eq:${i}@cref}{{[equation][${i}][]${i}}{[1][${i}][]${i}}}`)
    aux.push(`\\@writefile{toc}{\\contentsline {section}{\\numberline {${i}}Section ${i}}{${i}}{section.${i}}\\protected@file@percent }`)
  }
  const parsed = await timed('5000 labels in .aux', () => parseAux(aux.join('\n')))
  assert.equal(parsed.labels.size, 5000)
  assert.equal(parsed.contents.length, 5000)

  const files = { 'main.tex': '\\documentclass{article}\n' }
  for (let i = 0; i < 500; i += 1) {
    files['main.tex'] += '%'.repeat(4000).replace(/^/, 'x\\label{p' + i + '} ') + `\n\\input{c${i}}\n`
    files[`c${i}.tex`] = `\\label{c${i}}\n`
  }
  files['big.tex'] = '\\documentclass{article}\n\\bibliography{big}\n'
  files['big.bib'] = Array.from({ length: 165_000 }, (_, i) => `@misc{k${i},}`).join('\n')
  files['brackets.tex'] = '\\documentclass{article}\n' + '\\section['.repeat(Math.floor((4 * 1024 * 1024 - 100) / 9))
  const root = await project(t, files)
  const many = await timed('500 inputs', () => indexProject({ root, rootFile: 'main.tex' }))
  assert.equal(many.labels.length, 1000)
  const big = await timed('165000 bib entries', () => indexProject({ root, rootFile: 'big.tex', bibMaxBytes: 4 * 1024 * 1024 }))
  assert.equal(big.bib.length, 165_000)
  const brackets = await timed('4 MB of \\section[', () => indexProject({ root, rootFile: 'brackets.tex' }))
  assert.deepEqual(brackets.missing, [])
})
