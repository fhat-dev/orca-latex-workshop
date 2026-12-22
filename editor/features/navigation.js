// Section 7 (navigation) in the LaTeX Review editor: folding, smart expand selection, go to
// definition (F12 or Cmd/Ctrl-click) and the outline pane.
import {
  Compartment, EditorSelection, EditorView, foldService, keymap, Prec, StateEffect, StateField
} from '../vendor/codemirror.mjs'
import { expandRange, foldRanges, tokenAt } from './navigation-structure.js'
import { withText } from './request-text.js'

/**
 * `host` connects the features to the editor page:
 *   context(): { key, sourceFile } | null   the review session and this file (relative path)
 *   jump(line)                             moves the cursor to a line of this file
 *   feedback(message)                      shows a short message in the toolbar
 *   buildNumber(): number | null           changes after each build
 */

// Folding -------------------------------------------------------------------------------------

const foldCache = new WeakMap()
function foldsFor(doc) {
  if (!foldCache.has(doc)) foldCache.set(doc, foldRanges(doc.toString()))
  return foldCache.get(doc)
}

const latexFolding = foldService.of((state, lineStart) => {
  const line = state.doc.lineAt(lineStart)
  const end = foldsFor(state.doc).get(line.number)
  if (!end || end <= line.number || end > state.doc.lines) return null
  return { from: line.to, to: state.doc.line(end).to }
})

// Expand and shrink selection ------------------------------------------------------------------

const pushSelection = StateEffect.define()
const popSelection = StateEffect.define()
const expandHistory = StateField.define({
  create: () => [],
  update(stack, transaction) {
    for (const effect of transaction.effects) {
      if (effect.is(pushSelection)) return [...stack, effect.value]
      if (effect.is(popSelection)) return stack.slice(0, -1)
    }
    return transaction.docChanged || transaction.selection ? [] : stack
  }
})

export function expandSelection(view) {
  const { main } = view.state.selection
  const next = expandRange(view.state.doc.toString(), main.from, main.to)
  if (!next) return false
  view.dispatch({
    selection: EditorSelection.single(next[0], next[1]),
    effects: pushSelection.of({ anchor: main.anchor, head: main.head }),
    scrollIntoView: true
  })
  return true
}

export function shrinkSelection(view) {
  const previous = view.state.field(expandHistory).at(-1)
  if (!previous) return false
  view.dispatch({ selection: EditorSelection.single(previous.anchor, previous.head), effects: popSelection.of(null) })
  return true
}

// Go to definition ---------------------------------------------------------------------------

function describe(token) {
  if (token.kind === 'macro') return '\\' + token.name
  return `\\${token.command}{${token.name}}`
}

async function goToDefinition(view, host, token) {
  const context = host.context()
  if (!context) {
    host.feedback('Wait for the review to load, then try again.')
    return
  }
  const input = withText({
    key: context.key, file: context.sourceFile ?? null, kind: token.kind, name: token.name, dir: token.dir ?? null
  }, view.state.doc.toString())
  try {
    const target = await orca.plugin.request('outline.definition', input)
    if (!target) {
      host.feedback(`No definition found for ${describe(token)}${input.text === null ? ' in the saved files. This file is too large to search unsaved changes' : ''}.`)
      return
    }
    await openLocation(host, target)
  } catch (error) {
    host.feedback(error.message)
  }
}

async function openLocation(host, { file, line }) {
  const context = host.context()
  if (!context) return
  if (file === context.sourceFile) {
    host.feedback('')
    host.jump(line)
    return
  }
  const result = await orca.plugin.request('outline.open', { key: context.key, file, line })
  host.feedback(result?.lineIgnored && line > 1 ? `Opened ${file}. Go to line ${line}.` : '')
}

function definitionAtCursor(view, host) {
  const token = tokenAt(view.state.doc.toString(), view.state.selection.main.head)
  if (!token) {
    host.feedback('Place the cursor on a \\ref, \\cite, \\input or macro name.')
    return true
  }
  void goToDefinition(view, host, token)
  return true
}

const isMac = /Mac|iPhone|iPad/.test(navigator.platform)

function definitionClick(host) {
  return EditorView.domEventHandlers({
    mousedown(event, view) {
      if (event.button !== 0 || !(isMac ? event.metaKey : event.ctrlKey) || event.altKey || event.shiftKey) return false
      const position = view.posAtCoords({ x: event.clientX, y: event.clientY })
      if (position == null) return false
      const token = tokenAt(view.state.doc.toString(), position)
      if (!token) return false
      event.preventDefault()
      void goToDefinition(view, host, token)
      return true
    }
  })
}

// Extensions and settings ----------------------------------------------------------------------

const foldingSlot = new Compartment()

/** The CodeMirror extensions for navigation; add them to the editor's extension list. */
export function navigationExtensions(host) {
  return [
    foldingSlot.of(latexFolding),
    expandHistory,
    Prec.high(keymap.of([
      // VS Code's keys; on macOS Shift-Option-Arrow stays "select by word".
      { key: 'Shift-Alt-ArrowRight', mac: 'Ctrl-Shift-Cmd-ArrowRight', run: expandSelection },
      { key: 'Shift-Alt-ArrowLeft', mac: 'Ctrl-Shift-Cmd-ArrowLeft', run: shrinkSelection },
      { key: 'F12', run: (view) => definitionAtCursor(view, host) }
    ])),
    definitionClick(host),
    EditorView.updateListener.of((update) => host.onUpdate?.(update))
  ]
}

async function applySettings(view) {
  const folding = await orca.settings.get('outlineFolding').catch(() => true) !== false
  if (folding === (foldingSlot.get(view.state) === latexFolding)) return
  const scroll = view.scrollSnapshot()
  view.dispatch({ effects: foldingSlot.reconfigure(folding ? latexFolding : []) })
  // The fold gutter redraws its arrows on an edit or a scroll, not for this: start it afresh.
  view.setState(view.state)
  view.dispatch({ effects: scroll })
}

// Outline pane ---------------------------------------------------------------------------------

const $ = (id) => document.getElementById(id)
const STORAGE_KEY = 'latex-workshop.outline.open'
const KIND_LABEL = { figure: 'Figure', table: 'Table' }

function rowLabel(item) {
  if (item.kind === 'section') return [item.number, item.title].filter(Boolean).join(' ')
  const name = [KIND_LABEL[item.kind] ?? item.kind, item.number].filter(Boolean).join(' ')
  return `${name}: ${item.title || item.label || '(no caption)'}`
}

function remembered() {
  try {
    return localStorage.getItem(STORAGE_KEY) === 'true'
  } catch {
    return false
  }
}

function remember(open) {
  try {
    localStorage.setItem(STORAGE_KEY, String(open))
  } catch {
    // Storage may be unavailable in an isolated frame; the pane just starts closed.
  }
}

/** Wires the outline pane and settings to `view`. Call once after the editor is created. */
export function startNavigation(view, host) {
  const pane = $('outline')
  const toggle = $('toggle-outline')
  const filter = $('outline-filter')
  const list = $('outline-items')
  const status = $('outline-status')
  let items = []
  // The outline of a large file comes from its saved text; see request-text.js.
  let fromSaved = false
  let rows = []
  let loadedBuild
  let dirty = true
  let loading = false
  // False until the pane shows `items`, not an error or the first loading message.
  let rendered = false
  let timer
  let editTimer
  let current = -1

  void applySettings(view)
  const settingsChange = orca.settings.onDidChange?.(() => {
    void applySettings(view)
    dirty = true
    void refresh()
  })

  function render() {
    const query = filter.value.trim().toLowerCase()
    const matches = (item) => !query || [rowLabel(item), item.label ?? '', item.file].some((text) => text.toLowerCase().includes(query))
    rows = []
    const elements = []
    items.forEach((item, index) => {
      if (!matches(item)) return
      const row = document.createElement('li')
      const button = document.createElement('button')
      button.type = 'button'
      button.className = 'outline-row'
      button.dataset.kind = item.kind
      button.style.setProperty('--depth', String(query ? 0 : item.depth))
      button.textContent = rowLabel(item)
      button.title = `${item.file}:${item.line}`
      button.addEventListener('click', () => void open(item))
      row.append(button)
      rows[index] = button
      elements.push(row)
    })
    list.replaceChildren(...elements)
    status.hidden = elements.length > 0 && !fromSaved
    status.textContent = [
      elements.length ? '' : items.length ? 'No matches.' : 'No sections, figures or tables yet.',
      fromSaved ? 'This file is large, so the outline follows its saved text.' : ''
    ].filter(Boolean).join(' ')
    highlight(true)
  }

  function highlight(force = false) {
    const context = host.context()
    const line = view.state.doc.lineAt(view.state.selection.main.head).number
    let next = -1
    items.forEach((item, index) => {
      if (item.kind === 'section' && item.file === context?.sourceFile && item.line <= line) next = index
    })
    if (next === current && !force) return
    rows[current]?.removeAttribute('aria-current')
    current = next
    rows[current]?.setAttribute('aria-current', 'location')
  }

  async function open(item) {
    try {
      await openLocation(host, item)
    } catch (error) {
      host.feedback(error.message)
    }
  }

  async function refresh() {
    const context = host.context()
    if (pane.hidden || loading || !context) return
    const build = host.buildNumber()
    if (!dirty && build === loadedBuild) return
    loading = true
    dirty = false
    loadedBuild = build
    try {
      const floats = await orca.settings.get('outlineFloats').catch(() => true)
      const input = withText({ key: context.key, file: context.sourceFile ?? null, floats: floats !== false }, view.state.doc.toString())
      const result = await orca.plugin.request('outline.tree', input)
      const saved = input.text === null
      // Nothing tells the pane about a save, so it keeps asking; the worker's answer is cached.
      if (saved) dirty = true
      if (rendered && saved === fromSaved && JSON.stringify(result.items) === JSON.stringify(items)) return
      items = result.items
      fromSaved = saved
      rendered = true
      render()
    } catch (error) {
      dirty = true
      rendered = false
      status.hidden = false
      status.textContent = error.message
    } finally {
      loading = false
    }
  }

  function show(open) {
    pane.hidden = !open
    toggle.setAttribute('aria-expanded', String(open))
    remember(open)
    clearInterval(timer)
    clearTimeout(editTimer)
    editTimer = null
    if (open) {
      dirty = true
      void refresh()
      // Picks up a new build (its numbers), the session once the review is ready, and a retry
      // after a failed request. Edits refresh after a pause instead (see onUpdate).
      timer = setInterval(() => { if (!editTimer) void refresh() }, 1500)
    }
  }

  host.onUpdate = (update) => {
    if (update.docChanged) {
      dirty = true
      clearTimeout(editTimer)
      editTimer = pane.hidden ? null : setTimeout(() => {
        editTimer = null
        void refresh()
      }, 1000)
    }
    if (update.selectionSet || update.docChanged) highlight()
  }
  toggle.addEventListener('click', () => show(pane.hidden))
  filter.addEventListener('input', render)
  filter.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && filter.value) {
      filter.value = ''
      render()
    } else if (event.key === 'ArrowDown') {
      event.preventDefault()
      list.querySelector('button')?.focus()
    }
  })
  list.addEventListener('keydown', (event) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    const buttons = [...list.querySelectorAll('button')]
    const at = buttons.indexOf(document.activeElement)
    if (at < 0) return
    event.preventDefault()
    if (event.key === 'ArrowUp' && at === 0) filter.focus()
    else buttons[Math.max(0, Math.min(buttons.length - 1, at + (event.key === 'ArrowDown' ? 1 : -1)))].focus()
  })
  if (remembered()) show(true)
  window.addEventListener('pagehide', () => {
    clearInterval(timer)
    clearTimeout(editTimer)
    editTimer = null
    settingsChange?.dispose()
  }, { once: true })
}
