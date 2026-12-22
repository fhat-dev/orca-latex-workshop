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

// LaTeX Workshop's prefix is Mod-l, which Orca takes for its right sidebar before this frame sees
// it. `;` is the key beside it, and neither Orca nor CodeMirror binds it on any platform.
const PREFIX = 'Mod-;'

/**
 * `PREFIX`, released, then `key` alone. Orca also intercepts many Mod keys, so the second stroke has
 * no modifier. CodeMirror names Shift with a letter by its capital: `W`, not `Shift-w`.
 */
export function chord(key, run) {
  return { key: `${PREFIX} ${key}`, run, preventDefault: true }
}

/** Key bindings for `settings` (already normalised by `editSettings`). */
export function editingBindings(settings, { context = () => ({}), notify = () => {} } = {}) {
  const bindings = []
  if (settings.editItemOnEnter) bindings.push({ key: 'Enter', run: commands.continueItem })
  if (settings.editShortcuts) {
    bindings.push(
      chord('Enter', commands.insertItem),
      chord('x', commands.closeEnvironment),
      chord('j', commands.jumpToPair),
      chord('w', commands.wrapInCommand),
      chord('W', commands.wrapInEnvironment),
      chord('m', commands.toggleEquation(settings.editEquationEnvironment)),
      chord('a', commands.selectEnvironment),
      chord('h', commands.selectSection),
      chord('[', commands.shiftSections(-1)),
      chord(']', commands.shiftSections(1)),
      chord('d', commands.selectEnvironmentNames),
      chord('o', commands.insertRootComment(context, notify)),
      ...Object.entries(commands.FONT_KEYS).map(([key, [text, math]]) => chord(key, commands.toggleFont(text, math)))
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
