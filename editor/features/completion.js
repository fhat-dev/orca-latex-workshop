// LaTeX completion for the LaTeX Review editor: references, citations, file paths, environments,
// commands and `@` shortcuts. The logic is in completion-sources.js; this file connects it to
// CodeMirror and keeps a short-lived copy of the worker's project index.
import { EditorSelection, EditorState, snippetCompletion, startCompletion } from '../vendor/codemirror.mjs'
import { bufferLabels, complete } from './completion-sources.js'
import { textOf } from './editing-commands.js'

const STALE_MS = 3000

/** What accepting `option` inserts when it cannot be a live snippet, and which part to select. */
function plainInsertion(option) {
  if (!option.snippet) {
    const text = option.apply ?? option.label
    return { text, from: text.length, to: text.length }
  }
  let field
  let text = ''
  let last = 0
  const unescape = (part) => part.replace(/\\([{}])/g, '$1')
  for (const match of option.snippet.matchAll(/[#$]\{((?:\\[{}]|[^{}])*)\}/g)) {
    text += unescape(option.snippet.slice(last, match.index))
    const placeholder = unescape(match[1])
    field ??= { from: text.length, to: text.length + placeholder.length }
    text += placeholder
    last = match.index + match[0].length
  }
  text += unescape(option.snippet.slice(last))
  return { text, ...(field ?? { from: text.length, to: text.length }) }
}

/** The `complete.index` request. Orca refuses `undefined`, so the first one has no version. */
export const indexRequest = (key, version) => version === undefined ? { key } : { key, version }

/**
 * `request(version)` returns the `complete.index` payload, or null when the review session is not ready
 * yet. `version` is the one the last payload carried, if any: the worker may answer
 * `{ unchanged: true, version }` instead of sending the same index again. `scope()` names the
 * session, since versions of different sessions are unrelated. Completion works without it, offering only built-in commands and environments.
 * `enabled()` reads the completeEnabled setting in the frame, so the setting holds even when the
 * worker never answers (for example when the review session cannot start). Nothing is suggested
 * until it has answered once. `onSettings(listener)` reports a changed setting; the next completion
 * then waits for a fresh index instead of answering once more with the old settings.
 */
export function latexCompletion({ request, enabled: readEnabled = () => true, scope = () => '', onSettings }) {
  let data = null
  let version
  let versionScope
  let enabled
  let loadedAt = 0
  let loading = null
  let settingsChanges = 0
  onSettings?.(() => {
    settingsChanges += 1
    loadedAt = 0
  })

  function load() {
    if (!loading && Date.now() - loadedAt > STALE_MS) {
      const setting = Promise.resolve().then(readEnabled).then((value) => {
        enabled = value !== false
      }, () => {
        // Unreadable: fall back to the worker's answer.
        enabled = undefined
      })
      const current = scope()
      const seen = settingsChanges
      if (current !== versionScope) version = undefined
      const index = Promise.resolve().then(() => request(version)).then((result) => {
        if (!result || result.unchanged) return
        data = result
        version = result.version
        versionScope = current
      }, (error) => {
        console.warn('LaTeX completion index unavailable:', error?.message ?? error)
      })
      loading = Promise.all([setting, index]).finally(() => {
        loadedAt = seen === settingsChanges ? Date.now() : 0
        loading = null
      })
    }
    // Answer from the previous index while a fresh one loads, so typing never waits.
    return (data && loadedAt) || !loading ? Promise.resolve(data) : loading.then(() => (loadedAt ? data : load()))
  }

  function completeAt(state, pos, options) {
    const line = state.doc.lineAt(pos)
    const result = complete(line.text.slice(0, pos - line.from), line.text.slice(pos - line.from), data, {
      bufferLabels: () => bufferLabels(state.doc.toString()),
      textBefore: () => state.sliceDoc(Math.max(0, pos - 200_000), pos),
      around: () => ({ before: state.doc.sliceString(0, pos), after: state.doc.sliceString(pos) }),
      ...options
    })
    return result && { ...result, from: line.from + result.from, to: line.from + result.to }
  }

  // With several cursors, complete at each one that has the same text before it, fitted to what
  // follows that cursor. Snippets have one cursor, so their text goes in as it is.
  function applyToAll(view, { label }, from, to) {
    const { state } = view
    const typed = state.sliceDoc(from, to)
    view.dispatch(state.update(state.changeByRange((range) => {
      const own = range.empty ? completeAt(state, range.head, { nameOnly: true }) : null
      const option = own?.options.find((candidate) => candidate.label === label)
      if (!option || state.sliceDoc(own.from, own.to) !== typed) return { range }
      const { text, from: anchor, to: head } = plainInsertion(option)
      return {
        changes: { from: own.from, to: own.to + (option.extend ?? own.extend ?? 0), insert: textOf(state, text) },
        range: EditorSelection.range(own.from + anchor, own.from + head)
      }
    }), { scrollIntoView: true, userEvent: 'input.complete' }))
  }

  // `extend` characters after the cursor are replaced too, such as an auto-closed brace.
  function toCompletion(option, resultExtend, several) {
    const { snippet, restart, extend = resultExtend, ...rest } = option
    if (several) {
      return {
        ...rest,
        apply(view, picked, from, to) {
          applyToAll(view, picked, from, to)
          if (restart) startCompletion(view)
        }
      }
    }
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
    const current = await load()
    if (enabled === false || current?.enabled === false || context.aborted) return null
    const several = state.selection.ranges.length > 1
    const result = completeAt(state, pos, { nameOnly: several })
    if (!result?.options.length) return null
    return {
      from: result.from,
      to: result.to,
      options: result.options.map((option) => toCompletion(option, result.extend ?? 0, several)),
      filter: result.filter !== false
    }
  }

  return EditorState.languageData.of(() => [{ autocomplete: source }])
}
