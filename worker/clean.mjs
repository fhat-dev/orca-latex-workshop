// Section 1 (build): removing auxiliary files. Workshop's own builds write nothing into the
// worktree, so these come from other tools (a terminal latexmk, another editor). Stale ones get
// copied into every build snapshot, where TeX reads them on its first pass.
// The default list is LaTeX Workshop's `latex.clean.fileTypes` (MIT, James-Yu/LaTeX-Workshop),
// plus chapter .aux files and the biblatex control files.
import { lstat, readdir, realpath, rm } from 'node:fs/promises'
import path from 'node:path'
import { copySources, git, isInside } from './files.mjs'

export const DEFAULT_FILE_TYPES = [
  '%DOCFILE%.aux', '%DOCFILE%.bbl', '%DOCFILE%.blg', '%DOCFILE%.idx', '%DOCFILE%.ind', '%DOCFILE%.lof',
  '%DOCFILE%.lot', '%DOCFILE%.out', '%DOCFILE%.toc', '%DOCFILE%.acn', '%DOCFILE%.acr', '%DOCFILE%.alg',
  '%DOCFILE%.glg', '%DOCFILE%.glo', '%DOCFILE%.gls', '%DOCFILE%.fls', '%DOCFILE%.log', '%DOCFILE%.fdb_latexmk',
  '%DOCFILE%.snm', '%DOCFILE%.synctex.gz', '%DOCFILE%.synctex(busy)', '%DOCFILE%.synctex.gz(busy)',
  '%DOCFILE%.nav', '%DOCFILE%.vrb', '%DOCFILE%.bcf', '%DOCFILE%.run.xml', '*.aux'
].join(', ')

const MAX_FOLDERS = 500
const SKIP_DIRS = new Set(['node_modules', '.git'])

/** The setting as file-name patterns for one document; empty means the default list. */
export function cleanPatterns(setting, root) {
  const docfile = path.basename(root, path.extname(root))
  const text = typeof setting === 'string' && setting.trim() ? setting : DEFAULT_FILE_TYPES
  return text.split(',').map((item) => item.trim()).filter(Boolean)
    // Patterns name files, never folders.
    .filter((item) => !/[/\\]/.test(item))
    // The document's own name is literal, even when it contains * or ?.
    .map((item) => new RegExp(`^${item.split('%DOCFILE%').map(globSource).join(escapeRegExp(docfile))}$`))
}

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** `*` and `?` within a file name; everything else literal. */
const globSource = (glob) => [...glob].map((char) => char === '*' ? '.*' : char === '?' ? '.' : escapeRegExp(char)).join('')

/**
 * The files to remove: in the main document's folder and its subfolders that hold a .tex file
 * (where \include writes chapter .aux files). Never follows links or enters another Git
 * repository, such as a submodule.
 */
export async function findAuxFiles(folder, patterns) {
  const found = []
  const queue = [folder]
  let budget = MAX_FOLDERS
  while (queue.length && budget-- > 0) {
    const directory = queue.shift()
    const entries = await readdir(directory, { withFileTypes: true }).catch(() => [])
    if (directory !== folder && entries.some((entry) => entry.name === '.git')) continue
    const hasTex = directory === folder || entries.some((entry) => entry.isFile() && /\.tex$/i.test(entry.name))
    for (const entry of entries) {
      const file = path.join(directory, entry.name)
      if (entry.isDirectory() && !entry.name.startsWith('.') && !SKIP_DIRS.has(entry.name)) queue.push(file)
      else if (hasTex && entry.isFile() && patterns.some((pattern) => pattern.test(entry.name))) found.push(file)
    }
  }
  return found.sort()
}

// macOS may store a name decomposed where Git's index has it composed, and a file system that
// ignores case may spell it differently, so tracked names are compared without either difference.
const comparable = (name) => name.normalize('NFC').toLowerCase()

/**
 * Removes matching auxiliary files from the worktree for the main document `root` (relative).
 * Files Git tracks are kept. Returns the removed and kept paths, relative to the worktree.
 */
export async function cleanWorktree(worktree, root, setting) {
  const absolute = path.resolve(worktree, root)
  if (!isInside(worktree, absolute)) throw new Error('The main document is outside this worktree.')
  const candidates = await findAuxFiles(path.dirname(absolute), cleanPatterns(setting, absolute))
  // The document itself may be in a submodule, whose files only that repository lists.
  const listTracked = async () => {
    const top = await realpath((await git(path.dirname(absolute), 'rev-parse', '--show-toplevel')).replace(/\r?\n$/, ''))
    return { top, listing: await git(top, 'ls-files', '-z') }
  }
  const { top, listing } = await listTracked().catch((error) => {
    throw new Error('Could not list the files Git tracks, so nothing was removed.', { cause: error })
  })
  const tracked = new Set(listing.split('\0').map(comparable))
  const folder = path.dirname(absolute)
  const prefix = path.relative(top, await realpath(folder))
  const removed = []
  const kept = []
  for (const file of candidates) {
    const relative = path.relative(worktree, file)
    const info = await lstat(file).catch(() => null)
    if (!info?.isFile() || !isInside(worktree, file)) continue
    if (tracked.has(comparable(path.join(prefix, path.relative(folder, file)).split(path.sep).join('/')))) {
      kept.push(relative)
      continue
    }
    await rm(file, { force: true })
    removed.push(relative)
  }
  return { removed, kept }
}

export function describeClean({ removed, kept }) {
  const count = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`
  const parts = [removed.length ? `Removed ${count(removed.length, 'auxiliary file')}.` : 'No auxiliary files to remove.']
  if (kept.length) parts.push(`Kept ${count(kept.length, 'file')} tracked by Git.`)
  return parts.join(' ')
}

const failedRun = (run) => !run.ok || run.steps.some((step) => !step.missing && step.code !== 0)

/**
 * Clean and retry: when a build fails and auxiliary files were copied in from the worktree,
 * build once more in a fresh copy of the source without them. Workshop's own output folder is
 * always fresh, so with nothing copied in a retry could not change the result.
 */
export async function retryClean(run, { pristine, snapshot, root, output, settings, signal, compile }) {
  if (!settings.buildCleanAndRetry || !failedRun(run) || signal?.aborted) return run
  // Looked up in the untouched copy: `snapshot` may also hold files the failed build wrote.
  const removed = await findAuxFiles(path.dirname(path.join(pristine, root)), cleanPatterns(settings.buildCleanFileTypes, root))
  if (!removed.length) return run
  await Promise.all([snapshot, output].map((folder) => rm(folder, { recursive: true, force: true })))
  await copySources(pristine, snapshot)
  await Promise.all(removed.map((file) => rm(path.join(snapshot, path.relative(pristine, file)), { force: true })))
  const retried = await compile()
  const note = `The first build failed, so Workshop built again without ${removed.length} auxiliary file${removed.length === 1 ? '' : 's'} copied from the worktree. Clean them with LaTeX: Clean auxiliary files.`
  return { ...retried, issues: [{ severity: 'info', file: null, line: null, message: note }, ...retried.issues] }
}
