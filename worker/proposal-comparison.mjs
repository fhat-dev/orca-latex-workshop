import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { git, isInside } from './files.mjs'

export function canAccept(proposal, captureId) {
  return Boolean(captureId && proposal.status === 'ready' && proposal.capture?.id === captureId &&
    !proposal.delivery && !proposal.queued?.length && !proposal.error && !proposal.acceptanceUncertain)
}

const comparisons = new WeakMap()
const hunkHeader = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/

async function parseComparison(workspacePath, patchPath) {
  // Git decodes quoted and unusual filenames for us. Proposal patches disable renames.
  const [patch, stats] = await Promise.all([
    readFile(patchPath, 'utf8'),
    git(workspacePath, 'apply', '--numstat', '-z', '--', patchPath)
  ])
  const files = stats.split('\0').filter(Boolean).map((entry) => {
    const [, added, removed, file] = /^(\d+|-)\t(\d+|-)\t([\s\S]+)$/.exec(entry) ?? []
    if (!file) throw new Error('Could not read the proposal’s changed files.')
    return { file, added: added === '-' ? null : Number(added), removed: removed === '-' ? null : Number(removed), hunks: [] }
  })
  let fileIndex = -1
  let hunk
  let before
  let after
  for (const line of patch.split('\n')) {
    if (line.startsWith('diff --git ')) {
      fileIndex += 1
      hunk = null
      continue
    }
    const header = hunkHeader.exec(line)
    if (header) {
      if (!files[fileIndex]) throw new Error('The patch and its file list do not match.')
      before = Number(header[1])
      after = Number(header[3])
      hunk = { heading: line, removed: [], added: [], lines: [] }
      files[fileIndex].hunks.push(hunk)
      continue
    }
    if (!hunk) continue
    // Where the first change sits on each side, for a pure addition or deletion too.
    if (!hunk.near && (line.startsWith('-') || line.startsWith('+'))) hunk.near = { original: before, proposed: after }
    if (line.startsWith('-')) hunk.removed.push(before++)
    else if (line.startsWith('+')) hunk.added.push(after++)
    else if (line.startsWith(' ')) {
      before += 1
      after += 1
    } else if (!line.startsWith('\\')) continue
    hunk.lines.push(line)
  }
  if (fileIndex + 1 !== files.length) throw new Error('The patch and its file list do not match.')
  return files
}

function position(session, revision, file, lines) {
  const absolute = path.resolve(revision.snapshot, file)
  if (!lines.length || !isInside(revision.snapshot, absolute)) return null
  return session.syncFor(revision).forwardChanged(absolute, lines)
}

// No changed line left a SyncTeX record (a deletion, a figure, a mid-paragraph line):
// the nearest line that did, from where the change sits.
async function nearby(session, revision, file, line) {
  const absolute = path.resolve(revision.snapshot, file)
  if (!line || !isInside(revision.snapshot, absolute)) return null
  const found = await session.syncFor(revision).forward?.(absolute, line)
  return found ? { ...found, approximate: true } : null
}

function comparisonFiles(session, frozen) {
  const { capture } = frozen
  if (!comparisons.has(capture)) {
    comparisons.set(capture, parseComparison(session.workspace.path, frozen.patch).catch((error) => {
      comparisons.delete(capture)
      throw error
    }))
  }
  return comparisons.get(capture)
}

export async function commentChanges(session, frozen, results) {
  const files = await comparisonFiles(session, frozen)
  const edits = []
  for (const { id, edit } of results) {
    if (!edit) continue
    const file = files.findIndex(({ file }) => file === edit.file)
    const hunk = files[file]?.hunks.findIndex((hunk) => hunk[edit.side].includes(edit.line))
    if (hunk >= 0) edits.push({ id, file, hunk })
  }
  return edits
}

// Results are in conversation order. Keep the last link to each hunk in a thread,
// without merging independent comments that happen to refer to the same lines.
export function threadEdits({ edits = [], turns = [] }) {
  const parents = new Map(turns.map(({ id, parent }) => [id, parent]))
  const latest = new Map()
  for (const edit of edits) {
    const thread = parents.get(edit.id) ?? edit.id
    latest.set(`${thread}/${edit.file}/${edit.hunk}`, edit)
  }
  return [...latest.values()]
}

function linkedComment(session, frozen, id) {
  const turn = frozen.turns?.find((item) => item.id === id)
  const comment = session.comments.find((item) => item.id === (turn?.parent ?? id))
  return { turn, comment }
}

function originalAnchor(session, frozen, change, baseline) {
  const links = threadEdits(frozen).filter(({ file, hunk }) => file === change.file && hunk === change.hunk)
  // Only the original PDF has the same coordinates as the reviewer's annotation.
  if (links.length !== 1) return null
  const { comment } = linkedComment(session, frozen, links[0].id)
  if (!comment?.rect || comment.revision !== baseline.id) return null
  return { page: comment.page, boxes: [comment.rect], anchor: 'comment' }
}

export async function proposalComparison(session, proposal, frozen, change) {
  const baseline = await session.revision(proposal.revision)
  const { capture } = frozen
  const files = await comparisonFiles(session, frozen)
  if (!change) return {
    root: session.root,
    threads: threadEdits(frozen).flatMap(({ id, file, hunk }) => {
      const { turn, comment } = linkedComment(session, frozen, id)
      const reply = frozen.replies?.find((item) => item.id === id)
      return comment ? [{ file, hunk, page: comment.page, body: turn?.body ?? comment.body, reply: reply?.text }] : []
    }),
    baseline: baseline.id,
    accepted: proposal.status === 'accepted' && proposal.capture?.id === capture.id,
    canAccept: canAccept(proposal, capture.id),
    files: files.map(({ file, added, removed, hunks }) => ({
      file, added, removed, hunks: hunks.map(({ removed, added }) => ({
        originalLine: removed[0] ?? null, proposedLine: added[0] ?? null
      }))
    }))
  }
  const file = files[change.file]
  const hunk = file?.hunks[change.hunk]
  if (!hunk) return null
  const [matched, proposed] = await Promise.all([
    position(session, baseline, file.file, hunk.removed),
    Promise.resolve(position(session, capture, file.file, hunk.added)).then((found) =>
      found ?? nearby(session, capture, file.file, hunk.near?.proposed))
  ])
  const original = matched ?? originalAnchor(session, frozen, change, baseline) ??
    await nearby(session, baseline, file.file, hunk.near?.original)
  const limit = 64_000
  const diff = [hunk.heading, ...hunk.lines].join('\n')
  return { file: file.file, original, proposed, diff: diff.slice(0, limit), truncated: diff.length > limit }
}
