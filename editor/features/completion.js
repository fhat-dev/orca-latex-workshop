// LaTeX completion for the LaTeX Review editor: references, citations, file paths, environments,
// commands and `@` shortcuts. The logic is in completion-sources.js; this file connects it to
// CodeMirror and keeps a short-lived copy of the worker's project index.
import { EditorState, snippetCompletion, startCompletion } from '../vendor/codemirror.mjs'
import { bufferLabels, complete } from './completion-sources.js'

const STALE_MS = 3000

/**
 * `request()` returns the `complete.index` payload, or null when the review session is not ready
 * yet. Completion works without it, offering only built-in commands and environments.
 * `enabled()` reads the completeEnabled setting in the frame, so the setting holds even when the
 * worker never answers (for example when the review session cannot start). Nothing is suggested
 * until it has answered once.
 */
export function latexCompletion({ request, enabled: readEnabled = () => true }) {
  let data = null
  let enabled
  let loadedAt = 0
  let loading = null

  function load() {
    if (!loading && Date.now() - loadedAt > STALE_MS) {
      const setting = Promise.resolve().then(readEnabled).then((value) => {
        enabled = value !== false
      }, () => {
        // Unreadable: fall back to the worker's answer.
        enabled = undefined
      })
      const index = Promise.resolve().then(request).then((result) => {
        if (result) data = result
      }, (error) => {
        console.warn('LaTeX completion index unavailable:', error?.message ?? error)
      })
      loading = Promise.all([setting, index]).finally(() => {
        loadedAt = Date.now()
        loading = null
      })
    }
    // Answer from the previous index while a fresh one loads, so typing never waits.
    return (data && loadedAt) || !loading ? Promise.resolve(data) : loading.then(() => data)
  }

  // `extend` characters after the cursor are replaced too, such as an auto-closed brace.
  function toCompletion(option, extend) {
    const { snippet, restart, ...rest } = option
    const completion = snippet ? snippetCompletion(snippet, rest) : rest
    if (!restart && !extend) return completion
    const insert = completion.apply ?? completion.label
    return {
      ...completion,
      apply(view, picked, from, to) {
        const end = Math.min(view.state.doc.length, to + extend)
        if (typeof insert === 'function') insert(view, picked, from, end)
        else view.dispatch({ changes: { from, to: end, insert }, selection: { anchor: from + insert.length }, userEvent: 'input.complete' })
        if (restart) startCompletion(view)
      }
    }
  }

  async function source(context) {
    const { state, pos } = context
    const line = state.doc.lineAt(pos)
    const before = line.text.slice(0, pos - line.from)
    const after = line.text.slice(pos - line.from)
    const current = await load()
    if (enabled === false || current?.enabled === false || context.aborted) return null
    const result = complete(before, after, current, {
      bufferLabels: () => bufferLabels(state.doc.toString()),
      textBefore: () => state.sliceDoc(Math.max(0, pos - 200_000), pos),
      explicit: context.explicit
    })
    if (!result?.options.length) return null
    return {
      from: line.from + result.from,
      to: line.from + result.to,
      options: result.options.map((option) => toCompletion(option, result.extend ?? 0)),
      filter: result.filter !== false
    }
  }

  return EditorState.languageData.of(() => [{ autocomplete: source }])
}
