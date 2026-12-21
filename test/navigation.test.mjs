import assert from 'node:assert/strict'
import { mkdtemp, mkdir, realpath, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { indexProject, stripComments } from '../worker/project-index.mjs'
import { buildOutline, currentItem } from '../worker/navigation/outline.mjs'
import { findDefinition } from '../worker/navigation/definition.mjs'
import { indexSession, validRelative } from '../worker/navigation/register.mjs'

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

test('stripComments keeps lines and drops comments and verbatim bodies', () => {
  const text = 'a % c\n100\\% sure % x\n\\begin{verbatim}\n\\section{x}\n\\end{verbatim}\nb'
  const lines = stripComments(text).split('\n')
  assert.equal(lines.length, 6)
  assert.equal(lines[0], 'a ')
  assert.equal(lines[1], '100\\% sure ')
  assert.equal(lines[3], '')
  assert.match(lines[4], /\\end\{verbatim\}/)
  assert.equal(lines[5], 'b')
})

test('the index follows inputs in document order and fills numbers from the aux', async (t) => {
  const root = await project(t, {
    'main.tex': MAIN,
    'chapters/methods.tex': METHODS,
    'chapters/appendix.tex': '\\appendix\n\\section{Proofs}\n',
    'refs.bib': BIB,
    'out/main.aux': AUX,
    'out/chapters/methods.aux': METHODS_AUX
  })
  const index = await indexProject({ root, rootFile: 'main.tex', auxFile: path.join(root, 'out/main.aux') })
  assert.deepEqual(index.files.map((file) => file.path), [
    'main.tex', path.join('chapters', 'methods.tex'), path.join('chapters', 'appendix.tex'), 'refs.bib'
  ])
  assert.deepEqual(index.sections.map(({ title, line, starred }) => [title, line, starred]), [
    ['Introduction', 6, false], ['Methods', 1, false], ['Setup', 2, false], ['Proofs', 2, false], ['Acknowledgements', 15, true]
  ])
  assert.deepEqual(index.labels.map(({ name, number }) => [name, number]), [
    ['sec:intro', '1'], ['sec:setup', '2.1'], ['tab:results', '1'], ['fig:plot', '1']
  ])
  assert.deepEqual(index.floats.map(({ kind, caption, label, number }) => [kind, caption, label, number]), [
    ['table', 'Results', 'tab:results', '1'], ['figure', 'Short', 'fig:plot', '1']
  ])
  assert.deepEqual(index.bib.map(({ key, line, fields }) => [key, line, fields.title]), [
    ['knuth1984', 1, 'Literate {P}rogramming'], ['lamport1994', 7, 'LaTeX']
  ])
  assert.deepEqual(index.macros.map(({ name, line }) => [name, line]), [['R', 2], ['argmax', 3], ['eps', 4]])

  const outline = buildOutline(index)
  assert.deepEqual(outline.map(({ kind, title, number, depth, file }) => [kind, title, number, depth, file]), [
    ['section', 'Introduction', '1', 0, 'main.tex'],
    ['section', 'Methods', '2', 0, path.join('chapters', 'methods.tex')],
    ['section', 'Setup', '2.1', 1, path.join('chapters', 'methods.tex')],
    ['table', 'Results', '1', 2, path.join('chapters', 'methods.tex')],
    ['section', 'Proofs', 'A', 0, path.join('chapters', 'appendix.tex')],
    ['figure', 'Short', '1', 1, 'main.tex'],
    ['section', 'Acknowledgements', undefined, 0, 'main.tex']
  ])
  assert.deepEqual(buildOutline(index, { floats: false }).map(({ kind }) => kind), Array(5).fill('section'))
  assert.equal(currentItem(outline, 'main.tex', 8), 0)
  assert.equal(currentItem(outline, 'main.tex', 16), 6)
})

test('numbers that cannot be matched safely are left out', async (t) => {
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
