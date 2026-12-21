// LaTeX editing commands for the LaTeX Review editor (Section 8). Each export is a CodeMirror
// StateCommand, `({ state, dispatch }) => boolean`, or a factory returning one; they read only the
// editor state, so node tests run them on a bare EditorState. Behaviour follows the VS Code
// LaTeX Workshop extension (MIT, James-Yu/LaTeX-Workshop: src/core/commands.ts,
// src/locate/pair.ts, src/extras/section.ts), adapted to CodeMirror.

import { EditorSelection, indentUnit } from '../vendor/codemirror.mjs'
import { enclosingPairs, pairEnvironments } from './latex-structure.js'

const leadingSpace = (text) => /^\s*/.exec(text)[0]

/**
 * `text` (with `\n` line breaks) as a CodeMirror Text in the document's own line separator. Its
 * `length` counts each line break as one position, as editor offsets do, even for `\r\n`.
 */
export function textOf(state, text) {
  return state.toText(text.replaceAll('\n', state.lineBreak))
}

// ---------------------------------------------------------------------------------------------
// Items

const ITEM_LINE = /^\s*\\item(?![A-Za-z@])/
const EMPTY_ITEM_LINE = /^\s*\\item(\[\s*\])?\s*$/
const DESCRIPTION_ITEM_LINE = /^\s*\\item\[[^[\]]*\]/

/**
 * Enter at the end of an `\item` line: continue the list with a new `\item` (`\item[] ` after a
 * description item), or end it when the item is empty. Returns false, leaving Enter to the
 * default handler, unless every cursor is at the end of an `\item` line.
 */
export function continueItem({ state, dispatch }) {
  if (state.readOnly) return false
  for (const range of state.selection.ranges) {
    if (!range.empty) return false
    const line = state.doc.lineAt(range.head)
    if (!ITEM_LINE.test(line.text) || line.text.slice(range.head - line.from).trim()) return false
  }
  dispatch(state.update(state.changeByRange((range) => {
    const line = state.doc.lineAt(range.head)
    const indentation = leadingSpace(line.text)
    if (EMPTY_ITEM_LINE.test(line.text)) {
      const from = line.from + indentation.length
      return { changes: { from, to: line.to }, range: EditorSelection.cursor(from) }
    }
    const item = DESCRIPTION_ITEM_LINE.test(line.text) ? '\\item[] ' : '\\item '
    const insert = textOf(state, '\n' + indentation + item)
    return { changes: { from: range.head, to: line.to, insert }, range: EditorSelection.cursor(range.head + insert.length) }
  }), { scrollIntoView: true, userEvent: 'input' }))
  return true
}

/** Insert `\item ` on a new line (or in place on a blank line), replacing any selection. */
export function insertItem({ state, dispatch }) {
  if (state.readOnly) return false
  dispatch(state.update(state.changeByRange((range) => {
    const line = state.doc.lineAt(range.from)
    const blank = !line.text.trim() && state.doc.lineAt(range.to).number === line.number
    const insert = textOf(state, blank ? '\\item ' : '\n' + leadingSpace(line.text) + '\\item ')
    const from = blank ? line.to : range.from
    const to = blank ? line.to : range.to
    return { changes: { from, to, insert }, range: EditorSelection.cursor(from + insert.length) }
  }), { scrollIntoView: true, userEvent: 'input' }))
  return true
}

// ---------------------------------------------------------------------------------------------
// Environments

const closerOf = (pair) => pair.kind === 'display' ? '\\]' : `\\end{${pair.name}}`

/** The innermost `\begin` (or `\[`) before `pos` that has no matching `\end`. */
export function openEnvironmentAt(pairs, pos) {
  const unclosed = pairs.filter(({ open, close }) => !close && open.to <= pos)
  for (let index = unclosed.length - 1; index >= 0; index -= 1) {
    const pair = unclosed[index]
    // Skip one that an outer, finished environment already left behind.
    const buried = pairs.some(({ open, close }) => close && open.from < pair.open.from &&
      close.from > pair.open.from && close.to <= pos)
    if (!buried) return pair
  }
  return null
}

/**
 * Close the innermost open environment at each cursor with its `\end{…}` (or `\]`). When both
 * the `\begin` and the cursor have only whitespace before them on their lines, the `\end` gets
 * the `\begin` line's indentation, as in LaTeX Workshop.
 */
export function closeEnvironment({ state, dispatch }) {
  if (state.readOnly) return false
  const pairs = pairEnvironments(state.doc.toString())
  let closed = false
  const spec = state.changeByRange((range) => {
    const pair = openEnvironmentAt(pairs, range.from)
    if (!pair) return { range }
    closed = true
    const beginLine = state.doc.lineAt(pair.open.from)
    const beginIndent = state.sliceDoc(beginLine.from, pair.open.from)
    const line = state.doc.lineAt(range.from)
    const before = state.sliceDoc(line.from, range.from)
    const aligned = !beginIndent.trim() && !before.trim()
    const from = aligned ? line.from : range.from
    const insert = textOf(state, (aligned ? beginIndent : '') + closerOf(pair))
    return { changes: { from, to: range.to, insert }, range: EditorSelection.cursor(from + insert.length) }
  })
  if (!closed) return false
  dispatch(state.update(spec, { scrollIntoView: true, userEvent: 'input' }))
  return true
}

/**
 * From a `\begin{…}`, `\end{…}`, `\[` or `\]` under the cursor, move to its partner; elsewhere,
 * move to the `\begin` of the enclosing environment.
 */
export function jumpToPair({ state, dispatch }) {
  const pairs = pairEnvironments(state.doc.toString())
  let moved = false
  const ranges = state.selection.ranges.map((range) => {
    const pos = range.head
    const hits = []
    for (const pair of pairs) {
      if (!pair.close) continue
      for (const token of [pair.open, pair.close]) {
        // A token containing the cursor wins over one that only ends at it.
        if (token.from <= pos && pos < token.to) hits.unshift({ pair, token })
        else if (token.to === pos) hits.push({ pair, token })
      }
    }
    let target = null
    if (hits.length) {
      const { pair, token } = hits[0]
      target = token === pair.open ? pair.close.from : pair.open.from
    } else {
      target = enclosingPairs(pairs, pos).at(-1)?.open.from ?? null
    }
    if (target === null) return range
    moved = true
    return EditorSelection.cursor(target)
  })
  if (!moved) return false
  dispatch(state.update({ selection: EditorSelection.create(ranges, state.selection.mainIndex), scrollIntoView: true, userEvent: 'select' }))
  return true
}

// ---------------------------------------------------------------------------------------------
// Wrapping

/** Replace each selection with `\\{selection}` and put the cursor after the backslash. */
export function wrapInCommand({ state, dispatch }) {
  if (state.readOnly) return false
  dispatch(state.update(state.changeByRange((range) => ({
    changes: [{ from: range.from, insert: '\\{' }, { from: range.to, insert: '}' }],
    range: EditorSelection.cursor(range.from + 1)
  })), { scrollIntoView: true, userEvent: 'input' }))
  return true
}

/** The whole lines each selection touches, merged where they overlap: `[{ from, to }]` line numbers. */
function selectedLineBlocks(state) {
  const blocks = []
  for (const range of [...state.selection.ranges].sort((a, b) => a.from - b.from)) {
    const first = state.doc.lineAt(range.from).number
    let last = state.doc.lineAt(range.to).number
    // A selection ending at the start of a line does not include that line.
    if (last > first && state.doc.line(last).from === range.to) last -= 1
    const previous = blocks.at(-1)
    if (previous && first <= previous.to) previous.to = Math.max(previous.to, last)
    else blocks.push({ from: first, to: last })
  }
  return blocks
}

/**
 * Wrap the lines of each selection in `\begin{}…\end{}`, indenting them by one indent unit, and
 * leave a cursor in both empty names so typing fills them in together. On a blank line with no
 * selection, insert an empty environment.
 */
export function wrapInEnvironment({ state, dispatch }) {
  if (state.readOnly) return false
  const unit = state.facet(indentUnit)
  const changes = []
  const cursors = []
  let delta = 0
  for (const block of selectedLineBlocks(state)) {
    const first = state.doc.line(block.from)
    const last = state.doc.line(block.to)
    const lines = state.sliceDoc(first.from, last.to).split(state.lineBreak)
    const indent = leadingSpace(lines[0])
    const body = lines.length === 1 && !lines[0].trim()
      ? [indent + unit]
      : lines.map((line) => line.trim() ? unit + line : line)
    const head = indent + '\\begin{'
    const text = head + '}\n' + body.join('\n') + '\n' + indent + '\\end{}'
    const from = first.from + delta
    cursors.push(EditorSelection.cursor(from + head.length), EditorSelection.cursor(from + text.length - 1))
    const insert = textOf(state, text)
    changes.push({ from: first.from, to: last.to, insert })
    delta += insert.length - (last.to - first.from)
  }
  dispatch(state.update({
    changes, selection: EditorSelection.create(cursors, 0), scrollIntoView: true, userEvent: 'input'
  }))
  return true
}
