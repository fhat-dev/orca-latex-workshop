import { createHash } from 'node:crypto'
import { realpath, stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { discoverReviewRoot } from './discover.mjs'
import { diagnoseBuild } from './diagnose.mjs'
import { git, isInside } from './files.mjs'
import { startServer } from './server.mjs'
import { Session } from './session.mjs'

let close = async () => {}

export default async function activate(orca) {
  const sessions = new Map()
  const pendingJumps = new Map()
  let server
  let settings
  let settingsUpdate = Promise.resolve()

  async function refreshSettings() {
    const result = await orca.host.call('settings.get')
    settings = result.settings
    for (const entry of sessions.values()) {
      void entry.then(({ session }) => session.updateSettings(settings), () => {})
    }
  }

  const settingsSubscription = orca.settings.onDidChange(() => {
    settingsUpdate = settingsUpdate.then(refreshSettings).catch((error) => orca.log(error.message))
  })
  settingsUpdate = settingsUpdate.then(refreshSettings)
  await settingsUpdate

  async function workspace(id) {
    const { workspaces } = await orca.host.call('workspace.list')
    const row = workspaces.find((item) => item.id === id)
    if (!row || row.kind !== 'worktree' || row.hostId !== 'local' || !row.projectId) {
      throw new Error('Open a local Git worktree to review a LaTeX document.')
    }
    return { ...row, path: await realpath(row.path) }
  }

  function takeJump(workspaceId, file) {
    const jump = pendingJumps.get(workspaceId)
    if (!jump) return null
    if (jump.expires < Date.now()) {
      pendingJumps.delete(workspaceId)
      return null
    }
    if (jump.file !== file) return null
    pendingJumps.delete(workspaceId)
    return jump.line
  }

  orca.panels.handle('review.context', async (input) => {
    const { workspaceId, prefix, complete } = input ?? {}
    const context = workspaceId ? null : await orca.host.call('workspace.readContext')
    const row = await workspace(workspaceId ?? context?.workspaceId)
    const discovery = await discoverReviewRoot(row.path, prefix, complete)
    return { id: row.id, ...discovery, jump: takeJump(row.id, discovery.sourceFile) }
  })

  orca.panels.handle('review.prepare', async ({ workspaceId, root }) => {
    const row = await workspace(workspaceId)
    if (typeof root !== 'string' || !root || path.isAbsolute(root) || !/\.tex$/i.test(root)) {
      throw new Error('Enter a .tex path relative to this worktree.')
    }
    const absolute = path.resolve(row.path, root)
    const canonical = await realpath(absolute).catch(() => null)
    if (!isInside(row.path, absolute) || !canonical || !isInside(row.path, canonical) ||
        !(await stat(canonical)).isFile()) throw new Error('The .tex root must be inside this worktree.')
    root = path.relative(row.path, canonical)
    const gitRoot = (await git(row.path, 'rev-parse', '--show-toplevel')).trim()
    if (await realpath(gitRoot) !== row.path) throw new Error('The selected folder is not the worktree root.')
    const key = createHash('sha256').update(JSON.stringify([row.id, row.path, root])).digest('hex')
    if (!sessions.has(key)) {
      const directory = path.join(os.homedir(), '.local', 'share', 'orca-latex-workshop', key)
      const pending = (async () => {
        const session = new Session({ workspace: row, root, directory, settings })
        try {
          await session.open({ build: false })
          server ??= startServer(orca.host, { openSource }).catch((error) => {
            server = null
            throw error
          })
          return { session, url: (await server).register(session) }
        } catch (error) {
          session.close()
          throw error
        }
      })().catch((error) => {
        sessions.delete(key)
        throw error
      })
      sessions.set(key, pending)
    }
    const { url } = await sessions.get(key)
    return { key, url }
  })

  orca.panels.handle('review.buildState', async ({ key, compile, sourceFile }) => {
    const entry = await sessions.get(key)
    if (!entry) return null
    if (compile) entry.session.schedule(0)
    return {
      ...entry.session.buildState(),
      jump: takeJump(entry.session.workspace.id, sourceFile)
    }
  })

  orca.panels.handle('review.diagnose', async ({ key, buildNumber, agent }) => {
    const entry = await sessions.get(key)
    if (!entry) throw new Error('The review session expired. Open the build log again.')
    const { diagnosis, ...result } = await diagnoseBuild(entry.session, { buildNumber, agent })
    if (!diagnosis) return result
    return { ...result, title: diagnosis.title, agentName: diagnosis.agentName, named: diagnosis.tab.named }
  })

  async function openSource(workspace, { file, line }) {
    if (typeof file !== 'string' || path.isAbsolute(file) || !/\.tex$/i.test(file) ||
        !Number.isSafeInteger(line) || line < 1) throw new Error('Invalid TeX source location.')
    const absolute = path.resolve(workspace.path, file)
    const target = isInside(workspace.path, absolute) && await realpath(absolute).catch(() => null)
    if (!target || !isInside(workspace.path, target) || !(await stat(target).catch(() => null))?.isFile()) {
      throw new Error('The TeX source file is unavailable in this worktree.')
    }
    const jump = { file: path.relative(workspace.path, target), line, expires: Date.now() + 30_000 }
    pendingJumps.set(workspace.id, jump)
    try {
      await orca.host.call('editor.open', { workspaceId: workspace.id, path: jump.file.split(path.sep).join('/') })
      return { opened: true }
    } catch (error) {
      if (pendingJumps.get(workspace.id) === jump) pendingJumps.delete(workspace.id)
      throw error
    }
  }

  orca.panels.handle('review.openSource', async ({ key, file, line }) => {
    const entry = await sessions.get(key)
    if (!entry) throw new Error('The review session expired. Try opening the diagnostic again.')
    return openSource(entry.session.workspace, { file, line })
  })

  close = async () => {
    settingsSubscription.dispose()
    for (const result of await Promise.allSettled(sessions.values())) {
      if (result.status === 'fulfilled') result.value.session.close()
    }
    if (server) (await server).close()
  }
}

export async function deactivate() {
  await close()
}
