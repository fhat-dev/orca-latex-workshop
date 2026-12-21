// Source → PDF (forward SyncTeX) from the LaTeX Review editor: a toolbar button and
// Cmd/Ctrl+Alt+J show the cursor's line in the browser review, optionally after each build.
import { keymap, Prec } from '../vendor/codemirror.mjs'

/** Cmd+Alt+J on macOS, Ctrl+Alt+J elsewhere, as in LaTeX Workshop. */
export function synctexKeymap(show) {
  return Prec.high(keymap.of([{ key: 'Mod-Alt-j', preventDefault: true, run: () => { show(); return true } }]))
}

/** The 1-based line of the main cursor. */
export function cursorLine(view) {
  return view.state.doc.lineAt(view.state.selection.main.head).number
}

/** What to tell the user about a forward search result. */
export function describeForward(result) {
  if (!result || result.skipped) return ''
  if (result.external?.error) return result.external.error
  return result.viewers || result.external ? `Page ${result.page}` : `Page ${result.page}. Open in browser to see it.`
}

/**
 * Asks the worker to show `file:line` in the browser PDF. `auto` marks the after-build call,
 * which the worker ignores unless that setting is on.
 */
export function forwardSync(request, { key, file, line, auto = false }) {
  return request('synctex.forward', { key, file, line, auto })
}
