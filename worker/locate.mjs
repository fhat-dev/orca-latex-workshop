// Works out which worktree an editor's file belongs to. Orca gives an editor neither its path nor
// its window, and `workspace.readContext` names one workspace for the whole app: with a second
// window open, it can be the workspace of the other one.
import { realpath } from 'node:fs/promises'
import { discoverReviewRoot } from './discover.mjs'

const RECHECK_MS = 15000
const AT_ONCE = 3

const isLocalWorktree = (row) => row.kind === 'worktree' && row.hostId === 'local' && Boolean(row.projectId)

export function createLocator({ recheckMs = RECHECK_MS } = {}) {
  // The editor asks again every 2 s while it has no document, so a search of every worktree that
  // found nothing is not repeated at once.
  const missed = new Map()

  async function search(rows, prefix, complete, options) {
    const found = []
    const queue = [...rows]
    await Promise.all(Array.from({ length: AT_ONCE }, async () => {
      for (let row = queue.shift(); row; row = queue.shift()) {
        try {
          const located = { ...row, path: await realpath(row.path) }
          const discovery = await discoverReviewRoot(located.path, prefix, complete, options)
          if (discovery.matched) found.push({ row: located, discovery })
        } catch {
          // A worktree whose folder is gone or unreadable cannot hold the file.
        }
      }
    }))
    return found
  }

  /** The worktree that holds the text, the focused one first, and the documents found in it. */
  return async function locate(workspaces, focusedId, { prefix, complete, options }) {
    const focused = workspaces.find((row) => row.id === focusedId && isLocalWorktree(row))
    let fallback = null
    if (focused) {
      const row = { ...focused, path: await realpath(focused.path) }
      fallback = { row, discovery: await discoverReviewRoot(row.path, prefix, complete, options) }
      if (fallback.discovery.matched) return fallback
    }
    if (typeof prefix === 'string' && prefix.trim()) {
      const now = Date.now()
      for (const [text, until] of missed) if (until <= now) missed.delete(text)
      if (!missed.has(prefix)) {
        const others = workspaces.filter((row) => row.id !== focusedId && isLocalWorktree(row))
        const found = await search(others, prefix, complete, options)
        if (found.length === 1) return found[0]
        if (found.length > 1) {
          // Never guess: building or editing the wrong copy is worse than asking.
          const names = found.map(({ row }) => row.name).sort().join(', ')
          throw new Error(`This file is in more than one worktree (${names}). Click its worktree in Orca's main window, then reopen the file.`)
        }
        missed.set(prefix, now + recheckMs)
      }
    }
    if (!fallback) throw new Error('Open a local Git worktree to review a LaTeX document.')
    return fallback
  }
}
