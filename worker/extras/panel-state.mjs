// What the LaTeX panel shows for the active document.
import { toolbarActions } from './toolbar-actions.mjs'

const MAX_ISSUES = 20

/** A JSON-safe summary of a word count result. */
export function wordCountSummary(result) {
  if (!result) return null
  if (result.missing) return { missing: true }
  if (result.error) return { error: result.error }
  return { ...result.count, scope: result.target.scope, file: result.target.relative }
}

export function panelState(document, lastCount) {
  if (!document) return { document: null, build: null, issues: [], wordCount: null, actions: [] }
  const { session } = document
  const state = session.buildState()
  const counts = { error: 0, warning: 0, badbox: 0 }
  for (const { severity } of state.issues) if (severity in counts) counts[severity] += 1
  const building = state.status === 'building'
  return {
    document: {
      key: document.key,
      root: session.root,
      sourceFile: document.sourceFile,
      workspace: session.workspace.name ?? session.workspace.branch ?? ''
    },
    build: {
      status: state.status,
      completedStatus: state.completedStatus,
      buildNumber: state.buildNumber,
      durationMs: state.durationMs,
      error: state.error,
      // Section 1's Stop build ends a build as failed with stopped: true.
      stopped: state.stopped === true,
      errors: counts.error,
      warnings: counts.warning,
      badboxes: counts.badbox
    },
    issues: state.issues.slice(0, MAX_ISSUES).map(({ severity, file, line, message }) => ({
      severity, file: file ?? null, line: Number.isSafeInteger(line) ? line : null, message: String(message ?? '').slice(0, 500)
    })),
    wordCount: lastCount && lastCount.key === document.key ? wordCountSummary(lastCount.result) : null,
    actions: toolbarActions(document, building)
  }
}
