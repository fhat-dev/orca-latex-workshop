// LaTeX editing commands for the LaTeX Review editor (Section 8). Each export is a CodeMirror
// StateCommand, `({ state, dispatch }) => boolean`, or a factory returning one; they read only the
// editor state, so node tests run them on a bare EditorState. Behaviour follows the VS Code
// LaTeX Workshop extension (MIT, James-Yu/LaTeX-Workshop: src/core/commands.ts,
// src/locate/pair.ts, src/extras/section.ts), adapted to CodeMirror.

import { EditorSelection, indentUnit } from '../vendor/codemirror.mjs'
import { documentEnd, enclosingPairs, mathModeAt, pairEnvironments, SECTION_LEVELS, sectionHeadings, VERBATIM } from './latex-structure.js'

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
  const verbatim = pairEnvironments(state.doc.toString()).filter(({ kind, name }) => kind === 'env' && VERBATIM.has(name))
  for (const range of state.selection.ranges) {
    if (verbatim.some(({ open, close }) => open.to <= range.head && (!close || range.head <= close.from))) return false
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
  const done = new Set()
  const spec = state.changeByRange((range) => {
    const pair = openEnvironmentAt(pairs, range.from)
    if (!pair || done.has(pair)) return { range }
    done.add(pair)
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

// ---------------------------------------------------------------------------------------------
// Fonts

const SEARCH_LIMIT = 20_000
const escaped = (text, index) => {
  let count = 0
  while (index - count - 1 >= 0 && text[index - count - 1] === '\\') count += 1
  return count % 2 === 1
}

/** The index of the `}` matching the `{` at `open`, or -1. */
export function matchingBrace(text, open) {
  let depth = 0
  const end = Math.min(text.length, open + SEARCH_LIMIT)
  for (let index = open; index < end; index += 1) {
    const ch = text[index]
    if ((ch !== '{' && ch !== '}') || escaped(text, index)) continue
    depth += ch === '{' ? 1 : -1
    if (depth === 0) return index
  }
  return -1
}

/** The innermost `\name{…}` around `pos`: `{ from, to, argFrom, argTo }`, or null. */
export function commandAround(text, name, pos) {
  const needle = `\\${name}{`
  let at = text.lastIndexOf(needle, pos - 1)
  while (at !== -1 && pos - at <= SEARCH_LIMIT) {
    const argFrom = at + needle.length
    if (!escaped(text, at) && argFrom <= pos) {
      const close = matchingBrace(text, argFrom - 1)
      if (close >= pos) return { from: at, to: close + 1, argFrom, argTo: close }
    }
    at = at === 0 ? -1 : text.lastIndexOf(needle, at - 1)
  }
  return null
}

/**
 * Toggle `\name{…}`, as LaTeX Workshop's font shortcuts do. A selection that is already
 * `\name{…}` is unwrapped, any other selection is wrapped (and stays selected, so pressing the
 * keys again undoes it). A cursor inside `\name{…}` unwraps it; elsewhere `\name{}` is inserted
 * with the cursor inside. `math` replaces `text` where the selection starts in math mode.
 */
export function toggleFont(text, math = text) {
  return ({ state, dispatch }) => {
    if (state.readOnly) return false
    const doc = state.doc.toString()
    const edits = []
    // Several cursors inside the same `\name{…}` unwrap it once; overlapping edits are skipped.
    const claim = (edit) => {
      const clash = edits.find((other) => edit.from < other.to && other.from < edit.to ||
        (edit.from === edit.to && other.from === other.to && edit.from === other.from))
      if (clash) return clash.from === edit.from && clash.to === edit.to ? clash : null
      edits.push(edit)
      return edit
    }
    // Each plan maps the old selection range to its new one once all edits are applied.
    const plans = state.selection.ranges.map((range) => {
      const name = mathModeAt(doc, range.from) ? math : text
      const names = [...new Set([name, text, math])]
      if (range.empty) {
        for (const candidate of names) {
          const around = commandAround(doc, candidate, range.head)
          if (!around) continue
          const edit = claim({ from: around.from, to: around.to, insert: doc.slice(around.argFrom, around.argTo) })
          if (!edit) return (changes) => EditorSelection.cursor(changes.mapPos(range.head))
          return (changes) => EditorSelection.cursor(changes.mapPos(around.from, -1) + range.head - around.argFrom)
        }
        const head = `\\${name}{`
        const edit = claim({ from: range.from, to: range.from, insert: head + '}' })
        if (!edit) return (changes) => EditorSelection.cursor(changes.mapPos(range.head))
        return (changes) => EditorSelection.cursor(changes.mapPos(range.from, -1) + head.length)
      }
      const selected = doc.slice(range.from, range.to)
      for (const candidate of names) {
        const head = `\\${candidate}{`
        if (selected.startsWith(head) && matchingBrace(selected, head.length - 1) === selected.length - 1) {
          const inner = selected.slice(head.length, -1)
          claim({ from: range.from, to: range.to, insert: inner })
          return (changes) => {
            const from = changes.mapPos(range.from, -1)
            return EditorSelection.range(from, from + inner.length)
          }
        }
      }
      const head = `\\${name}{`
      claim({ from: range.from, to: range.from, insert: head })
      claim({ from: range.to, to: range.to, insert: '}' })
      return (changes) => EditorSelection.range(changes.mapPos(range.from, -1), changes.mapPos(range.to, 1))
    })
    const changes = state.changes(edits)
    dispatch(state.update({
      changes,
      selection: EditorSelection.create(plans.map((plan) => plan(changes)), state.selection.mainIndex),
      scrollIntoView: true,
      userEvent: 'input'
    }))
    return true
  }
}

/** Second key → [text command, math command], following LaTeX Workshop's `Cmd/Ctrl+L` keys. */
export const FONT_KEYS = Object.freeze({
  b: ['textbf', 'mathbf'],
  i: ['textit', 'mathit'],
  u: ['underline', 'underline'],
  e: ['emph', 'emph'],
  r: ['textrm', 'mathrm'],
  t: ['texttt', 'mathtt'],
  s: ['textsl', 'mathsf'],
  c: ['textsc', 'mathcal'],
  n: ['textnormal', 'textnormal'],
  6: ['textsuperscript', 'textsuperscript'],
  '-': ['textsubscript', 'textsubscript'],
  'Shift-b': ['mathbb', 'mathbb']
})

// ---------------------------------------------------------------------------------------------
// Display math

const EQUATIONS = new Set(['equation', 'equation*', 'displaymath'])

/**
 * Toggle the display math around the main cursor between `\[…\]` and `\begin{<environment>}…`.
 * An enclosing `equation`, `equation*` or `displaymath` becomes `\[…\]`; other environments are
 * left alone.
 */
export function toggleEquation(environment = 'equation*') {
  return ({ state, dispatch }) => {
    if (state.readOnly) return false
    const pairs = pairEnvironments(state.doc.toString())
    const pair = enclosingPairs(pairs, state.selection.main.head)
      .filter(({ kind, name, close }) => close && (kind === 'display' || EQUATIONS.has(name))).at(-1)
    if (!pair) return false
    const [open, close] = pair.kind === 'display'
      ? [`\\begin{${environment}}`, `\\end{${environment}}`]
      : ['\\[', '\\]']
    dispatch(state.update({
      changes: [
        { from: pair.open.from, to: pair.open.to, insert: open },
        { from: pair.close.from, to: pair.close.to, insert: close }
      ],
      scrollIntoView: true,
      userEvent: 'input'
    }))
    return true
  }
}

// ---------------------------------------------------------------------------------------------
// Selection

const covers = (outer, inner) => outer.from <= inner.from && inner.to <= outer.to
const same = (a, b) => a.from === b.from && a.to === b.to

/**
 * Select the content of the environment (or `\[…\]`) around each selection; when that is already
 * selected, the whole environment; then the enclosing one, and so on.
 */
export function selectEnvironment({ state, dispatch }) {
  const pairs = pairEnvironments(state.doc.toString()).filter(({ close }) => close)
  let changed = false
  const ranges = state.selection.ranges.map((range) => {
    const outward = enclosingPairs(pairs, range.from).reverse()
    for (const pair of outward) {
      for (const target of [{ from: pair.open.to, to: pair.close.from }, { from: pair.open.from, to: pair.close.to }]) {
        if (covers(target, range) && !same(target, range)) {
          changed = true
          return EditorSelection.range(target.from, target.to)
        }
      }
    }
    return range
  })
  if (!changed) return false
  dispatch(state.update({ selection: EditorSelection.create(ranges, state.selection.mainIndex), scrollIntoView: true, userEvent: 'select' }))
  return true
}

/** Each section as `{ level, from, to }`: from its heading line to the next heading of the same or a higher level, or `\end{document}`. */
export function sectionRanges(state) {
  const text = state.doc.toString()
  const headings = sectionHeadings(text)
  const stop = documentEnd(text)
  return headings.map((heading, index) => {
    const from = state.doc.lineAt(heading.from).from
    const next = headings.slice(index + 1).find(({ level }) => level <= heading.level)
    let to = next ? state.doc.lineAt(next.from).from : text.length
    if (stop !== null && stop > heading.from && stop < to) to = state.doc.lineAt(stop).from
    return { level: heading.level, from, to }
  })
}

/** Select the section around the cursor; when it is already selected, the enclosing section. */
export function selectSection({ state, dispatch }) {
  const range = state.selection.main
  const section = sectionRanges(state)
    .filter((candidate) => covers(candidate, range) && !same(candidate, range))
    .sort((a, b) => b.from - a.from || a.to - b.to)[0]
  if (!section) return false
  dispatch(state.update({ selection: EditorSelection.single(section.from, section.to), scrollIntoView: true, userEvent: 'select' }))
  return true
}

// ---------------------------------------------------------------------------------------------
// Sectioning levels

/**
 * Move every sectioning command on the selected lines (the cursor line when nothing is selected)
 * one level up (`-1`, promote: `\subsection` → `\section`) or down (`+1`, demote), keeping `*` and
 * the optional short title. `\part` and `\subparagraph` stay where they are at either end.
 */
export function shiftSections(step) {
  return ({ state, dispatch }) => {
    if (state.readOnly) return false
    const headings = sectionHeadings(state.doc.toString())
    const changes = []
    const seen = new Set()
    for (const range of state.selection.ranges) {
      const from = state.doc.lineAt(range.from).from
      const to = state.doc.lineAt(range.to).to
      for (const heading of headings) {
        if (heading.from < from || heading.from > to || seen.has(heading.from)) continue
        seen.add(heading.from)
        const level = heading.level + step
        // Shift all or nothing, so a mixed selection keeps its relative levels.
        if (level < 0 || level >= SECTION_LEVELS.length) return false
        changes.push({ from: heading.from + 1, to: heading.to, insert: SECTION_LEVELS[level] })
      }
    }
    if (!changes.length) return false
    dispatch(state.update({ changes, scrollIntoView: true, userEvent: 'input' }))
    return true
  }
}

// ---------------------------------------------------------------------------------------------
// Environment names and the root comment

/** Select the names in both `\begin{…}` and `\end{…}` of the environment around the cursor, so typing renames both. */
export function selectEnvironmentNames({ state, dispatch }) {
  const pairs = pairEnvironments(state.doc.toString())
  const pair = enclosingPairs(pairs, state.selection.main.head).filter(({ kind, close }) => kind === 'env' && close).at(-1)
  if (!pair) return false
  dispatch(state.update({
    selection: EditorSelection.create([
      EditorSelection.range(pair.open.nameFrom, pair.open.nameTo),
      EditorSelection.range(pair.close.nameFrom, pair.close.nameTo)
    ], 0),
    scrollIntoView: true,
    userEvent: 'select'
  }))
  return true
}

/** POSIX path from folder `from` to file `to`, both relative to the same root. */
export function relativePath(from, to) {
  const parts = (value) => value.replaceAll('\\', '/').split('/').filter((part) => part && part !== '.')
  const source = parts(from)
  const target = parts(to)
  let shared = 0
  while (shared < source.length && shared < target.length - 1 && source[shared] === target[shared]) shared += 1
  return [...source.slice(shared).map(() => '..'), ...target.slice(shared)].join('/')
}

const MAGIC_ROOT = /^\s*%\s*!\s*TEX\s+root\s*=/i
const ROOT_SEARCH_LINES = 20

/**
 * Insert `% !TEX root = <main document>` on the first line, or update an existing one near the
 * top. `context()` gives `{ root, sourceFile }` relative to the worktree; `notify` explains why
 * nothing changed.
 */
export function insertRootComment(context, notify = () => {}) {
  return ({ state, dispatch }) => {
    if (state.readOnly) return false
    const { root, sourceFile } = context() ?? {}
    const normal = (value) => value?.replaceAll('\\', '/')
    if (!root) {
      notify('Choose the main document first.')
      return true
    }
    if (!sourceFile) {
      notify('Workshop could not tell which file in the worktree this editor shows.')
      return true
    }
    if (normal(root) === normal(sourceFile)) {
      notify('This file is the main document.')
      return true
    }
    const folder = normal(sourceFile).split('/').slice(0, -1).join('/')
    const comment = `% !TEX root = ${relativePath(folder, root)}`
    for (let number = 1; number <= Math.min(ROOT_SEARCH_LINES, state.doc.lines); number += 1) {
      const line = state.doc.line(number)
      if (!MAGIC_ROOT.test(line.text)) continue
      if (line.text.trim() === comment) {
        notify('This file already names its main document.')
        return true
      }
      dispatch(state.update({ changes: { from: line.from, to: line.to, insert: comment }, scrollIntoView: true, userEvent: 'input' }))
      return true
    }
    dispatch(state.update({ changes: { from: 0, insert: textOf(state, comment + '\n') }, userEvent: 'input' }))
    return true
  }
}
