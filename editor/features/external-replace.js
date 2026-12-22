// Turns a whole-document replacement (a formatter on save, an accepted proposal) into small separate
// changes, so the cursor, selection and folds outside them stay where they are.

// Longest edit script searched for; beyond it the differing part is replaced in one piece.
const MAX_EDITS = 1500

/** Myers' diff: the unequal parts of `a` and `b` as `[aFrom, aTo, bFrom, bTo]`, or null past MAX_EDITS. */
function diff(a, b) {
  let start = 0
  let aEnd = a.length
  let bEnd = b.length
  while (start < aEnd && start < bEnd && a[start] === b[start]) start += 1
  while (aEnd > start && bEnd > start && a[aEnd - 1] === b[bEnd - 1]) {
    aEnd -= 1
    bEnd -= 1
  }
  const n = aEnd - start
  const m = bEnd - start
  if (!n && !m) return []
  if (!n || !m) return [[start, aEnd, start, bEnd]]
  const limit = Math.min(n + m, MAX_EDITS)
  const reach = new Int32Array(2 * limit + 3)
  const middle = limit + 1
  const trace = []
  const down = (row, at, d, k) => k === -d || (k !== d && row[at + k - 1] < row[at + k + 1])
  let found = false
  for (let d = 0; d <= limit && !found; d += 1) {
    trace.push(reach.slice(middle - d - 1, middle + d + 2))
    for (let k = -d; k <= d; k += 2) {
      let x = down(reach, middle, d, k) ? reach[middle + k + 1] : reach[middle + k - 1] + 1
      let y = x - k
      while (x < n && y < m && a[start + x] === b[start + y]) {
        x += 1
        y += 1
      }
      reach[middle + k] = x
      if (x >= n && y >= m) {
        found = true
        break
      }
    }
  }
  if (!found) return null
  const parts = []
  let x = n
  let y = m
  for (let d = trace.length - 1; d > 0; d -= 1) {
    const row = trace[d]
    const k = x - y
    const previous = down(row, d + 1, d, k) ? k + 1 : k - 1
    const fromX = row[d + 1 + previous]
    const fromY = fromX - previous
    // This edit deletes a[fromX] or inserts b[fromY]; an equal run may follow it.
    const toX = previous === k - 1 ? fromX + 1 : fromX
    const toY = previous === k - 1 ? fromY : fromY + 1
    const next = parts.at(-1)
    if (next && next[0] === start + toX && next[2] === start + toY) {
      next[0] = start + fromX
      next[2] = start + fromY
    } else {
      parts.push([start + fromX, start + toX, start + fromY, start + toY])
    }
    x = fromX
    y = fromY
  }
  return parts.reverse()
}

const lines = (text) => text.match(/[^\n]*\n|[^\n]+$/g) ?? []
const words = (text) => text.match(/\w+|\s+|[^\w\s]/gu) ?? []

function offsets(parts) {
  const result = [0]
  for (const part of parts) result.push(result.at(-1) + part.length)
  return result
}

/** Changes within one differing stretch, word by word. */
function refine(before, after, base) {
  if (before === after) return []
  const a = words(before)
  const b = words(after)
  const from = offsets(a)
  const to = offsets(b)
  return (diff(a, b) ?? [[0, a.length, 0, b.length]]).map(([aFrom, aTo, bFrom, bTo]) => (
    { from: base + from[aFrom], to: base + from[aTo], insert: after.slice(to[bFrom], to[bTo]) }))
}

/** Changes `[{ from, to, insert }]` that turn `current` into `next`; both use `\n` line breaks. */
export function replacementChanges(current, next) {
  const a = lines(current)
  const b = lines(next)
  const from = offsets(a)
  const to = offsets(b)
  // Lines that differ only in spacing are the same line, so re-indenting stays local.
  const key = (line) => line.replace(/\s+/g, '')
  const parts = diff(a.map(key), b.map(key)) ?? [[0, a.length, 0, b.length]]
  const changes = []
  let line = 0
  let shift = 0
  const pairUntil = (end) => {
    for (; line < end; line += 1) changes.push(...refine(a[line], b[line + shift], from[line]))
  }
  for (const [aFrom, aTo, bFrom, bTo] of parts) {
    pairUntil(aFrom)
    // As many lines as before: compare them one to one, which also keeps a very long run of edits local.
    if (aTo - aFrom === bTo - bFrom) pairUntil(aTo)
    else changes.push(...refine(current.slice(from[aFrom], from[aTo]), next.slice(to[bFrom], to[bTo]), from[aFrom]))
    line = aTo
    shift = bTo - aTo
  }
  pairUntil(a.length)
  return changes
}
