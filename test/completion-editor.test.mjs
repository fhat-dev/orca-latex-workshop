import assert from 'node:assert/strict'
import { test } from 'node:test'
import { latexCompletion } from '../editor/features/completion.js'
import { complete } from '../editor/features/completion-sources.js'
import { hoverTarget } from '../editor/features/hover.js'
import { argumentAt } from '../editor/features/latex-scan.js'
import { EditorSelection, EditorState } from '../editor/vendor/codemirror.mjs'

const index = {
  packages: ['amsmath', 'cleveref'], documentClass: 'article', rootDir: '.', rootFile: 'main.tex',
  labels: ['fig:one', 'fig:two', 'my label'].map((name) => ({ name, file: 'main.tex', line: 1 })),
  bib: ['knuth1984', 'lamport94'].map((key) => ({ key, type: 'book', fields: { author: 'A', title: key } })),
  paths: ['plot a.png', 'plot b.png'], macros: [], environments: [],
  settings: { atShortcuts: true, atShortcutsCustom: '' }
}

/** Accepts `label` in `text`, where `|` marks each cursor, and returns the text with its cursors. */
async function accept(text, label, { data = index, lineBreak = '\n' } = {}) {
  const parts = text.split('|')
  const cursors = parts.slice(1).map((_, at) => EditorSelection.cursor(parts.slice(0, at + 1).join('').length))
  const view = {
    state: EditorState.create({
      doc: parts.join('').replaceAll('\n', lineBreak), selection: EditorSelection.create(cursors),
      extensions: [
        EditorState.allowMultipleSelections.of(true), EditorState.lineSeparator.of(lineBreak), latexCompletion({ request: () => data })
      ]
    }),
    dispatch(spec) { this.state = (spec.startState ? spec : this.state.update(spec)).state }
  }
  const pos = view.state.selection.main.head
  const [source] = view.state.languageDataAt('autocomplete', pos)
  const result = await source({ state: view.state, pos, explicit: false, aborted: false })
  const option = result?.options.find((candidate) => candidate.label === label)
  assert.ok(option, `${label} is offered in ${text}`)
  if (typeof option.apply === 'function') option.apply(view, option, result.from, result.to)
  else {
    const insert = option.apply ?? option.label
    view.dispatch({ changes: { from: result.from, to: result.to, insert }, selection: { anchor: result.from + insert.length } })
  }
  assert.ok(!/[^\r]\n/.test(view.state.sliceDoc()) || lineBreak === '\n')
  let out = view.state.doc.toString()
  for (const { from, to } of [...view.state.selection.ranges].reverse()) {
    out = from === to ? out.slice(0, from) + '|' + out.slice(from) : `${out.slice(0, from)}«${out.slice(from, to)}»${out.slice(to)}`
  }
  return out
}

const cases = (rows) => async () => {
  for (const [before, label, after] of rows) assert.equal(await accept(before, label), after, before)
}

test('completing an existing environment name changes only the name', cases([
  ['\\begin{equation*|}\n x\n\\end{equation}', 'equation*', '\\begin{equation*|}\n x\n\\end{equation}'],
  ['\\begin{align|}\n a\n\\end{align}', 'align*', '\\begin{align*|}\n a\n\\end{align}'],
  ['\\begin{ite|mize}\n\\item x\n\\end{itemize}', 'enumerate', '\\begin{enumerate|}\n\\item x\n\\end{itemize}'],
  ['\\begin{equ|ation}[x]', 'equation*', '\\begin{equation*|}[x]'],
  ['\\end{al|ign}', 'align', '\\end{align}|'],
  // Nested in the same environment, with its own \end.
  ['\\begin{itemize}\n\\begin{it|}\n\\end{itemize}\n\\end{itemize}', 'itemize', '\\begin{itemize}\n\\begin{itemize|}\n\\end{itemize}\n\\end{itemize}']
]))

test('a new environment still gets its body and \\end', cases([
  ['\\begin{cen|}', 'center', '\\begin{center}\n  |\n\\end{center}'],
  ['\\begin{cen|ter}', 'center', '\\begin{center}\n  |\n\\end{center}'],
  ['\\begin{document}\n\\begin{cen|}\n\\end{document}', 'center', '\\begin{document}\n\\begin{center}\n  |\n\\end{center}\n\\end{document}'],
  ['\\begin{document}\n\\begin{center}\n\\begin{cen|}\n\\end{document}', 'center',
    '\\begin{document}\n\\begin{center}\n\\begin{center}\n  |\n\\end{center}\n\\end{document}'],
  ['\\begin{center}\n\\begin{cen|}\n\\end{center}', 'center', '\\begin{center}\n\\begin{center}\n  |\n\\end{center}\n\\end{center}']
]))

test('completing a command keeps the arguments it already has', cases([
  ['\\subsect|{Title}', '\\subsection', '\\subsection|{Title}'],
  ['\\textb|{word}', '\\textbf', '\\textbf|{word}'],
  ['\\sec|tion{Intro}', '\\section', '\\section|{Intro}'],
  ['\\sec|tion*{Intro}', '\\section*', '\\section*|{Intro}'],
  ['\\su|bsec{Intro}', '\\subsection', '\\subsection|{Intro}'],
  ['\\re|{fig:one}', '\\ref', '\\ref|{fig:one}'],
  ['\\sec|[Short]{Long}', '\\section', '\\section|[Short]{Long}'],
  // Letters that are not part of the name stay, and stay separate.
  ['$\\al|x$', '\\alpha', '$\\alpha |x$'],
  ['$\\al|2$', '\\alpha', '$\\alpha|2$'],
  ['$@a|x$', '@a', '$\\alpha |x$'],
  ['\\textb|', '\\textbf', '\\textbf{|}']
]))

test('completing an argument replaces that item only', cases([
  ['\\cite{knu|th1984}', 'knuth1984', '\\cite{knuth1984|}'],
  ['\\cite{knu|th19, other}', 'knuth1984', '\\cite{knuth1984|, other}'],
  ['\\cite{a,| b}', 'knuth1984', '\\cite{a,knuth1984,| b}'],
  ['\\cref{fig:|one}', 'fig:two', '\\cref{fig:two|}'],
  ['\\ref{my| label}', 'fig:one', '\\ref{fig:one|}'],
  ['\\crefrange{fig:one}{fig|}', 'fig:two', '\\crefrange{fig:one}{fig:two|}'],
  ['\\ref{fig| and more text', 'fig:one', '\\ref{fig:one| and more text'],
  ['\\includegraphics{plot| a.png}', 'plot b.png', '\\includegraphics{plot b.png|}'],
  ['\\documentclass{art|icle}', 'report', '\\documentclass{report|}']
]))

test('with several cursors every matching cursor is completed', async () => {
  await cases([
    ['\\begin{enu|}\n\\item x\n\\end{enu|}', 'enumerate', '\\begin{enumerate|}\n\\item x\n\\end{enumerate|}'],
    ['\\begin{item|}\n  body\n\\end{item|}', 'itemize', '\\begin{itemize|}\n  body\n\\end{itemize|}'],
    ['\\begin{al|ign}\n\\end{al|ign}', 'gather', '\\begin{gather|}\n\\end{gather|}'],
    ['\\textb|{a} \\textb| c', '\\textbf', '\\textbf|{a} \\textbf{|} c'],
    ['$\\al|x$ $\\al|$', '\\alpha', '$\\alpha |x$ $\\alpha|$'],
    // A cursor elsewhere is left alone.
    ['\\ref{fig|} \\emph{x|}', 'fig:one', '\\ref{fig:one|} \\emph{x|}'],
    ['\\cite{knu|} % \\cite{knu|}', 'knuth1984', '\\cite{knuth1984|} % \\cite{knu|}']
  ])()
  assert.equal(await accept('a\n\\begin{enu|}\n\\end{enu|}', 'enumerate', { lineBreak: '\r\n' }), 'a\n\\begin{enumerate|}\n\\end{enumerate|}')
})

test('@% works, and a % in a URL is not a comment', () => {
  const labels = (before) => complete(before, '', index)?.options.map(({ label }) => label)
  assert.deepEqual(labels('$@%'), ['@%'])
  assert.equal(labels('% $@%'), undefined)
  assert.equal(labels('% $@a'), undefined)
  assert.ok(labels('\\url{a%20b} \\ref{')?.includes('fig:one'))
  assert.ok(labels('\\verb|%| \\ref{')?.includes('fig:one'))
  assert.equal(labels('\\url{a} % \\url{b} \\ref{'), undefined)
  assert.equal(labels('\\setcitestyle{'), undefined)
})

test('citation search folds each entry once', () => {
  let reads = 0
  const fields = { author: 'Doe', year: '2000', get title() { reads += 1; return 'Été' } }
  const data = { bib: [{ key: 'k', type: 'book', fields }] }
  assert.equal(complete('\\cite{ete', '', data).options.length, 1)
  reads = 0
  assert.equal(complete('\\cite{zzz', '', data).options.length, 0)
  assert.equal(complete('\\cite{zzz doe', '', data).options.length, 0)
  assert.equal(reads, 0)
})

test('the index is requested by version and kept while unchanged', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 })
  const versions = []
  let scope = 'one'
  let reply = { ...index, version: 'v1' }
  const extension = latexCompletion({ request: (version) => { versions.push(version); return reply }, scope: () => scope })
  const state = EditorState.create({ doc: '\\ref{', extensions: extension })
  const [source] = state.languageDataAt('autocomplete', 5)
  const labels = async () => {
    t.mock.timers.tick(5000)
    // The first answer may come from the previous index; the second sees the new one.
    await source({ state, pos: 5 })
    await new Promise(setImmediate)
    return (await source({ state, pos: 5 }))?.options.map(({ label }) => label)
  }
  assert.equal((await labels()).length, 3)
  reply = { unchanged: true, version: 'v1' }
  assert.equal((await labels()).length, 3)
  reply = { ...index, labels: index.labels.slice(0, 1), version: 'v2' }
  assert.equal((await labels()).length, 1)
  scope = 'two'
  reply = index // A worker that knows no versions.
  assert.equal((await labels()).length, 3)
  await labels()
  assert.deepEqual(versions, [undefined, 'v1', 'v1', undefined, undefined])
})

test('hovers read the label of \\hyperref and skip citation style commands', () => {
  const line = 'See \\hyperref[sec:a]{the \\textbf{intro}} now'
  for (const at of ['hyper', 'sec:a', 'the ', 'intro']) {
    assert.deepEqual(hoverTarget(line, line.indexOf(at) + 1)?.values, ['sec:a'], at)
  }
  assert.equal(hoverTarget(line, line.indexOf('now') + 1), null)
  assert.equal(line.slice(argumentAt(line, 12).items[0].from, argumentAt(line, 12).items[0].to), 'sec:a')
  assert.equal(hoverTarget('\\hyperref{url}{a}{b}{text}', 11), null)
  assert.equal(hoverTarget('\\nocite{*}', 8), null)
  assert.deepEqual(hoverTarget('\\nocite{*, key}', 11).values, ['key'])
  assert.equal(hoverTarget('\\setcitestyle{round}', 16), null)
  assert.equal(hoverTarget('\\citestyle{acm}', 12), null)
  assert.deepEqual(hoverTarget('\\citep{key}', 8).values, ['key'])
})

test('a changed setting applies to the very next completion', async () => {
  let enabled = true
  let changed
  let release
  const extension = latexCompletion({
    request: () => new Promise((resolve) => { release = () => resolve({ ...index, enabled }) }),
    enabled: () => enabled, onSettings: (listener) => { changed = listener }
  })
  const state = EditorState.create({ doc: '\\ref{', extensions: extension })
  const [source] = state.languageDataAt('autocomplete', 5)
  const ask = async (during = () => {}) => {
    const answer = source({ state, pos: 5 })
    await new Promise(setImmediate)
    during()
    release()
    await new Promise(setImmediate)
    release()
    return (await answer)?.options.length ?? 0
  }
  assert.equal(await ask(), 3)
  enabled = false
  changed()
  assert.equal(await ask(), 0)
  enabled = true
  changed()
  // Turned off again while the index of the previous change is still on its way.
  assert.equal(await ask(() => { enabled = false; changed() }), 0)
})
