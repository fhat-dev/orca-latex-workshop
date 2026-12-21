// Stopping builds: the process-tree kill used by every build step, and the Stop build / Clean
// requests and commands the editor and Orca's command palette use.
import { cleanWorktree, describeClean } from './clean.mjs'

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
export function registerBuildFeatures(orca, { sessions }) {
  async function sessionFor(key) {
    const entry = await sessions().get(key)
    if (!entry) throw new Error('The review session expired. Compile again to start a new one.')
    return entry.session
  }

  /** The open sessions of the focused workspace. */
  async function focusedSessions() {
    const context = await orca.host.call('workspace.readContext')
    const found = []
    for (const result of await Promise.allSettled(sessions().values())) {
      if (result.status !== 'fulfilled') continue
      const { session } = result.value
      if (!context?.workspaceId || session.workspace.id === context.workspaceId) found.push(session)
    }
    return found
  }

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
    const stopped = (await focusedSessions()).filter((session) => session.stopBuild().stopped)
    return stopped.length ? `Stopped ${stopped.length === 1 ? 'the LaTeX build' : `${stopped.length} LaTeX builds`}.` : 'No LaTeX build is running.'
  })
}
