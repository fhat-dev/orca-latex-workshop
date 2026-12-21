// LaTeX editing keys for the LaTeX Review editor (Section 8). One extension: the keymap, kept in a
// compartment and rebuilt when the plugin's `edit…` settings change.

import { Compartment, Prec, ViewPlugin, keymap } from '../vendor/codemirror.mjs'
import * as commands from './editing-commands.js'

export const EDIT_DEFAULTS = Object.freeze({
  editItemOnEnter: false,
  editShortcuts: true,
  editEquationEnvironment: 'equation*'
})

const EDIT_CHOICES = Object.freeze({
  editEquationEnvironment: ['equation*', 'equation']
})

/** Settings with wrong types or unknown values fall back to their defaults. */
export function editSettings(values = {}) {
  const settings = { ...EDIT_DEFAULTS }
  for (const [key, fallback] of Object.entries(EDIT_DEFAULTS)) {
    if (typeof values[key] !== typeof fallback) continue
    if (EDIT_CHOICES[key] && !EDIT_CHOICES[key].includes(values[key])) continue
    settings[key] = values[key]
  }
  return settings
}

// Second strokes that Orca or macOS may take for themselves when pressed with Cmd (quit, hide,
// minimise): bound only without the modifier.
const PLAIN_ONLY = new Set(['q', 'h', 'm'])

/** `Mod-l <key>` and `Mod-l Mod-<key>`, like LaTeX Workshop's `Cmd/Ctrl+L` chords. */
export function chord(key, run) {
  const parts = key.split('-')
  const base = parts.pop() || '-'
  const modifiers = parts.join('-')
  const keys = [`Mod-l ${key}`]
  if (!PLAIN_ONLY.has(base.toLowerCase())) keys.push(`Mod-l ${modifiers ? modifiers + '-' : ''}Mod-${base}`)
  return keys.map((stroke) => ({ key: stroke, run, preventDefault: true }))
}

/** Key bindings for `settings` (already normalised by `editSettings`). */
export function editingBindings(settings, { context = () => ({}), notify = () => {} } = {}) {
  const bindings = []
  if (settings.editItemOnEnter) bindings.push({ key: 'Enter', run: commands.continueItem })
  if (settings.editShortcuts) {
    bindings.push(
      ...chord('Enter', commands.insertItem),
      ...chord('x', commands.closeEnvironment),
      ...chord('j', commands.jumpToPair),
      ...chord('w', commands.wrapInCommand),
      ...chord('Shift-w', commands.wrapInEnvironment),
      ...chord('m', commands.toggleEquation(settings.editEquationEnvironment)),
      ...chord('a', commands.selectEnvironment),
      ...chord('h', commands.selectSection),
      ...chord('[', commands.shiftSections(-1)),
      ...chord(']', commands.shiftSections(1)),
      ...chord('d', commands.selectEnvironmentNames),
      ...chord('o', commands.insertRootComment(context, notify)),
      ...Object.entries(commands.FONT_KEYS).flatMap(([key, [text, math]]) => chord(key, commands.toggleFont(text, math)))
    )
  }
  return bindings
}

/**
 * The editing extension. `settings` is the frame's `orca.settings` (optional in tests);
 * `context()` returns `{ root, sourceFile }` (worktree-relative) and `notify(message)` shows a
 * short message in the toolbar.
 */
export function latexEditing({ settings = globalThis.orca?.settings, context = () => ({}), notify = () => {} } = {}) {
  const slot = new Compartment()
  const build = (values) => Prec.high(keymap.of(editingBindings(editSettings(values), { context, notify })))
  const loader = ViewPlugin.define((view) => {
    let destroyed = false
    const load = async () => {
      try {
        const values = await settings.get()
        if (!destroyed) view.dispatch({ effects: slot.reconfigure(build(values)) })
      } catch {
        // Keep the current bindings when settings cannot be read.
      }
    }
    const subscription = settings?.onDidChange?.(() => void load())
    if (settings) void load()
    return {
      destroy() {
        destroyed = true
        subscription?.dispose?.()
      }
    }
  })
  return [slot.of(build({})), loader]
}
