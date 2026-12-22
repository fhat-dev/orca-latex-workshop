// The checkouts of an Orca workspace. A plain worktree is one. A task folder holds several Git
// checkouts side by side, of which Orca lists only the main one as the workspace.
import { readFile, realpath, stat } from 'node:fs/promises'
import path from 'node:path'
import { isInside } from './files.mjs'
import { callOrca } from './orca-agent.mjs'

const RECORD = '.orca-task-folder.json'
const MAX_RECORD = 1024 * 1024

export const isLocalWorktree = (row) => row?.kind === 'worktree' && row.hostId === 'local' && Boolean(row.projectId)

/**
 * The workspace's checkouts, its own first. A companion has its own `path`, plus `anchor` (the
 * workspace's own checkout, which Orca and the project's Git know) and `checkout` (its name).
 */
export async function checkoutsOf(row) {
  const main = { ...row, path: await realpath(row.path) }
  const folder = path.dirname(main.path)
  const checkouts = [main]
  try {
    const record = path.join(folder, RECORD)
    if ((await stat(record)).size > MAX_RECORD) return checkouts
    const { members } = JSON.parse(await readFile(record, 'utf8'))
    const paths = await Promise.all(members.map((member) =>
      member?.kind === 'git' && typeof member.checkoutPath === 'string'
        ? realpath(member.checkoutPath).catch(() => null) : null))
    if (!paths.includes(main.path)) return checkouts
    for (const file of new Set(paths)) {
      // A linked folder would lead to somebody's original checkout, outside this workspace.
      if (!file || file === main.path || file === folder || !isInside(folder, file)) continue
      const checkout = path.relative(folder, file).split(path.sep).join('/')
      checkouts.push({ ...main, path: file, anchor: main.path, checkout, name: `${main.name} / ${checkout}` })
    }
  } catch {
    // Not a task folder, or a record this version cannot read.
  }
  return checkouts
}

/** Opens a file of a checkout in Orca's editor. */
export async function openInOrca(orca, workspace, target, call = callOrca) {
  if (!workspace.anchor) {
    await orca.host.call('editor.open', {
      workspaceId: workspace.id, path: path.relative(workspace.path, target).split(path.sep).join('/')
    })
    return
  }
  // The plugin API refuses a path outside the main checkout; the CLI knows the whole task folder.
  const selector = /^(?:identity|id):/.test(workspace.id) ? workspace.id : `id:${workspace.id}`
  await call(workspace, 'file', 'open', target, '--worktree', selector, '--focus')
}
