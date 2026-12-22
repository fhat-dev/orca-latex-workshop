import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, realpath, rm, utimes, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { indexProject } from '../worker/project-index.mjs'
import { buildOutline, currentItem } from '../worker/navigation/outline.mjs'
import { findDefinition } from '../worker/navigation/definition.mjs'
import { indexSession, validRelative } from '../worker/index/session-index.mjs'
import { registerNavigation } from '../worker/navigation/register.mjs'

async function project(t, files) {
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), 'orca-latex-nav-')))
  t.after(() => rm(directory, { recursive: true, force: true }))
  for (const [name, text] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(directory, name)), { recursive: true })
    await writeFile(path.join(directory, name), text)
  }
  return directory
}

const MAIN = String.raw`\documentclass{article}
\newcommand{\R}{\mathbb{R}}
\DeclareMathOperator*{\argmax}{arg\,max}
\def\eps{\varepsilon}
\begin{document}
\section{Introduction}\label{sec:intro}
See \ref{fig:plot}.
% \section{Commented out}
\input{chapters/methods}
\begin{figure}
  \centering
  \caption[Short]{A \emph{long} caption with {nested} braces}
  \label{fig:plot}
\end{figure}
\section*{Acknowledgements}
\begin{verbatim}
\section{Not a heading}
\end{verbatim}
\bibliography{refs}
\end{document}
`

const METHODS = String.raw`\section{Methods}
\subsection{Setup}\label{sec:setup}
\begin{table}[t]
\caption{Results}\label{tab:results}
\end{table}
\include{chapters/appendix}
`

const BIB = `@article{knuth1984,
  title = {Literate {P}rogramming},
  year = 1984,
}
@string{foo = "bar"}

@book{lamport1994, title="LaTeX"}
`

const AUX = String.raw`\relax
\newlabel{sec:intro}{{1}{1}{Introduction}{section.1}{}}
\@writefile{toc}{\contentsline {section}{\numberline {1}Introduction}{1}{section.1}\protected@file@percent }
\@input{chapters/methods.aux}
\@writefile{toc}{\contentsline {section}{\numberline {A}Proofs}{3}{appendix.A}}
\@writefile{lof}{\contentsline {figure}{\numberline {1}{\ignorespaces A long caption}}{2}{figure.1}\protected@file@percent }
\newlabel{fig:plot}{{1}{2}{A long caption}{figure.1}{}}
\newlabel{fig:plot@cref}{{[figure][1][]1}{[1][2][]2}}
`

const METHODS_AUX = String.raw`\@writefile{toc}{\contentsline {section}{\numberline {2}Methods}{1}{section.2}}
\@writefile{toc}{\contentsline {subsection}{\numberline {2.1}Setup}{1}{subsection.2.1}}
\newlabel{sec:setup}{{2.1}{1}}
\@writefile{lot}{\contentsline {table}{\numberline {1}{\ignorespaces Results}}{1}{table.1}}
\newlabel{tab:results}{{1}{1}}
`

// Assertions on details only the minimal index fixes (Section 5's index may differ) run only
// while the stub is in place.
const STUB = (await readFile(new URL('../worker/project-index.mjs', import.meta.url), 'utf8'))
  .includes('Minimal version; Section 5 replaces this file.')

async function sampleProject(t) {
  return project(t, {
    'main.tex': MAIN,
    'chapters/methods.tex': METHODS,
    'chapters/appendix.tex': '\\appendix\n\\section{Proofs}\n',
    'refs.bib': BIB,
    'out/main.aux': AUX,
    'out/chapters/methods.aux': METHODS_AUX
  })
}

test('the index follows inputs in document order and fills numbers from the aux', async (t) => {
  const root = await sampleProject(t)
  const index = await indexProject({ root, rootFile: 'main.tex', auxFile: path.join(root, 'out/main.aux') })
  assert.deepEqual(index.files.map((file) => file.path), [
    'main.tex', path.join('chapters', 'methods.tex'), path.join('chapters', 'appendix.tex'), 'refs.bib'
  ])
  assert.deepEqual(index.sections.map(({ title, line, starred }) => [title, line, Boolean(starred)]), [
    ['Introduction', 6, false], ['Methods', 1, false], ['Setup', 2, false], ['Proofs', 2, false], ['Acknowledgements', 15, true]
  ])
  assert.deepEqual(index.labels.map(({ name, number }) => [name, number]), [
    ['sec:intro', '1'], ['sec:setup', '2.1'], ['tab:results', '1'], ['fig:plot', '1']
  ])
  assert.deepEqual(index.floats.map(({ kind, label, number }) => [kind, label, number]), [
    ['table', 'tab:results', '1'], ['figure', 'fig:plot', '1']
  ])
  assert.deepEqual(index.bib.map(({ key, line }) => [key, line]), [['knuth1984', 1], ['lamport1994', 7]])
  assert.deepEqual(index.macros.map(({ name, line }) => [name, line]), [['R', 2], ['argmax', 3], ['eps', 4]])

  const outline = buildOutline(index)
  // Float titles are the caption, short or long depending on the index; not compared here.
  const title = (item) => item.kind === 'section' ? item.title : item.kind
  assert.deepEqual(outline.map((item) => [item.kind, title(item), item.number, item.depth, item.file]), [
    ['section', 'Introduction', '1', 0, 'main.tex'],
    ['section', 'Methods', '2', 0, path.join('chapters', 'methods.tex')],
    ['section', 'Setup', '2.1', 1, path.join('chapters', 'methods.tex')],
    ['table', 'table', '1', 2, path.join('chapters', 'methods.tex')],
    ['section', 'Proofs', 'A', 0, path.join('chapters', 'appendix.tex')],
    ['figure', 'figure', '1', 1, 'main.tex'],
    ['section', 'Acknowledgements', undefined, 0, 'main.tex']
  ])
  assert.deepEqual(buildOutline(index, { floats: false }).map(({ kind }) => kind), Array(5).fill('section'))
  assert.equal(currentItem(outline, 'main.tex', 8), 0)
  assert.equal(currentItem(outline, 'main.tex', 16), 6)
  // A missing aux is not an error.
  await indexProject({ root, rootFile: 'main.tex', auxFile: path.join(root, 'missing.aux') })
})

test('the minimal index keeps short captions and raw bib fields', { skip: !STUB && 'Section 5 index in place' }, async (t) => {
  const root = await sampleProject(t)
  const index = await indexProject({ root, rootFile: 'main.tex' })
  assert.deepEqual(index.floats.map(({ caption }) => caption), ['Results', 'Short'])
  assert.deepEqual(index.bib.map(({ fields }) => fields.title), ['Literate {P}rogramming', 'LaTeX'])
})

test('the minimal index leaves out numbers it cannot match by count', { skip: !STUB && 'Section 5 index in place' }, async (t) => {
  const root = await project(t, {
    'main.tex': '\\documentclass{article}\\begin{document}\\section{A}\\section{B}\\end{document}',
    'main.aux': '\\@writefile{toc}{\\contentsline {section}{\\numberline {1}A}{1}}'
  })
  const index = await indexProject({ root, rootFile: 'main.tex', auxFile: path.join(root, 'main.aux') })
  assert.deepEqual(index.sections.map(({ number }) => number), [undefined, undefined])
  // A missing aux is not an error.
  await indexProject({ root, rootFile: 'main.tex', auxFile: path.join(root, 'missing.aux') })
})

test('the index stays inside the worktree and survives include cycles', async (t) => {
  const root = await project(t, {
    'main.tex': '\\input{../outside}\\input{/etc/hosts}\\input{a}',
    'a.tex': '\\input{main}\\section{A}'
  })
  await writeFile(path.join(path.dirname(root), 'outside.tex'), '\\section{Outside}').catch(() => {})
  const index = await indexProject({ root, rootFile: 'main.tex' })
  assert.deepEqual(index.files.map((file) => file.path), ['main.tex', 'a.tex'])
  assert.deepEqual(index.sections.map(({ title }) => title), ['A'])
})

test('an unsaved buffer replaces the file on disk', async (t) => {
  const root = await project(t, { 'main.tex': '\\section{Saved}' })
  const session = { workspace: { path: root }, root: 'main.tex', latest: null, signal: undefined }
  const index = await indexSession(session, { file: 'main.tex', text: '\n\\section{Unsaved}' })
  assert.deepEqual(index.sections.map(({ title, line }) => [title, line]), [['Unsaved', 2]])
  const ignored = await indexSession(session, { file: '../main.tex', text: '\\section{Escaped}' })
  assert.deepEqual(ignored.sections.map(({ title }) => title), ['Saved'])
})

test('definitions resolve labels, citations, macros and files', async (t) => {
  const root = await project(t, {
    'main.tex': MAIN,
    'chapters/methods.tex': METHODS,
    'chapters/appendix.tex': '\\section{Proofs}\n',
    'chapters/fig.png': '',
    'refs.bib': BIB
  })
  const index = await indexProject({ root, rootFile: 'main.tex' })
  const project_ = { root, rootFile: 'main.tex' }
  assert.deepEqual(await findDefinition(index, { kind: 'ref', name: 'tab:results' }, project_), { file: path.join('chapters', 'methods.tex'), line: 4 })
  assert.deepEqual(await findDefinition(index, { kind: 'cite', name: 'lamport1994' }, project_), { file: 'refs.bib', line: 7 })
  assert.deepEqual(await findDefinition(index, { kind: 'macro', name: '\\argmax' }, project_), { file: 'main.tex', line: 3 })
  assert.deepEqual(await findDefinition(index, { kind: 'input', name: 'chapters/methods' }, project_), { file: path.join('chapters', 'methods.tex'), line: 1 })
  assert.deepEqual(await findDefinition(index, { kind: 'graphics', name: 'fig', file: 'chapters/methods.tex' }, project_), { file: path.join('chapters', 'fig.png'), line: 1 })
  assert.deepEqual(await findDefinition(index, { kind: 'input', name: 'appendix', dir: 'chapters' }, project_), { file: path.join('chapters', 'appendix.tex'), line: 1 })
  assert.equal(await findDefinition(index, { kind: 'ref', name: 'missing' }, project_), null)
  assert.equal(await findDefinition(index, { kind: 'input', name: '../../etc/passwd' }, project_), null)
  assert.equal(await findDefinition(index, { kind: 'input', name: '/etc/hosts' }, project_), null)
})

test('only plain relative paths are accepted from the editor', () => {
  assert.equal(validRelative('a/b.tex'), true)
  for (const bad of ['', '/a.tex', '../a.tex', 'a/../../b.tex', 'C:\\a.tex', 'a\0.tex', null]) assert.equal(validRelative(bad), false)
})

test('an include back to an earlier file does not reorder the outline', async (t) => {
  const root = await project(t, {
    'main.tex': '\\section{M1}\n\\input{a}\n\\section{M2}\n',
    'a.tex': '\\input{main}\n\\section{A}\n'
  })
  const index = await indexProject({ root, rootFile: 'main.tex' })
  assert.deepEqual(buildOutline(index).map(({ title }) => title), ['M1', 'A', 'M2'])
})

// Files written in the last second are not cached (they may be mid-save), so age them.
async function age(root, ...names) {
  const past = new Date(Date.now() - 60_000)
  for (const name of names) await utimes(path.join(root, name), past, past)
}

test('the session index is reused until a file, the buffer or the build changes', async (t) => {
  const root = await project(t, { 'main.tex': '\\section{One}\n\\input{b}\n', 'b.tex': '\\section{Two}\n' })
  await age(root, 'main.tex', 'b.tex')
  const session = { workspace: { path: root }, root: 'main.tex', latest: { id: 'r1' }, signal: undefined }
  const first = await indexSession(session, { file: 'main.tex', text: '\\section{One}\n\\input{b}\n' })
  assert.equal(await indexSession(session, { file: 'main.tex', text: '\\section{One}\n\\input{b}\n' }), first)
  const edited = await indexSession(session, { file: 'main.tex', text: '\\section{Uno}\n\\input{b}\n' })
  assert.notEqual(edited, first)
  assert.equal(await indexSession(session, { file: 'main.tex', text: '\\section{Uno}\n\\input{b}\n' }), edited)
  await writeFile(path.join(root, 'b.tex'), '\\section{Two, longer}\n')
  const saved = await indexSession(session, { file: 'main.tex', text: '\\section{Uno}\n\\input{b}\n' })
  assert.deepEqual(saved.sections.map(({ title }) => title), ['Uno', 'Two, longer'])
  session.latest = { id: 'r2' }
  assert.notEqual(await indexSession(session, { file: 'main.tex', text: '\\section{Uno}\n\\input{b}\n' }), saved)
})

test('outline.tree uses the floats setting the editor sends', async (t) => {
  const root = await project(t, { 'main.tex': '\\section{A}\n\\begin{figure}\\caption{F}\\end{figure}\n' })
  const handlers = {}
  const session = { workspace: { path: root }, root: 'main.tex', latest: null, settings: { outlineFloats: true }, touch() {} }
  registerNavigation({ panels: { handle: (name, handler) => { handlers[name] = handler } } }, {
    sessions: new Map([['k', Promise.resolve({ session })]]), openSource: async () => ({ opened: true })
  })
  assert.equal((await handlers['outline.tree']({ key: 'k', floats: false })).items.length, 1)
  assert.equal((await handlers['outline.tree']({ key: 'k' })).items.length, 2)
})

test('creating a missing input target refreshes the cached index', async (t) => {
  const root = await project(t, { 'main.tex': '\\input{chapters/later}\n', 'chapters/other.tex': '' })
  await age(root, 'main.tex', 'chapters/other.tex', 'chapters', '.')
  const session = { workspace: { path: root }, root: 'main.tex', latest: null, signal: undefined }
  const before = await indexSession(session)
  assert.equal(await indexSession(session), before)
  await writeFile(path.join(root, 'chapters/later.tex'), '\\section{Later}\\label{sec:later}\n')
  const after = await indexSession(session)
  assert.deepEqual(after.labels.map(({ name }) => name), ['sec:later'])
})

test('a file saved during indexing is not cached', async (t) => {
  const root = await project(t, { 'main.tex': '\\section{Fresh}\n' })
  const session = { workspace: { path: root }, root: 'main.tex', latest: null, signal: undefined }
  const first = await indexSession(session)
  assert.notEqual(await indexSession(session), first)
})

test('the cache survives missing bibliographies and future mtimes', async (t) => {
  const root = await project(t, {
    'main.tex': '\\input{glyphtounicode}\n\\bibliography{IEEEabrv,refs}\n\\section{A}\n', 'refs.bib': ''
  })
  await age(root, 'refs.bib', '.')
  const future = new Date(Date.now() + 3_600_000)
  await utimes(path.join(root, 'main.tex'), future, future)
  const session = { workspace: { path: root }, root: 'main.tex', latest: null, signal: undefined }
  const first = await indexSession(session)
  assert.equal(await indexSession(session), first)
})

test('definitions follow \\graphicspath from any file and the extra search folders', async (t) => {
  const root = await project(t, {
    'main.tex': '\\input{preamble}\\input{common}\\includegraphics{plot}\\includegraphics{logo}',
    'preamble.tex': '\\graphicspath{{figs/}}', 'figs/plot.png': '', 'shared/deep/logo.png': '',
    'shared/deep/common.tex': '\\section{Common}\\label{sec:common}'
  })
  const session = { workspace: { path: root }, root: 'main.tex', latest: null, settings: { buildSearchPaths: 'shared//' } }
  const index = await indexSession(session)
  const find = (kind, name) => findDefinition(index, { kind, name, file: 'main.tex' }, { root, rootFile: 'main.tex' })
  assert.deepEqual(await find('graphics', 'plot'), { file: path.join('figs', 'plot.png'), line: 1 })
  assert.deepEqual(await find('graphics', 'logo'), { file: 'shared/deep/logo.png', line: 1 })
  assert.deepEqual(await find('input', 'common'), { file: 'shared/deep/common.tex', line: 1 })
  assert.deepEqual(await find('ref', 'sec:common'), { file: 'shared/deep/common.tex', line: 1 })
})

test('files in a search folder outside the worktree are indexed but not opened', async (t) => {
  const outside = await project(t, { 'refs.bib': '@misc{far, title={x}}', 'far.tex': '\\label{far}' })
  const root = await project(t, { 'main.tex': '\\input{far}\\input{../secret}\\bibliography{refs}' })
  const session = { workspace: { path: root }, root: 'main.tex', latest: null, settings: { buildSearchPaths: outside }, touch() {} }
  const handlers = {}
  registerNavigation({ panels: { handle: (name, handler) => { handlers[name] = handler } } }, {
    sessions: new Map([['k', Promise.resolve({ session })]]), openSource: () => assert.fail('must not open')
  })
  const target = await handlers['outline.definition']({ key: 'k', kind: 'cite', name: 'far' })
  assert.deepEqual(target, { file: path.join(outside, 'refs.bib'), line: 1 })
  await assert.rejects(handlers['outline.open']({ key: 'k', ...target }), /outside the worktree, in .*refs\.bib, line 1/)
  assert.deepEqual((await indexSession(session)).missing.map(({ path: name }) => name), ['../secret'])
})

test('two inputs on one line keep their own order in the outline', async (t) => {
  const root = await project(t, {
    'main.tex': '\\section{M}\\input{a}\\input{b}\\section{N}',
    'a.tex': '\\section{A one}\n\n\\section{A two}', 'b.tex': '\n\\section{B one}\n\n\\section{B two}'
  })
  const index = await indexProject({ root, rootFile: 'main.tex' })
  assert.deepEqual(buildOutline(index).map(({ title }) => title), ['M', 'A one', 'A two', 'B one', 'B two', 'N'])
})

test('unsaved text equal to the saved file shares its index, and callers at once share one build', async (t) => {
  const root = await project(t, { 'main.tex': '\\section{A}\r\n', 'refs.bib': '' })
  const session = { workspace: { path: root }, root: 'main.tex', latest: null }
  const [one, two] = await Promise.all([indexSession(session), indexSession(session, { file: 'main.tex', text: '\\section{A}\n' })])
  assert.equal(one, two)
  await age(root, 'main.tex', '.')
  const saved = await indexSession(session)
  await indexSession(session, { file: 'main.tex', text: '\\section{B}\n' })
  assert.equal(await indexSession(session), saved, 'an unsaved buffer does not evict the index of the saved files')
  assert.notEqual(await indexSession(session, { settings: { indexBibMaxSizeKb: 1 } }), saved)
})
