// Which workspace each Orca window shows. `workspace.readContext` names one for the whole app,
// which with several windows open can be another window's.
import os from 'node:os'
import { callOrca } from './orca-agent.mjs'

/** { focused, others }: workspace keys (`repo::path`) of the focused window and the other ones. */
export async function windowWorkspaces(call = callOrca) {
  try {
    const { windows } = await call({ path: os.homedir() }, 'window', 'list')
    const live = windows.filter((window) => window.live !== false && window.view?.activeWorkspace?.hostId === 'local' &&
      typeof window.view.activeWorkspace.workspaceKey === 'string')
    const key = (window) => window.view.activeWorkspace.workspaceKey
    const focused = windows.find((window) => window.focused)
    return {
      focused: focused && live.includes(focused) ? key(focused) : null,
      others: live.filter((window) => window !== focused).map(key)
    }
  } catch {
    // An older Orca, or no CLI: readContext alone decides.
    return { focused: null, others: [] }
  }
}

/** Whether a `workspace.list` row is the workspace a window or `readContext` names. */
export function isWorkspace(row, key) {
  return typeof key === 'string' && (row.id === key || Boolean(row.projectId) && key === `${row.projectId}::${row.path}`)
}
