// The LaTeX panel's toolbar. Each action names a worker request the panel sends with
// `{ key, sourceFile, ...input }` for the active document. `when` is `always`, `idle` (no build
// running) or `building`. Other sections add their actions here, one line each, e.g.
//   { id: 'stop', label: 'Stop', icon: 'stop', request: 'build.stop', when: 'building' },
export const TOOLBAR_ACTIONS = [
  { id: 'build', label: 'Build', icon: 'play', request: 'review.buildState', input: { compile: true }, when: 'idle' },
  { id: 'word-count', label: 'Count words', icon: 'file-text', request: 'extras.wordCount', when: 'always' }
]

/** The actions to show for a document, with the request input filled in. */
export function toolbarActions(document, building, actions = TOOLBAR_ACTIONS) {
  if (!document) return []
  return actions
    .filter(({ when = 'always' }) => when === 'always' || (when === 'building') === building)
    .map(({ id, label, icon, request, input = {} }) => ({
      id, label, icon, request, input: { ...input, key: document.key, sourceFile: document.sourceFile }
    }))
}
