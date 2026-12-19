import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { git, isInside } from './files.mjs'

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

export async function proposalComparison(session, proposal, frozen, change) {
  const baseline = await session.revision(proposal.revision)
  const { capture } = frozen
  if (!comparisons.has(capture)) {
    comparisons.set(capture, parseComparison(session.workspace.path, frozen.patch).catch((error) => {
      comparisons.delete(capture)
      throw error
    }))
  }
  const files = await comparisons.get(capture)
  if (!change) return {
    root: session.root,
    baseline: baseline.id,
    accepted: proposal.status === 'accepted' && proposal.capture?.id === capture.id,
    canAccept: proposal.status === 'ready' && proposal.capture?.id === capture.id,
    files: files.map(({ file, added, removed, hunks }) => ({
      file, added, removed, hunks: hunks.map(({ removed, added }) => ({
        originalLine: removed[0] ?? null, proposedLine: added[0] ?? null
      }))
    }))
  }
  const file = files[change.file]
  const hunk = file?.hunks[change.hunk]
  if (!hunk) return null
  const [original, proposed] = await Promise.all([
    position(session, baseline, file.file, hunk.removed),
    position(session, capture, file.file, hunk.added)
  ])
  const limit = 64_000
  const diff = [hunk.heading, ...hunk.lines].join('\n')
  return { original, proposed, diff: diff.slice(0, limit), truncated: diff.length > limit }
}
