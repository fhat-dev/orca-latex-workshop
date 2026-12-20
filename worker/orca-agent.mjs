import { execFile } from 'node:child_process'
import { access } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'

const exec = promisify(execFile)

/**
 * Where to look for Orca's CLI, most specific first; the last entry is a bare name for PATH.
 * Plugin workers run on Orca's own executable (ELECTRON_RUN_AS_NODE), so the CLI Orca ships in
 * resources/bin sits beside `execPath` wherever Orca is installed. On Windows this is the native
 * orca.exe, never orca.cmd: cmd.exe reparses arguments and can execute text inside a prompt.
 * On Linux the CLI is orca-ide, because a bare `orca` is usually the GNOME screen reader.
 */
export function cliCandidates({ platform = process.platform, env = process.env, execPath = process.execPath, home = os.homedir() } = {}) {
  const p = platform === 'win32' ? path.win32 : path.posix
  const candidates = env.ORCA_CLI_COMMAND ? [env.ORCA_CLI_COMMAND] : []
  if (platform === 'darwin') {
    const app = /^(.*?\.app)\//.exec(execPath)?.[1]
    if (app) candidates.push(p.join(app, 'Contents', 'Resources', 'bin', 'orca'))
    candidates.push('/Applications/Orca.app/Contents/Resources/bin/orca', p.join(home, 'Applications', 'Orca.app', 'Contents', 'Resources', 'bin', 'orca'), 'orca')
  } else if (platform === 'win32') {
    const local = env.LOCALAPPDATA || p.join(home, 'AppData', 'Local')
    candidates.push(p.join(p.dirname(execPath), 'resources', 'bin', 'orca.exe'), p.join(local, 'Programs', 'Orca', 'resources', 'bin', 'orca.exe'))
    for (const programs of [env.ProgramFiles, env['ProgramFiles(x86)']]) {
      if (programs) candidates.push(p.join(programs, 'Orca', 'resources', 'bin', 'orca.exe'))
    }
    candidates.push('orca.exe')
  } else {
    candidates.push(p.join(p.dirname(execPath), 'resources', 'bin', 'orca-ide'), '/opt/Orca/resources/bin/orca-ide', 'orca-ide')
  }
  return [...new Set(candidates)]
}

let resolvedCli
async function cliPath() {
  if (resolvedCli) return resolvedCli
  const candidates = cliCandidates()
  for (const candidate of candidates.slice(0, -1)) {
    // ORCA_CLI_COMMAND may be a bare command name; only check absolute paths on disk.
    if (!path.isAbsolute(candidate) || await access(candidate).then(() => true, () => false)) return (resolvedCli = candidate)
  }
  return (resolvedCli = candidates.at(-1))
}

export async function callOrca(workspace, ...args) {
  const executable = await cliPath()
  let stdout
  try {
    ({ stdout } = await exec(executable, [...args, '--environment', 'local', '--json'], {
      cwd: workspace.path, timeout: 45_000, maxBuffer: 4 * 1024 * 1024
    }))
  } catch (error) {
    if (!error.stdout) {
      const message = error.code === 'ENOENT' ? 'The Orca CLI could not be found.' : 'The Orca CLI did not complete the request.'
      throw Object.assign(new Error(message), { code: error.code })
    }
    stdout = error.stdout
  }
  const reply = JSON.parse(stdout)
  if (!reply.ok) {
    const error = new Error(reply.error?.message ?? 'Orca could not complete the request.')
    error.code = reply.error?.code
    error.data = reply.error?.data
    throw error
  }
  return reply.result
}

const call = callOrca

function sessionId(id) {
  return `orca_session_id:${String(id).replace(/^orca_session_id:/, '')}`
}

export function chatTabIndex(tree, title) {
  const matches = String(tree ?? '').split('\n').flatMap((line) => {
    const tab = /^\s*(\d+)\s+sortable\s+(.+)$/.exec(line)
    return tab && tab[2].endsWith(` Close tab ${title}`) ? [tab[1]] : []
  })
  return matches.length === 1 ? matches[0] : null
}

export function distinctChatTitle(title, workspaceName, id, occupiedTitles) {
  const workspaceTitle = workspaceName ? `${title} · ${workspaceName}` : title
  if (!occupiedTitles.has(workspaceTitle)) return workspaceTitle
  const sessionTitle = `${workspaceTitle} · ${id.slice(0, 8)}`
  return occupiedTitles.has(sessionTitle) ? `${workspaceTitle} · ${id}` : sessionTitle
}

async function openChat(workspace, tab) {
  const id = sessionId(tab.id)
  const { places } = await call(workspace, 'agent', 'show', id)
  if (places.length !== 1 || places[0].kind !== 'chat' || !places[0].title) return { focused: false }
  let { title } = places[0]
  const { agents } = await call(workspace, 'agent', 'list')
  const chats = agents.filter((agent) => agent.kind === 'chat')
  if (!chats.some((agent) => sessionId(agent.orcaSessionId) === id)) return { focused: false }
  const occupiedTitles = new Set(chats.filter((agent) => sessionId(agent.orcaSessionId) !== id).map((agent) => agent.title))
  if (occupiedTitles.has(title)) {
    title = distinctChatTitle(title, places[0].workspace, tab.id, occupiedTitles)
    if (occupiedTitles.has(title)) return { focused: false }
    await call(workspace, 'chat', 'rename', '--session', tab.id, '--name', title)
  }

  // Use a fresh accessibility index scoped to the visible Orca window and exact tab title.
  const app = ['--app', 'Orca', '--no-screenshot']
  const { snapshot } = await call(workspace, 'computer', 'get-app-state', ...app, '--query', title, '--max-elements', '30')
  const index = chatTabIndex(snapshot.treeText, title)
  const windowId = snapshot.window?.id
  if (index === null || windowId == null || snapshot.window?.isMinimized || snapshot.window?.isOffscreen) {
    return { focused: false, title }
  }
  const result = await call(workspace, 'computer', 'click', ...app, '--window-id', String(windowId),
    '--element-index', index, '--full-tree')
  return { title, focused: result.snapshot?.window?.id === windowId &&
    chatTabIndex(result.snapshot.treeText, title) !== null && /\bcontainer Conversation\b/.test(result.snapshot.treeText) }
}

export const orcaAgents = {
  async list(workspace) {
    const { agents } = await call(workspace, 'agent', 'installed', '--worktree', workspace.id)
    return agents.map(({ id, name, default: preferred }) => ({ id, name, preferred: Boolean(preferred) }))
  },

  async start(workspace, agent, title, prompt, { focus = true } = {}) {
    const args = ['agent', 'launch', '--agent', agent, '--worktree', workspace.id,
      ...(focus ? ['--focus'] : []), '--prompt', prompt]
    let result
    try {
      result = await call(workspace, ...args)
    } catch (error) {
      if (typeof error.data?.operationId !== 'string') throw error
      result = await call(workspace, ...args, '--retry-launch', error.data.operationId)
    }
    const { outcome, prompt: receipt } = result
    const tab = outcome.kind === 'structured'
      ? { kind: 'chat', id: outcome.sessionId }
      : { kind: 'terminal', handle: outcome.handle }
    try {
      if (tab.kind === 'chat') await call(workspace, 'chat', 'rename', '--session', tab.id, '--name', title)
      else await call(workspace, 'terminal', 'rename', '--terminal', tab.handle, '--title', title)
      return { ...tab, named: true, delivery: receipt?.outcome }
    } catch {
      return { ...tab, named: false, delivery: receipt?.outcome }
    }
  },

  async find(workspace, tab) {
    const { agents } = await call(workspace, 'agent', 'list')
    if (tab.kind === 'chat') {
      return agents.find((agent) => agent.kind === 'chat' && sessionId(agent.orcaSessionId) === sessionId(tab.id)) ?? null
    }
    try {
      const { terminal } = await call(workspace, 'terminal', 'show', '--terminal', tab.handle)
      return agents.find((agent) => agent.kind === 'terminal' && agent.paneKey === `${terminal.tabId}:${terminal.leafId}`) ?? { state: 'unknown' }
    } catch (error) {
      if (['terminal_handle_stale', 'terminal_not_found'].includes(error.code)) return null
      throw error
    }
  },

  async send(workspace, tab, prompt, subject = 'LaTeX diagnosis', retryRequest) {
    const retry = retryRequest ? ['--retry-request', retryRequest] : []
    if (tab.kind === 'chat') return call(workspace, 'agent', 'send', sessionId(tab.id), prompt, ...retry)
    return call(workspace, 'orchestration', 'send', '--to', tab.handle, '--type', 'dispatch', '--subject', subject, '--body', prompt, ...retry)
  },

  async wait(workspace, requestId) {
    return call(workspace, 'agent', 'wait', requestId, '--timeout', '1')
  },

  async inWorktree(workspace) {
    const { agents } = await call(workspace, 'agent', 'list')
    return agents.filter(({ worktreeId }) => worktreeId === workspace.worktreeId || worktreeId === workspace.id)
  },

  async open(workspace, tab) {
    if (tab.kind === 'chat') return openChat(workspace, tab)
    const result = await call(workspace, 'terminal', 'switch', '--terminal', tab.handle)
    return { focused: result.navigated !== false }
  }
}
