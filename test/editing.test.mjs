import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFile } from 'node:fs/promises'
import { basicSetup, EditorSelection, EditorState, indentUnit, keymap } from '../editor/vendor/codemirror.mjs'
import * as commands from '../editor/features/editing-commands.js'
import { lexLatex, mathModeAt, pairEnvironments, sectionHeadings } from '../editor/features/latex-structure.js'
import { renderLint } from '../editor/features/lint-log.js'
import { replacementChanges } from '../editor/features/external-replace.js'
import { mountMathSymbols, symbolInsertion } from '../editor/features/math-symbols.js'
import { chord, editingBindings, editSettings, EDIT_DEFAULTS, latexEditing } from '../editor/features/editing.js'

// Documents in these tests mark the cursor with `|` and a selection with `«…»` (anchor first).
function stateOf(marked, { lineBreak = '\n' } = {}) {
  const ranges = []
  let doc = ''
  let anchor = null
  for (const ch of marked) {
    if (ch === '|') ranges.push(EditorSelection.cursor(doc.length))
    else if (ch === '«') anchor = doc.length
    else if (ch === '»') ranges.push(EditorSelection.range(anchor, doc.length))
    else doc += ch
  }
  if (lineBreak !== '\n') doc = doc.replaceAll('\n', lineBreak)
  return EditorState.create({
    doc,
    selection: EditorSelection.create(ranges.length ? ranges : [EditorSelection.cursor(0)]),
    extensions: [
      EditorState.allowMultipleSelections.of(true), indentUnit.of('  '),
      ...(lineBreak === '\n' ? [] : [EditorState.lineSeparator.of(lineBreak)])
    ]
  })
}

function marked(state) {
  const doc = state.doc.toString()
  const marks = []
  for (const range of state.selection.ranges) {
    if (range.empty) marks.push([range.head, '|'])
    else marks.push([range.from, '«'], [range.to, '»'])
  }
  marks.sort((a, b) => b[0] - a[0])
  let out = doc
  for (const [at, mark] of marks) out = out.slice(0, at) + mark + out.slice(at)
  return out
}

/** Runs `command` on `input`; returns the marked result, or null when the command declined. */
function run(command, input, options) {
  let state = stateOf(input, options)
  const handled = command({ state, dispatch: (tr) => { state = tr.state } })
  return handled ? marked(state) : null
}

test('Enter continues an itemize list and ends it on an empty item', () => {
  assert.equal(run(commands.continueItem, '  \\item First|'), '  \\item First\n  \\item |')
  assert.equal(run(commands.continueItem, '\\item First|   '), '\\item First\n\\item |')
  assert.equal(run(commands.continueItem, '\\item[Term] meaning|'), '\\item[Term] meaning\n\\item[] |')
  assert.equal(run(commands.continueItem, 'a\n  \\item |\nb'), 'a\n  |\nb')
  assert.equal(run(commands.continueItem, '  \\item[]|'), '  |')
  // Not at the end of the line, not an item, a selection, or \itemsep: leave Enter alone.
  assert.equal(run(commands.continueItem, '\\item Fi|rst'), null)
  assert.equal(run(commands.continueItem, 'Plain text|'), null)
  assert.equal(run(commands.continueItem, '\\item «First»'), null)
  assert.equal(run(commands.continueItem, '\\itemsep 2pt|'), null)
  assert.equal(run(commands.continueItem, '\\item A|\nText|'), null)
  assert.equal(run(commands.continueItem, '\\item A|\n\\item B|'), '\\item A\n\\item |\n\\item B\n\\item |')
})

test('item commands keep the document line separator', () => {
  let state = stateOf('\\item First|', { lineBreak: '\r\n' })
  commands.continueItem({ state, dispatch: (tr) => { state = tr.state } })
  assert.equal(state.doc.lines, 2)
  assert.equal(state.sliceDoc(), '\\item First\r\n\\item ')
})

test('insert item starts a new item line or fills a blank one', () => {
  assert.equal(run(commands.insertItem, '  \\item One|'), '  \\item One\n  \\item |')
  assert.equal(run(commands.insertItem, '\\begin{itemize}\n  |\n'), '\\begin{itemize}\n  \\item |\n')
  assert.equal(run(commands.insertItem, 'Some «text»'), 'Some \n\\item |')
})

test('editing settings default to today\'s Enter and add Cmd/Ctrl+; chords', () => {
  assert.deepEqual(editSettings({}), EDIT_DEFAULTS)
  assert.deepEqual(editSettings({ editItemOnEnter: 'yes', editShortcuts: false }), { ...EDIT_DEFAULTS, editShortcuts: false })
  const keys = (values) => editingBindings(editSettings(values)).map(({ key }) => key)
  assert.ok(!keys({}).includes('Enter'))
  assert.ok(keys({ editItemOnEnter: true }).includes('Enter'))
  assert.ok(keys({}).includes('Mod-; Enter'))
  assert.deepEqual(keys({ editShortcuts: false }), [])
  assert.equal(chord('-', () => true).key, 'Mod-; -')
})

test('the scanner skips comments, escapes, line-break spacing and verbatim', () => {
  const text = [
    '\\begin{document} % \\begin{commented}',
    'A \\% sign, \\\\[2pt] a break, \\verb|\\begin{x}| and $a$.',
    '\\begin{verbatim}',
    '\\end{itemize} \\[',
    '\\end{verbatim}',
    '\\[ x \\]',
    '\\end{document}'
  ].join('\n')
  const pairs = pairEnvironments(text)
  assert.deepEqual(pairs.map(({ kind, name, close }) => [kind, name, Boolean(close)]), [
    ['env', 'document', true], ['env', 'verbatim', true], ['display', null, true]
  ])
  assert.ok(!lexLatex(text).some((token) => token.name === 'commented' || token.name === 'x'))
  assert.deepEqual(sectionHeadings('\\section*{A}\n% \\chapter{B}\n\\subsection{C}').map(({ name, star }) => [name, star]),
    [['section', true], ['subsection', false]])
})

test('an unmatched \\end closes inner environments as unclosed', () => {
  const pairs = pairEnvironments('\\begin{a}\\begin{b}\\end{a}\\end{c}')
  assert.deepEqual(pairs.map(({ name, close }) => [name, close?.name ?? null]), [['a', 'a'], ['b', null]])
})

test('math mode follows dollars, brackets, math environments and \\text', () => {
  const text = 'A $B$ C \\(D\\) \\begin{align} E \\text{F $G$} H \\end{align} I $$J$$'
  const at = (marker) => mathModeAt(text, text.indexOf(marker) + 1)
  assert.deepEqual([...'ABCDEFGHIJ'].map(at), [false, true, false, true, true, false, true, true, false, true])
  assert.equal(mathModeAt('\\$ x', 3), false)
})

test('close environment inserts the innermost missing \\end', () => {
  assert.equal(run(commands.closeEnvironment, '  \\begin{itemize}\n    \\item A\n  |'),
    '  \\begin{itemize}\n    \\item A\n  \\end{itemize}|')
  assert.equal(run(commands.closeEnvironment, '\\begin{figure}\n\\begin{center} x |\n\\end{figure}'),
    '\\begin{figure}\n\\begin{center} x \\end{center}|\n\\end{figure}')
  assert.equal(run(commands.closeEnvironment, '\\[ x = 1 |'), '\\[ x = 1 \\]|')
  assert.equal(run(commands.closeEnvironment, '\\begin{a}\\end{a} |'), null)
  assert.equal(run(commands.closeEnvironment, '% \\begin{a}\n|'), null)
  assert.equal(run(commands.closeEnvironment, '\\begin{a}\n\\begin{b}\\begin{c}\\end{b}\n|'), '\\begin{a}\n\\begin{b}\\begin{c}\\end{b}\n\\end{a}|')
})

test('jump moves between matching \\begin and \\end', () => {
  const doc = '\\begin{a}\n  \\begin{b}\n    x\n  \\end{b}\n\\end{a}'
  const at = (needle, offset = 0) => doc.slice(0, doc.indexOf(needle) + offset) + '|' + doc.slice(doc.indexOf(needle) + offset)
  assert.equal(run(commands.jumpToPair, at('\\begin{b}', 3)), at('\\end{b}'))
  assert.equal(run(commands.jumpToPair, at('\\end{b}', 7)), at('\\begin{b}'))
  assert.equal(run(commands.jumpToPair, at('x')), at('\\begin{b}'))
  assert.equal(run(commands.jumpToPair, at('\\begin{a}')), at('\\end{a}'))
  assert.equal(run(commands.jumpToPair, 'a \\[ x \\]|'), 'a |\\[ x \\]')
  assert.equal(run(commands.jumpToPair, 'plain| text'), null)
})

test('wrap in a command puts the cursor where the name goes', () => {
  assert.equal(run(commands.wrapInCommand, 'Some «words» here'), 'Some \\|{words} here')
  assert.equal(run(commands.wrapInCommand, 'a|b'), 'a\\|{}b')
})

test('wrap in an environment indents whole lines and leaves a cursor on both names', () => {
  assert.equal(run(commands.wrapInEnvironment, '  One «line\n  two»\nrest'),
    '  \\begin{|}\n    One line\n    two\n  \\end{|}\nrest')
  assert.equal(run(commands.wrapInEnvironment, '«a\n\nb\n»c'), '\\begin{|}\n  a\n\n  b\n\\end{|}\nc')
  assert.equal(run(commands.wrapInEnvironment, 'x\n  |\ny'), 'x\n  \\begin{|}\n    \n  \\end{|}\ny')
  assert.equal(run(commands.wrapInEnvironment, 'A|\nB|'), '\\begin{|}\n  A\n\\end{|}\n\\begin{|}\n  B\n\\end{|}')
  let state = stateOf('«a\nb»', { lineBreak: '\r\n' })
  commands.wrapInEnvironment({ state, dispatch: (tr) => { state = tr.state } })
  assert.equal(state.sliceDoc(), '\\begin{}\r\n  a\r\n  b\r\n\\end{}')
  assert.deepEqual(state.selection.ranges.map(({ head }) => state.sliceDoc(head - 1, head + 1)), ['{}', '{}'])
})

test('font keys wrap, unwrap and insert, choosing math commands in math', () => {
  const bold = commands.toggleFont('textbf', 'mathbf')
  assert.equal(run(bold, 'A «word» here'), 'A «\\textbf{word}» here')
  assert.equal(run(bold, 'A «\\textbf{word}» here'), 'A «word» here')
  assert.equal(run(bold, 'A \\textbf{wo|rd} here'), 'A wo|rd here')
  assert.equal(run(bold, 'A \\textbf{a {b} c|} d'), 'A a {b} c| d')
  assert.equal(run(bold, 'A | here'), 'A \\textbf{|} here')
  assert.equal(run(bold, '$x = «y»$'), '$x = «\\mathbf{y}»$')
  assert.equal(run(bold, '$\\mathbf{y|}$'), '$y|$')
  assert.equal(run(bold, '\\[ \\text{«z»} \\]'), '\\[ \\text{«\\textbf{z}»} \\]')
  assert.equal(run(bold, '«a» and «b»'), '«\\textbf{a}» and «\\textbf{b}»')
  // A selection that only starts like the command is wrapped, not unwrapped.
  assert.equal(run(bold, '«\\textbf{a} b}»'), '«\\textbf{\\textbf{a} b}}»')
  assert.equal(run(commands.toggleFont('mathbb'), '$«R»$'), '$«\\mathbb{R}»$')
})

test('every font key has a binding', () => {
  const keys = editingBindings(editSettings({})).map(({ key }) => key)
  assert.equal(new Set(keys).size, keys.length, 'no key is bound twice')
  // Orca takes many Mod keys, and CodeMirror looks Shift+B up as `B`, so second strokes are plain keys.
  for (const key of keys) assert.match(key, /^Mod-; (?:Enter|[A-Za-z0-9[\]-])$/)
  for (const key of ['Mod-; b', 'Mod-; -', 'Mod-; 6', 'Mod-; B', 'Mod-; W']) assert.ok(keys.includes(key), key)
})

test('toggle equation switches between \\[ \\] and an equation environment', () => {
  const toggle = commands.toggleEquation('equation*')
  assert.equal(run(toggle, 'a \\[ x| = 1 \\] b'), 'a \\begin{equation*} x| = 1 \\end{equation*} b')
  assert.equal(run(toggle, '\\begin{equation}\n  x|\n\\end{equation}'), '\\[\n  x|\n\\]')
  assert.equal(run(commands.toggleEquation('equation'), '\\[x|\\]'), '\\begin{equation}x|\\end{equation}')
  assert.equal(run(toggle, '\\begin{equation}\\begin{split} x| \\end{split}\\end{equation}'), '\\[\\begin{split} x| \\end{split}\\]')
  assert.equal(run(toggle, '\\begin{align} x| \\end{align}'), null)
  assert.equal(run(toggle, 'plain| text'), null)
})

test('the equation environment setting accepts only its choices', () => {
  assert.equal(editSettings({ editEquationEnvironment: 'equation' }).editEquationEnvironment, 'equation')
  assert.equal(editSettings({ editEquationEnvironment: 'align' }).editEquationEnvironment, 'equation*')
})

test('select environment grows from content to the whole environment to its parent', () => {
  const doc = '\\begin{a}\n\\begin{b}x|y\\end{b}\n\\end{a}'
  let state = stateOf(doc)
  const step = () => {
    assert.ok(commands.selectEnvironment({ state, dispatch: (tr) => { state = tr.state } }))
    return state.sliceDoc(state.selection.main.from, state.selection.main.to)
  }
  assert.equal(step(), 'xy')
  assert.equal(step(), '\\begin{b}xy\\end{b}')
  assert.equal(step(), '\n\\begin{b}xy\\end{b}\n')
  assert.equal(step(), '\\begin{a}\n\\begin{b}xy\\end{b}\n\\end{a}')
  assert.equal(commands.selectEnvironment({ state, dispatch: () => {} }), false)
  assert.equal(run(commands.selectEnvironment, '$$ a| $$'), null)
  assert.equal(run(commands.selectEnvironment, '\\[a|\\]'), '\\[«a»\\]')
})

test('select section takes the heading and its body, then the parent section', () => {
  const doc = '\\section{A}\na\n\\subsection{B}\nb|\n\\subsection{C}\nc\n\\section{D}\nd\n\\end{document}\n'
  let state = stateOf(doc)
  const step = () => {
    assert.ok(commands.selectSection({ state, dispatch: (tr) => { state = tr.state } }))
    return state.sliceDoc(state.selection.main.from, state.selection.main.to)
  }
  assert.equal(step(), '\\subsection{B}\nb\n')
  assert.equal(step(), '\\section{A}\na\n\\subsection{B}\nb\n\\subsection{C}\nc\n')
  assert.equal(commands.selectSection({ state, dispatch: () => {} }), false)
  assert.equal(run(commands.selectSection, doc.replace('b|', 'b').replace('d\n', 'd|\n')), doc.replace('b|', 'b').replace('\\section{D}\nd\n', '«\\section{D}\nd\n»'))
  assert.equal(run(commands.selectSection, 'no| sections'), null)
})

test('promote and demote shift sectioning commands on the selected lines', () => {
  const promote = commands.shiftSections(-1)
  const demote = commands.shiftSections(1)
  assert.equal(run(promote, '\\subsection*[Short]{Long|}'), '\\section*[Short]{Long|}')
  assert.equal(run(demote, '«\\section{A}\ntext \\section{B}\n% \\section{C}\n\\paragraph{D}»'),
    '«\\subsection{A}\ntext \\subsection{B}\n% \\section{C}\n\\subparagraph{D}»')
  assert.equal(run(promote, '\\part{A}|'), null)
  assert.equal(run(demote, '\\subparagraph{A}|'), null)
  assert.equal(run(demote, 'plain|'), null)
  assert.equal(run(demote, '\\sectionmark{x}|'), null)
})

test('select both environment names', () => {
  assert.equal(run(commands.selectEnvironmentNames, '\\begin{a}\n\\begin{itemize} x| \\end{itemize}\n\\end{a}'),
    '\\begin{a}\n\\begin{«itemize»} x \\end{«itemize»}\n\\end{a}')
  assert.equal(run(commands.selectEnvironmentNames, '\\[ x| \\]'), null)
})

test('the root comment points from the file to the main document', () => {
  assert.equal(commands.relativePath('chapters', 'main.tex'), '../main.tex')
  assert.equal(commands.relativePath('', 'paper/main.tex'), 'paper/main.tex')
  assert.equal(commands.relativePath('paper/sections', 'paper/main.tex'), '../main.tex')
  assert.equal(commands.relativePath('a\\b', 'a\\c\\main.tex'), '../c/main.tex')
  const messages = []
  const notify = (message) => messages.push(message)
  const insert = (root, sourceFile) => commands.insertRootComment(() => ({ root, sourceFile }), notify)
  assert.equal(run(insert('main.tex', 'chapters/intro.tex'), 'Text|'), '% !TEX root = ../main.tex\nText|')
  assert.equal(run(insert('main.tex', 'chapters/intro.tex'), '%!tex root=old.tex\nText|'), '% !TEX root = ../main.tex\nText|')
  assert.equal(run(insert('main.tex', 'main.tex'), 'Text|'), 'Text|')
  assert.equal(run(insert(null, 'a.tex'), 'Text|'), 'Text|')
  assert.equal(run(insert('main.tex', null), 'Text|'), 'Text|')
  assert.equal(run(insert('main.tex', 'b.tex'), '% !TEX root = main.tex\n|'), '% !TEX root = main.tex\n|')
  assert.equal(messages.length, 4)
  let state = stateOf('Text', { lineBreak: '\r\n' })
  insert('main.tex', 'c/b.tex')({ state, dispatch: (tr) => { state = tr.state } })
  assert.equal(state.sliceDoc(), '% !TEX root = ../main.tex\r\nText')
})

test('editing chords never clash with a plain binding in the editor setup', () => {
  // CodeMirror throws on the first key press when a key is both a binding and a chord prefix.
  const all = { editItemOnEnter: true, editShortcuts: true }
  const state = EditorState.create({ extensions: [basicSetup, latexEditing({ settings: null }), keymap.of(editingBindings(editSettings(all)))] })
  for (const platform of ['key', 'mac', 'win', 'linux']) {
    const keys = state.facet(keymap).flat().map((binding) => binding[platform] ?? binding.key).filter(Boolean)
    const prefixes = new Set(keys.flatMap((key) => {
      const strokes = key.split(/ (?!$)/)
      return strokes.slice(1).map((_, index) => strokes.slice(0, index + 1).join(' '))
    }))
    for (const key of keys) assert.ok(!prefixes.has(key), `${platform}: ${key} is both a binding and a chord prefix`)
  }
})

test('review round 1: several cursors, verbatim items, mixed promotes, redefinitions', () => {
  const bold = commands.toggleFont('textbf', 'mathbf')
  assert.equal(run(bold, 'x \\textbf{ab|cd|} y'), 'x ab|cd| y')
  assert.equal(run(bold, 'x \\textbf{a|b} \\textbf{c|d} y'), 'x a|b c|d y')
  assert.equal(run(bold, 'a| b|'), 'a\\textbf{|} b\\textbf{|}')
  assert.equal(run(bold, '«a» \\textbf{b|}'), '«\\textbf{a}» b|')
  assert.equal(run(commands.closeEnvironment, '\\begin{itemize}\n|\n|'), '\\begin{itemize}\n\\end{itemize}|\n|')
  assert.equal(run(commands.continueItem, '\\begin{verbatim}\n\\item A|\n\\end{verbatim}'), null)
  assert.equal(run(commands.continueItem, '\\begin{lstlisting}\n\\item A|'), null)
  assert.equal(run(commands.shiftSections(-1), '«\\part{A}\n\\chapter{B}»'), null)
  assert.equal(run(commands.shiftSections(1), '«\\section{A}\n\\subparagraph{B}»'), null)
  assert.equal(sectionHeadings('\\renewcommand{\\section}{x}\n\\let\\subsection\\relax\n\\def\\paragraph{}\n\\section{Real}').length, 1)
  assert.equal(run(commands.shiftSections(1), '\\renewcommand{\\section}{x}|'), null)
})

test('review round 2: touching selections and grouped headings', () => {
  const bold = commands.toggleFont('textbf', 'mathbf')
  let state = stateOf('«ab»«cd»')
  bold({ state, dispatch: (tr) => { state = tr.state } })
  assert.equal(state.sliceDoc(), '\\textbf{ab}\\textbf{cd}')
  assert.deepEqual(state.selection.ranges.map(({ from, to }) => state.sliceDoc(from, to)), ['\\textbf{ab}', '\\textbf{cd}'])
  state = stateOf('|«ab»')
  bold({ state, dispatch: (tr) => { state = tr.state } })
  assert.equal(state.sliceDoc(), '\\textbf{}\\textbf{ab}')
  assert.equal(run(bold, 'x \\textbf{a|b|c} y \\textbf{d|}'), 'x a|b|c y d|')
  assert.equal(run(commands.shiftSections(-1), '{\\subsection{A}}|'), '{\\section{A}}|')
  assert.equal(sectionHeadings('\\renewcommand{\\section}{x}{\\section{A}}').length, 1)
})

test('promote and demote leave the heading after a whole-line selection alone', () => {
  let state = stateOf('\\section{A}\na|\n\\section{B}\nb\n')
  const dispatch = (tr) => { state = tr.state }
  commands.selectSection({ state, dispatch })
  commands.shiftSections(1)({ state, dispatch })
  assert.equal(state.sliceDoc(), '\\subsection{A}\na\n\\section{B}\nb\n')
  assert.equal(run(commands.shiftSections(1), '\\titlespacing\\section{0pt}{1em}{1em}|'), null)
  assert.equal(run(commands.shiftSections(1), '\\titlespacing*\\section{0pt}{1em}{1em}|'), null)
})

test('math does not leak out of groups, inline code or paragraphs', () => {
  const bold = commands.toggleFont('textbf', 'mathbf')
  const plain = (before) => assert.equal(run(bold, before + 'Plain «word»'), before + 'Plain «\\textbf{word}»', before)
  plain('\\begin{tabular}{>{$}c<{$}}x\\end{tabular} ')
  plain('\\lstinline!$x! ')
  plain('\\lstinline[language=C]{a$b} ')
  plain('\\mintinline[x=1]{perl}!$x! ')
  plain('\\url{a%20$b} ')
  plain('costs 5$ only\n  \n')
  plain('\\(x\n\n')
  // Line breaks alone do not end math, and a blank line in display math is only an edit in progress.
  assert.equal(run(bold, '$a\n% note\n«b»$'), '$a\n% note\n«\\mathbf{b}»$')
  assert.equal(run(bold, '\\[ a\n\n«b» \\]'), '\\[ a\n\n«\\mathbf{b}» \\]')
  assert.equal(run(bold, '${«b»}$'), '${«\\mathbf{b}»}$')
})

test('close environment keeps the selected text', () => {
  assert.equal(run(commands.closeEnvironment, '\\begin{itemize}\n«  \\item keep me»\n'), '\\begin{itemize}\n  \\item keep me\\end{itemize}|\n')
  assert.equal(run(commands.closeEnvironment, '\\begin{itemize}\n«  \\item keep me\n»'), '\\begin{itemize}\n  \\item keep me\n\\end{itemize}|')
  assert.equal(run(commands.closeEnvironment, '\\begin{center}\nSome «words» here'), '\\begin{center}\nSome words\\end{center}| here')
})

test('font keys change only the command in the same math or text', () => {
  const bold = commands.toggleFont('textbf', 'mathbf')
  assert.equal(run(bold, '\\textbf{Theorem: $x = y|$ holds}'), '\\textbf{Theorem: $x = y\\mathbf{|}$ holds}')
  assert.equal(run(bold, '$\\mathbf{\\text{a|}}$'), '$\\mathbf{\\text{a\\textbf{|}}}$')
  assert.equal(run(bold, '$\\textbf{a|}$'), '$a|$')
  assert.equal(run(bold, '$\\mathbf{{x}|}$'), '${x}|$')
})

test('font keys ignore braces and commands in comments, code and URLs', () => {
  const bold = commands.toggleFont('textbf', 'mathbf')
  assert.equal(run(bold, '\\textbf{a| % :-}\n b}'), 'a| % :-}\n b')
  assert.equal(run(bold, '% \\textbf{old\ntext| more }'), '% \\textbf{old\ntext\\textbf{|} more }')
  assert.equal(run(bold, '«\\textbf{a % :-}\n b}»'), '«a % :-}\n b»')
  assert.equal(run(bold, '\\textbf{a| \\url{x%20y}}'), 'a| \\url{x%20y}')
  // Within a comment, and around a selection that ends in one, pressing the keys twice still undoes them.
  for (const input of ['% a| b', '% «a» b', '«a % b»']) assert.equal(run(bold, run(bold, input)), input)
  let state = stateOf('«\\textbf{a\nb}»', { lineBreak: '\r\n' })
  bold({ state, dispatch: (tr) => { state = tr.state } })
  assert.equal(state.sliceDoc(), 'a\r\nb')
})

test('the root comment goes after a byte order mark', () => {
  const insert = commands.insertRootComment(() => ({ root: 'main.tex', sourceFile: 'a/b.tex' }))
  assert.equal(run(insert, '\uFEFF\\section{A}|'), '\uFEFF% !TEX root = ../main.tex\n\\section{A}|')
  assert.equal(run(insert, '\uFEFF% !TEX root = x.tex\nA|'), '\uFEFF% !TEX root = ../main.tex\nA|')
})

test('a symbol around a multi-line selection fits CRLF files', () => {
  const state = stateOf('«a\nb\nc»d', { lineBreak: '\r\n' })
  const next = state.update(symbolInsertion(state, '\\sqrt{¦}')).state
  assert.equal(next.sliceDoc(), '\\sqrt{a\r\nb\r\nc}d')
  assert.equal(marked(next), '\\sqrt{a\nb\nc|}d')
})

test('an external replacement leaves the cursor and unchanged text alone', () => {
  const apply = (input, next, lineBreak = '\n') => {
    const state = stateOf(input, { lineBreak })
    const changes = replacementChanges(state.doc.toString(), next)
    return state.update({ changes: changes.map((change) => ({ ...change, insert: commands.textOf(state, change.insert) })) }).state
  }
  const next = '\\section{A}\n\nSome ``quoted\'\' words here\n  \\item x\nend\n'
  assert.equal(marked(apply('\\section{A}\nSome "quoted" wo|rds here\n\\item x\nend  \n', next)), next.replace('words', 'wo|rds'))
  assert.equal(marked(apply('\ta\n\tb|b\n\tc\n', '  a\n  bb\n  c\n', '\r\n')), '  a\n  b|b\n  c\n')
  assert.deepEqual(replacementChanges('a\nb\nc\n', 'a\nc\n'), [{ from: 2, to: 4, insert: '' }])
  let seed = 7
  const random = (n) => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n
  const text = () => Array.from({ length: random(12) }, () => ['a', 'b ', ' ', '\n', '\n', 'word', '😀', '{'][random(8)]).join('')
  for (let round = 0; round < 3000; round += 1) {
    const [from, to] = [text(), text()]
    assert.equal(EditorState.create({ doc: from }).update({ changes: replacementChanges(from, to) }).state.doc.toString(), to)
  }
  // Past the edit limit the text is still right, and edits stay on their lines when no line was added.
  const long = (word, extra = '') => Array.from({ length: 4000 }, (_, index) => word + index).join('\n') + extra
  const state = EditorState.create({ doc: long('a') })
  for (const after of [long('b'), long('b', '\nmore')]) {
    assert.equal(state.update({ changes: replacementChanges(long('a'), after) }).state.doc.toString(), after)
  }
  assert.equal(replacementChanges(long('a'), long('b')).length, 4000)
})

/** Just enough of an element for the palette and the lint list. */
class FakeElement {
  constructor(tag) { Object.assign(this, { tag, children: [], dataset: {}, listeners: {}, parts: {}, hidden: false }) }
  append(...nodes) { this.children.push(...nodes) }
  replaceChildren(...nodes) { this.children = nodes }
  before(node) { this.previous = node }
  setAttribute() {}
  focus() { this.focused = true }
  addEventListener(type, listener) { (this.listeners[type] ??= []).push(listener) }
  querySelector(selector) { return this.parts[selector] ??= new FakeElement(selector) }
}

function fakeDocument(t) {
  const document = new FakeElement('document')
  document.createElement = (tag) => new FakeElement(tag)
  document.getElementById = (id) => document.querySelector('#' + id)
  globalThis.document = document
  t.after(() => delete globalThis.document)
  return document
}

test('Escape outside the symbols palette closes it unless something else used the key', (t) => {
  const document = fakeDocument(t)
  const [button, before] = [new FakeElement('button'), new FakeElement('div')]
  const palette = mountMathSymbols({ button, before, getView: () => null })
  const press = (extra) => document.listeners.keydown.forEach((listener) =>
    listener({ key: 'Escape', target: {}, preventDefault() {}, ...extra }))
  palette.show(true)
  press({ defaultPrevented: true })
  press({ key: 'a' })
  assert.equal(before.previous.hidden, false)
  press({})
  assert.equal(before.previous.hidden, true)
})

test('lint rows in .bib files open like those in .tex files', (t) => {
  const document = fakeDocument(t)
  const opened = []
  const issues = ['refs.bib', 'main.tex', '../out.bib'].map((file) => ({ source: 'checkcites', severity: 'warning', file, line: 3, message: 'm' }))
  renderLint({ buildNumber: 1, running: false, issues, notes: [] }, { open: (...args) => opened.push(args), fix() {} })
  const rows = document.querySelector('#lint').querySelector('.lint-issues').children.map(({ children }) => children[0])
  assert.deepEqual(rows.map(({ tag }) => tag), ['button', 'button', 'div'])
  rows[0].listeners.click[0]()
  assert.deepEqual(opened, [['refs.bib', 3]])
})

test('every button in the editor page is closed', async () => {
  const html = await readFile(new URL('../editor/index.html', import.meta.url), 'utf8')
  assert.ok(!/<button(?:(?!<\/button>)[^])*<button/.test(html))
})
