// Which LaTeX document the person is working on: the LaTeX Review editor polls the worker every
// second, and says whether it has focus or is visible. The word count and the LaTeX panel follow
// the editor focused most recently, then the one visible most recently, then the last to poll.
const STALE_MS = 10_000

export class ActiveDocument {
  entries = new Map()

  constructor({ now = Date.now } = {}) {
    this.now = now
  }

  /** Called from `review.buildState` with the session it answered for. */
  note(key, session, sourceFile, { focused = false, visible = false } = {}) {
    if (typeof key !== 'string' || !session) return
    const file = typeof sourceFile === 'string' ? sourceFile : null
    const id = key + '\0' + (file ?? '')
    const at = this.now()
    const entry = this.entries.get(id) ?? { key, session, sourceFile: file, focusedAt: 0, visibleAt: 0 }
    entry.session = session
    entry.seenAt = at
    if (focused) entry.focusedAt = at
    if (visible || focused) entry.visibleAt = at
    this.entries.set(id, entry)
  }

  /** `{ key, session, sourceFile }` of the active document, or null. */
  current() {
    const at = this.now()
    let best = null
    const rank = (entry) => [entry.focusedAt, entry.visibleAt, entry.seenAt]
    for (const [id, entry] of this.entries) {
      if (entry.session.signal?.aborted || at - entry.seenAt > STALE_MS) {
        this.entries.delete(id)
        continue
      }
      if (!best) {
        best = entry
        continue
      }
      const [a, b] = [rank(entry), rank(best)]
      const index = a.findIndex((value, i) => value !== b[i])
      if (index !== -1 && a[index] > b[index]) best = entry
    }
    return best && { key: best.key, session: best.session, sourceFile: best.sourceFile }
  }
}
