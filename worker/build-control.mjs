// Stopping builds: the process-tree kill used by every build step, and the Stop build / Clean
// requests and commands the editor and Orca's command palette use.
import { cleanWorktree, describeClean } from './clean.mjs'
import { isWorkspace, windowWorkspaces } from './windows.mjs'

/** Kills a build step and everything it started (latexmk runs the engine as its own child). */
export function killTree(child) {
  if (process.platform !== 'win32' && child.pid) {
    try {
      // The step was spawned detached, so its pid is also its process group id.
      process.kill(-child.pid, 'SIGKILL')
      return
    } catch {
      // The group is already gone, or the step was not started detached.
    }
  }
  child.kill('SIGKILL')
}

/**
 * Registers the build panel requests and commands.
 * @param {object} orca  the worker API
 * @param {object} options
 * @param {() => Map<string, Promise<{ session: import('./session.mjs').Session }>>} options.sessions
 */
export function registerBuildFeatures(orca, { sessions, windows = windowWorkspaces }) {
  async function sessionFor(key) {
    const entry = await sessions().get(key)
    if (!entry) throw new Error('The review session expired. Compile again to start a new one.')
    return entry.session
  }

  /** The open sessions of the focused workspace, or null when no workspace is focused. */
  async function focusedSessions() {
    const [{ focused }, context] = await Promise.all([windows(), orca.host.call('workspace.readContext')])
    const key = focused ?? context?.workspaceId
    if (!key) return null
    const found = []
    for (const result of await Promise.allSettled(sessions().values())) {
      if (result.status !== 'fulfilled') continue
      const { session } = result.value
      const { id, projectId, anchor, path } = session.workspace
      if (isWorkspace({ id, projectId, path: anchor ?? path }, key)) found.push(session)
    }
    return found
  }
  const NO_WORKSPACE = 'Focus a worktree in Orca first.'

  async function clean(session) {
    session.touch()
    return cleanWorktree(session.workspace.path, session.root, session.settings.buildCleanFileTypes)
  }

  orca.panels.handle('build.clean', async ({ key } = {}) => {
    const result = await clean(await sessionFor(key))
    return { ...result, message: describeClean(result) }
  })

  orca.commands.register('build.clean', async () => {
    const open = await focusedSessions()
    if (!open) return NO_WORKSPACE
    if (!open.length) return 'Open a .tex file in the LaTeX Review editor first.'
    const done = new Set()
    const removed = []
    const kept = []
    for (const session of open) {
      const id = session.workspace.path + '\0' + session.root
      if (done.has(id)) continue
      done.add(id)
      const result = await clean(session)
      removed.push(...result.removed)
      kept.push(...result.kept)
    }
    return describeClean({ removed, kept })
  })

  orca.panels.handle('build.stop', async ({ key } = {}) => (await sessionFor(key)).stopBuild())

  orca.commands.register('build.stop', async () => {
    const open = await focusedSessions()
    if (!open) return NO_WORKSPACE
    const results = open.map((session) => session.stopBuild())
    const stopped = results.filter((result) => result.stopped).length
    if (stopped) return `Stopped ${stopped === 1 ? 'the LaTeX build' : `${stopped} LaTeX builds`}.`
    return results.some((result) => result.cancelled) ? 'Cancelled a scheduled LaTeX build.' : 'No LaTeX build is running.'
  })
}
