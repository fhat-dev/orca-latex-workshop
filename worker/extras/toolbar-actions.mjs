// The LaTeX panel's toolbar. Each action names a worker request the panel sends with
// `{ key, sourceFile, ...input }` for the active document. `when` is `always`, `idle` (no build
// running) or `building`. The panel shows the `message` of the answer, if it has one.
export const TOOLBAR_ACTIONS = [
  { id: 'build', label: 'Build', icon: 'play', request: 'review.buildState', input: { compile: true }, when: 'idle' },
  { id: 'stop', label: 'Stop', icon: 'stop', request: 'build.stop', when: 'building' },
  { id: 'word-count', label: 'Count words', icon: 'file-text', request: 'extras.wordCount', when: 'always' },
  { id: 'clean', label: 'Clean', icon: 'delete', request: 'build.clean', when: 'idle' }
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
