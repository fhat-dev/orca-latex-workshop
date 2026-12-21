// LaTeX completion for the LaTeX Review editor: references, citations, file paths, environments,
// commands and `@` shortcuts. The logic is in completion-sources.js; this file connects it to
// CodeMirror and keeps a short-lived copy of the worker's project index.
import { EditorState, snippetCompletion, startCompletion } from '../vendor/codemirror.mjs'
import { bufferLabels, complete } from './completion-sources.js'

const STALE_MS = 3000

/**
 * `request()` returns the `complete.index` payload, or null when the review session is not ready
 * yet. Completion works without it, offering only built-in commands and environments.
 */
export function latexCompletion({ request }) {
  let data = null
  let loadedAt = 0
  let loading = null

  function load() {
    if (!loading && Date.now() - loadedAt > STALE_MS) {
      loading = Promise.resolve().then(request).then((result) => {
        if (result) data = result
      }, (error) => {
        console.warn('LaTeX completion index unavailable:', error?.message ?? error)
      }).finally(() => {
        loadedAt = Date.now()
        loading = null
      })
    }
    // Answer from the previous index while a fresh one loads, so typing never waits.
    return data || !loading ? Promise.resolve(data) : loading.then(() => data)
  }

  function toCompletion(option) {
    const { snippet, restart, ...rest } = option
    const completion = snippet ? snippetCompletion(snippet, rest) : rest
    if (!restart) return completion
    const insert = completion.apply ?? completion.label
    return {
      ...completion,
      apply(view, picked, from, to) {
        if (typeof insert === 'function') insert(view, picked, from, to)
        else view.dispatch({ changes: { from, to, insert }, selection: { anchor: from + insert.length }, userEvent: 'input.complete' })
        startCompletion(view)
      }
    }
  }

  async function source(context) {
    const { state, pos } = context
    const line = state.doc.lineAt(pos)
    const before = line.text.slice(0, pos - line.from)
    const after = line.text.slice(pos - line.from)
    const current = await load()
    if (current?.enabled === false || context.aborted) return null
    const result = complete(before, after, current, {
      bufferLabels: () => bufferLabels(state.doc.toString()),
      textBefore: () => state.sliceDoc(Math.max(0, pos - 200_000), pos),
      explicit: context.explicit
    })
    if (!result?.options.length) return null
    return {
      from: line.from + result.from,
      to: line.from + result.to,
      options: result.options.map(toCompletion),
      filter: result.filter !== false
    }
  }

  return EditorState.languageData.of(() => [{ autocomplete: source }])
}
