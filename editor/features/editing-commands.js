// LaTeX editing commands for the LaTeX Review editor (Section 8). Each export is a CodeMirror
// StateCommand, `({ state, dispatch }) => boolean`, or a factory returning one; they read only the
// editor state, so node tests run them on a bare EditorState. Behaviour follows the VS Code
// LaTeX Workshop extension (MIT, James-Yu/LaTeX-Workshop: src/core/commands.ts,
// src/locate/pair.ts, src/extras/section.ts), adapted to CodeMirror.

import { EditorSelection } from '../vendor/codemirror.mjs'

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
