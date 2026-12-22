// Works out which checkout an editor's file belongs to. Orca gives an editor neither its path nor
// its window, so the saved text is looked up: in the focused window's workspace first, then in
// the other windows' ones, then in every other local worktree.
import { checkoutsOf, isLocalWorktree } from './checkouts.mjs'
import { discoverReviewRoot } from './discover.mjs'
import { isWorkspace } from './windows.mjs'

const RECHECK_MS = 15000
const AT_ONCE = 3

async function discoverIn(row, { prefix, complete, options }) {
  return Promise.all((await checkoutsOf(row)).map(async (checkout) => (
    { row: checkout, discovery: await discoverReviewRoot(checkout.path, prefix, complete, options) }
  )))
}

/** The checkouts of a workspace that hold the text; a review draft counts only on its own. */
async function matchesIn(results, ask) {
  const matched = results.filter(({ discovery }) => discovery.matched)
  if (matched.length < 2) return matched
  const sources = await Promise.all(matched.map(async (result) => (
    (await discoverReviewRoot(result.row.path, ask.prefix, ask.complete, { ...ask.options, skipDrafts: true })).matched)))
  return sources.includes(true) ? matched.filter((_, index) => sources[index]) : matched
}

function only(found) {
  if (found.length < 2) return found[0] ?? null
  // Never guess: building or editing the wrong copy is worse than asking.
  const names = found.map(({ row }) => row.name).sort().join(', ')
  throw new Error(`The same file is in several places (${names}), and Orca does not say which one this is. Click inside this window, then reopen the file.`)
}

export function createLocator({ recheckMs = RECHECK_MS } = {}) {
  // The editor asks again every 2 s while it has no document, so a search of every worktree that
  // found nothing is not repeated at once.
  const missed = new Map()

  async function search(rows, ask) {
    const found = []
    const queue = [...rows]
    await Promise.all(Array.from({ length: AT_ONCE }, async () => {
      for (let row = queue.shift(); row; row = queue.shift()) {
        try {
          found.push(...(await discoverIn(row, ask)).filter(({ discovery }) => discovery.matched))
        } catch {
          // A worktree whose folder is gone or unreadable cannot hold the file.
        }
      }
    }))
    return found
  }

  /**
   * The checkout that holds the text, and the documents found in it.
   * @param {object[]} workspaces  rows of `workspace.list`
   * @param {(string|null|undefined)[][]} order  workspace keys to try, in groups of equal rank
   */
  return async function locate(workspaces, order, ask) {
    const rows = workspaces.filter(isLocalWorktree)
    const tried = new Set()
    let fallback = null
    for (const keys of order) {
      const group = rows.filter((row) => !tried.has(row) && keys.some((key) => isWorkspace(row, key)))
      const found = []
      for (const row of group) {
        tried.add(row)
        const results = await discoverIn(row, ask).catch(() => [])
        found.push(...await matchesIn(results, ask))
        // Unsaved text matches nothing: offer the documents of the first workspace tried.
        const withRoots = results.filter(({ discovery }) => discovery.roots.length)
        fallback ??= results[0]?.discovery.roots.length || withRoots.length !== 1 ? results[0] : withRoots[0]
      }
      const match = only(found)
      if (match) return match
    }
    if (typeof ask.prefix === 'string' && ask.prefix.trim()) {
      const now = Date.now()
      for (const [text, until] of missed) if (until <= now) missed.delete(text)
      if (!missed.has(ask.prefix)) {
        const match = only(await search(rows.filter((row) => !tried.has(row)),
          { ...ask, options: { ...ask.options, skipDrafts: true } }))
        if (match) return match
        missed.set(ask.prefix, now + recheckMs)
      }
    }
    if (!fallback) throw new Error('Open a local Git worktree to review a LaTeX document.')
    return fallback
  }
}
