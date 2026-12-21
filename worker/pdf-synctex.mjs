// PDF ↔ source navigation with SyncTeX: inverse search from a click in the browser review,
// forward search from the LaTeX Review editor, and the PDF view settings the browser applies.
import { readFile, realpath, stat } from 'node:fs/promises'
import path from 'node:path'
import { isInside } from './files.mjs'

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/

async function readLines(file) {
  return (await readFile(file, 'utf8')).split(/\r?\n/)
}

/**
 * Maps a line of a file in a build snapshot to the same file in the worktree: the same line
 * when the files match, else the one line with the same text, else the same number (approximate).
 */
export async function mapSnapshotLine(snapshotFile, worktreeFile, line) {
  const [before, after] = await Promise.all([readLines(snapshotFile), readLines(worktreeFile)])
  if (before.length === after.length && before.every((text, index) => text === after[index])) {
    return { line, approximate: false }
  }
  const text = before[line - 1]?.trim()
  if (text) {
    const matches = []
    after.forEach((candidate, index) => { if (candidate.trim() === text) matches.push(index + 1) })
    if (matches.length === 1) return { line: matches[0], approximate: false }
    if (matches.includes(line)) return { line, approximate: false }
  }
  return { line: Math.min(line, Math.max(after.length, 1)), approximate: true }
}

/** The worktree source under a point of a PDF revision, opened in Orca through `openSource`. */
export async function inverseSync(session, input, openSource) {
  const { revision: id, page, x, y } = input ?? {}
  if (!UUID.test(id) || !Number.isSafeInteger(page) || page < 1 || !Number.isFinite(x) || !Number.isFinite(y)) {
    throw new Error('Click a page of the PDF to find its source.')
  }
  const revision = await session.revision(id)
  const point = await session.syncFor(revision).inverse(page, x, y)
  if (!point?.file) throw new Error('SyncTeX found no source for this spot. Rebuild and try again.')
  const snapshotFile = isInside(revision.snapshot, point.file) && await realpath(point.file).catch(() => null)
  if (!snapshotFile || !isInside(revision.snapshot, snapshotFile)) {
    throw new Error('This part of the PDF comes from a file outside the project.')
  }
  const file = path.relative(revision.snapshot, snapshotFile)
  if (!/\.tex$/i.test(file)) throw new Error(`This part of the PDF comes from ${file}, which is not a .tex file.`)
  const worktreeFile = path.join(session.workspace.path, file)
  if (!(await stat(worktreeFile).catch(() => null))?.isFile()) {
    throw new Error(`${file} is no longer in this worktree.`)
  }
  const { line, approximate } = await mapSnapshotLine(snapshotFile, worktreeFile, point.line)
  const source = { file, line }
  return { ...await openSource(session.workspace, source), source, approximate }
}

const choice = (value, allowed, fallback) => allowed.includes(value) ? value : fallback

/** What the browser review needs from the settings and the last forward search. */
export function pdfState(session) {
  const settings = session.settings ?? {}
  return {
    pdfSync: {
      inverseTrigger: choice(settings.synctexInverseTrigger, ['modClick', 'doubleClick', 'off'], 'modClick')
    }
  }
}
