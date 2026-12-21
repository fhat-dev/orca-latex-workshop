import assert from 'node:assert/strict'
import { test } from 'node:test'
import { EditorSelection, EditorState, indentUnit } from '../editor/vendor/codemirror.mjs'
import * as commands from '../editor/features/editing-commands.js'
import { chord, editingBindings, editSettings, EDIT_DEFAULTS } from '../editor/features/editing.js'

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

test('editing settings default to today\'s Enter and add Cmd/Ctrl+L chords', () => {
  assert.deepEqual(editSettings({}), EDIT_DEFAULTS)
  assert.deepEqual(editSettings({ editItemOnEnter: 'yes', editShortcuts: false }), { ...EDIT_DEFAULTS, editShortcuts: false })
  const keys = (values) => editingBindings(editSettings(values)).map(({ key }) => key)
  assert.ok(!keys({}).includes('Enter'))
  assert.ok(keys({ editItemOnEnter: true }).includes('Enter'))
  assert.ok(keys({}).includes('Mod-l Mod-Enter'))
  assert.deepEqual(keys({ editShortcuts: false }), [])
  assert.deepEqual(chord('Shift-w', () => true).map(({ key }) => key), ['Mod-l Shift-w', 'Mod-l Shift-Mod-w'])
  assert.deepEqual(chord('-', () => true).map(({ key }) => key), ['Mod-l -', 'Mod-l Mod--'])
  assert.deepEqual(chord('q', () => true).map(({ key }) => key), ['Mod-l q'])
})
