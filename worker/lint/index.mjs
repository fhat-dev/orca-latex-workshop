// Lint for the main preview's builds. The linters that read source files start with the
// build, on the saved files in the worktree; the ones that read build output run once the
// build has finished. Lint never fails a build: each linter's problems become notes.
import { indexProject } from '../project-index.mjs'
import { runCheckcites } from './checkcites.mjs'
import { runChktex } from './chktex.mjs'
import { duplicateLabels } from './labels.mjs'
import { runLacheck } from './lacheck.mjs'
import { extraBinDir } from './tools.mjs'

const MAX_ISSUES = 500

/** The linters a person turned on. All are off by default. */
export function enabledLinters(settings = {}) {
  return {
    chktex: settings.lintChktex === true,
    checkcites: settings.lintCheckcites === true,
    labels: settings.lintDuplicateLabels === true,
    lacheck: settings.lintLacheck === true
  }
}

async function safely(name, task) {
  try {
    return await task()
  } catch (error) {
    return { issues: [], notes: [`${name} could not run: ${error.message}`] }
  }
}

const SEVERITY_ORDER = { error: 0, warning: 1, info: 2 }

export function combineLint(parts) {
  const issues = []
  const notes = []
  for (const part of parts) {
    if (!part) continue
    issues.push(...part.issues)
    notes.push(...part.notes)
  }
  issues.sort((a, b) =>
    (SEVERITY_ORDER[a.severity] ?? 3) - (SEVERITY_ORDER[b.severity] ?? 3) ||
    String(a.file ?? '').localeCompare(String(b.file ?? '')) ||
    (a.line ?? 0) - (b.line ?? 0) || (a.column ?? 0) - (b.column ?? 0))
  if (issues.length > MAX_ISSUES) {
    notes.push(`Showing the first ${MAX_ISSUES} of ${issues.length} lint warnings.`)
    issues.length = MAX_ISSUES
  }
  return { issues, notes }
}

/**
 * Starts the source linters for one build of `session`. `finish(revision)` adds the linters
 * that need the build's output and resolves with { issues, notes }, or null when lint is off.
 */
export function startLint(session) {
  const settings = session.settings ?? {}
  const enabled = enabledLinters(settings)
  if (!Object.values(enabled).some(Boolean)) return { finish: async () => null }
  const context = {
    workspace: session.workspace.path,
    rootFile: session.root,
    extraDir: extraBinDir(settings),
    signal: session.signal
  }
  let index
  const projectIndex = () => (index ??= indexProject({ root: context.workspace, rootFile: context.rootFile, signal: context.signal }))
  const sources = Promise.all([
    enabled.chktex && safely('ChkTeX', () => runChktex({ ...context, args: settings.lintChktexArgs ?? '' })),
    enabled.labels && safely('The label check', async () => duplicateLabels(await projectIndex())),
    enabled.lacheck && safely('LaCheck', () => runLacheck(context))
  ])
  return {
    async finish(revision) {
      const parts = await sources
      if (enabled.checkcites && revision) {
        parts.push(await safely('checkcites', async () => runCheckcites({ ...context, revision, index: await projectIndex() })))
      } else if (enabled.checkcites) {
        parts.push({ issues: [], notes: ['Citations are checked after a successful build.'] })
      }
      return combineLint(parts)
    }
  }
}
