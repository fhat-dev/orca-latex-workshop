import { createHash } from 'node:crypto'
import { realpath, stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { registerBuildFeatures } from './build-control.mjs'
import { checkoutsOf, isLocalWorktree, openInOrca } from './checkouts.mjs'
import { createLocator } from './locate.mjs'
import { registerCompletion } from './completion.mjs'
import { diagnoseBuild } from './diagnose.mjs'
import { registerFormatHooks } from './format/hooks.mjs'
import { registerLintRequests } from './lint/fix.mjs'
import { registerExtras } from './extras/index.mjs'
import { git, isInside } from './files.mjs'
import { notifyBuild } from './log/notify.mjs'
import { registerPdfSynctex } from './pdf-synctex.mjs'
import { registerHover } from './hover/index.mjs'
import { registerNavigation } from './navigation/register.mjs'
import { startServer } from './server.mjs'
import { Session } from './session.mjs'
import { windowWorkspaces } from './windows.mjs'

let close = async () => {}

export default async function activate(orca) {
  const sessions = new Map()
  const urls = new Map()
  const pendingJumps = new Map()
  const locate = createLocator()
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

  const formatHooks = registerFormatHooks(orca, () => settings)
  const extras = registerExtras(orca, { sessions, getSettings: () => settings, openSource })

  async function workspace(id, checkout) {
    const { workspaces } = await orca.host.call('workspace.list')
    const row = workspaces.find((item) => item.id === id)
    if (!isLocalWorktree(row)) throw new Error('Open a local Git worktree to review a LaTeX document.')
    const found = (await checkoutsOf(row)).find((item) => (item.checkout ?? null) === (checkout ?? null))
    if (!found) throw new Error('This checkout is no longer in its task folder. Reopen the file.')
    return found
  }

  function takeJump(checkoutPath, file) {
    const jump = pendingJumps.get(checkoutPath)
    if (!jump) return null
    if (jump.expires < Date.now()) {
      pendingJumps.delete(checkoutPath)
      return null
    }
    if (jump.file !== file) return null
    pendingJumps.delete(checkoutPath)
    return jump.line
  }

  orca.panels.handle('review.context', async (input) => {
    const { workspaceId, prefix, complete } = input ?? {}
    const [context, windows, { workspaces }] = await Promise.all([
      orca.host.call('workspace.readContext'), windowWorkspaces(), orca.host.call('workspace.list')
    ])
    const order = [[workspaceId], [windows.focused], [context?.workspaceId, ...windows.others]]
    const { row, discovery } = await locate(workspaces, order, {
      prefix, complete, options: { subfiles: settings.buildSubfiles, rootFilter: settings.buildRootFilter }
    })
    return { id: row.id, checkout: row.checkout ?? null, ...discovery, jump: takeJump(row.path, discovery.sourceFile) }
  })

  async function loadSession(key, row, root) {
    if (!sessions.has(key)) {
      const directory = path.join(os.homedir(), '.local', 'share', 'orca-latex-workshop', key)
      const session = new Session({ workspace: row, root, directory, settings })
      session.onIdle = () => sessions.delete(key)
      session.onBuilt = () => void notifyBuild(orca, session)
      const pending = session.open({ build: false }).then(() => ({ session })).catch((error) => {
        sessions.delete(key)
        session.close()
        throw error
      })
      sessions.set(key, pending)
    }
    const { session } = await sessions.get(key)
    session.touch()
    return session
  }

  registerCompletion(orca, { session: async (key) => (await sessions.get(key))?.session, settings: () => settings })

  orca.panels.handle('review.prepare', async ({ workspaceId, checkout, root }) => {
    const row = await workspace(workspaceId, checkout)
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
    server ??= startServer(orca.host, { openSource }).catch((error) => {
      server = null
      throw error
    })
    const http = await server
    if (!urls.has(key)) {
      // Keep only a lightweight route after eviction, so existing browser
      // bookmarks and comparison tabs can resume without a new URL.
      urls.set(key, http.register(() => loadSession(key, row, root)))
    }
    await loadSession(key, row, root)
    const url = urls.get(key)
    return { key, url }
  })

  orca.panels.handle('review.buildState', async ({ key, compile, sourceFile, presence }) => {
    const entry = await sessions.get(key)
    if (!entry) return null
    entry.session.touch()
    extras.noteActivity(key, entry.session, sourceFile, presence)
    if (compile) entry.session.schedule(0)
    return {
      ...entry.session.buildState(),
      jump: takeJump(entry.session.workspace.path, sourceFile)
    }
  })

  orca.panels.handle('review.diagnose', async ({ key, buildNumber, agent }) => {
    const entry = await sessions.get(key)
    if (!entry) throw new Error('The review session expired. Open the build log again.')
    const { diagnosis, ...result } = await diagnoseBuild(entry.session, { buildNumber, agent })
    if (!diagnosis) return result
    return { ...result, title: diagnosis.title, agentName: diagnosis.agentName, named: diagnosis.tab.named }
  })

  registerLintRequests(orca, sessions)

  async function openSource(workspace, { file, line }) {
    if (typeof file !== 'string' || path.isAbsolute(file) || !/\.(?:tex|bib)$/i.test(file) ||
        !Number.isSafeInteger(line) || line < 1) throw new Error('Invalid TeX source location.')
    const absolute = path.resolve(workspace.path, file)
    const target = isInside(workspace.path, absolute) && await realpath(absolute).catch(() => null)
    if (!target || !isInside(workspace.path, target) || !(await stat(target).catch(() => null))?.isFile()) {
      throw new Error('The TeX source file is unavailable in this worktree.')
    }
    const jump = { file: path.relative(workspace.path, target), line, expires: Date.now() + 30_000 }
    pendingJumps.set(workspace.path, jump)
    try {
      await openInOrca(orca, workspace, target)
      return { opened: true }
    } catch (error) {
      if (pendingJumps.get(workspace.path) === jump) pendingJumps.delete(workspace.path)
      throw error
    }
  }

  registerHover(orca, (key) => Promise.resolve(sessions.get(key)).then((entry) => entry?.session, () => null))

  orca.panels.handle('review.openSource', async ({ key, file, line }) => {
    const entry = await sessions.get(key)
    if (!entry) throw new Error('The review session expired. Try opening the diagnostic again.')
    return openSource(entry.session.workspace, { file, line })
  })

  registerBuildFeatures(orca, { sessions: () => sessions })
  registerPdfSynctex(orca, { sessions })
  registerNavigation(orca, { sessions, openSource })

  close = async () => {
    settingsSubscription.dispose()
    formatHooks.dispose()
    extras.dispose()
    for (const result of await Promise.allSettled(sessions.values())) {
      if (result.status === 'fulfilled') result.value.session.close()
    }
    if (server) (await server).close()
  }
}

export async function deactivate() {
  await close()
}
