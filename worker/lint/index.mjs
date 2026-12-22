// Lint for the main preview's builds. The linters that read source files start with the
// build, on the saved files in the worktree; the ones that read build output run once the
// build has finished. Lint never fails a build: each linter's problems become notes.
import { indexOptions } from '../index/session-index.mjs'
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

// The lint run of each session's latest build; a new build stops the previous run.
const runs = new WeakMap()

/**
 * Starts the source linters for one build of `session`, when any linter is on. Once the build
 * has finished, `publish(revision)` sets `session.lint` to { buildNumber, running: true } at
 * once, adds the linters that need the build's output, and resolves after setting
 * { buildNumber, running: false, issues, notes }. A result whose build is no longer the latest
 * is dropped. With every linter off, `session.lint` is null.
 */
export function startLint(session) {
  runs.get(session)?.abort()
  runs.delete(session)
  const settings = session.settings ?? {}
  const enabled = enabledLinters(settings)
  if (!Object.values(enabled).some(Boolean)) {
    return {
      publish() {
        session.lint = null
        return Promise.resolve()
      }
    }
  }
  const controller = new AbortController()
  const stop = () => controller.abort()
  session.signal?.addEventListener('abort', stop, { once: true })
  runs.set(session, controller)
  const context = {
    workspace: session.workspace.path,
    rootFile: session.root,
    extraDir: extraBinDir(settings),
    signal: controller.signal
  }
  let index
  const projectIndex = () => (index ??= indexOptions(session).then((options) => indexProject({ ...options, signal: context.signal })))
  const sources = Promise.all([
    enabled.chktex && safely('ChkTeX', () => runChktex({ ...context, args: settings.lintChktexArgs ?? '' })),
    enabled.labels && safely('The label check', async () => duplicateLabels(await projectIndex())),
    enabled.lacheck && safely('LaCheck', () => runLacheck(context))
  ])
  async function finish(revision) {
    const parts = await sources
    if (enabled.checkcites && revision) {
      parts.push(await safely('checkcites', async () => runCheckcites({ ...context, searchPaths: settings.buildSearchPaths, revision, index: await projectIndex() })))
    } else if (enabled.checkcites) {
      parts.push({ issues: [], notes: ['Citations are checked after a successful build.'] })
    }
    return combineLint(parts)
  }
  return {
    publish(revision) {
      const buildNumber = session.buildNumber
      const current = () => !controller.signal.aborted && session.buildNumber === buildNumber
      session.lint = { buildNumber, running: true, issues: [], notes: [] }
      return finish(revision).catch((error) => ({ issues: [], notes: [`Lint could not run: ${error.message}`] }))
        .then((result) => {
          if (current()) session.lint = { buildNumber, running: false, ...result }
        })
        .finally(() => {
          session.signal?.removeEventListener('abort', stop)
          if (runs.get(session) === controller) runs.delete(session)
        })
    }
  }
}
