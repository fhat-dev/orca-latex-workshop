// Finds the LaTeX documents in a workspace and works out which file is the one to compile.
import { open, readdir, realpath, stat } from 'node:fs/promises'
import path from 'node:path'
import { isInside } from './files.mjs'
import { subfileRoots } from './subfiles.mjs'
import { rootFilter } from './build-paths.mjs'

const SKIP_DIRS = new Set(['node_modules', 'build', 'dist', 'out', 'target', 'vendor', '__pycache__'])
const MAX_DEPTH = 6
const MAX_ENTRIES = 20000
const MAX_DOCS = 300
// The copy of the sources a review agent edits, made by proposals.mjs.
const REVIEW_DRAFT = /^proposal-document-[0-9a-f]{8}[\\/]/

// Every repeat below is bounded or stays on its line: these run on the worker's main thread, over
// files from any project.
const DOCUMENTCLASS = /^[^%\n]*\\documentclass\b/m
const MAGIC_ROOT = /^[ \t]*%[ \t]*![ \t]*TEX[ \t]+root[ \t]*=[ \t]*([^\s][^\n]{0,4095})$/im
const MAGIC_PROGRAM = /^[ \t]*%[ \t]*![ \t]*TEX[ \t]+(?:TS-)?program[ \t]*=[ \t]*(\w+)[ \t\r]*$/im
const UNICODE_PACKAGES = /^[^%\n]*\\(?:usepackage|RequirePackage)\s{0,20}(?:\[[^\]]{0,2000}\])?\s{0,20}\{[^}]{0,2000}\b(?:fontspec|unicode-math|polyglossia|xeCJK|luaotfload)\b/m

/** Reads at most `limit` bytes from the start of a file, as text. */
async function readHead(file, limit = 256 * 1024) {
  const handle = await open(file, 'r')
  try {
    const buffer = Buffer.alloc(limit)
    const { bytesRead } = await handle.read(buffer, 0, limit, 0)
    return buffer.subarray(0, bytesRead).toString('utf8')
  } finally {
    await handle.close()
  }
}

export async function isMainDocument(file) {
  try {
    return DOCUMENTCLASS.test(await readHead(file))
  } catch {
    return false
  }
}

/**
 * The .tex files under `root`, nearest the root first: only those with a \documentclass unless
 * `all` is set. Also returns every folder that holds one, for mirroring into the output folder.
 */
export async function findDocuments(root, { all = false } = {}) {
  const { docs } = await scanTex(root, all)
  return docs
}

// Orca's custom editor exposes the document contents without its path.
export async function discoverReviewRoot(worktree, prefix, complete, { subfiles, rootFilter: filter = '', skipDrafts = false } = {}) {
  const documents = (await findDocuments(worktree, { all: true })).filter(({ rel }) => !skipDrafts || !REVIEW_DRAFT.test(rel))
  // buildRootFilter: an excluded file is never a main document, even with \documentclass.
  const mayBeRoot = rootFilter(filter)
  const candidates = await Promise.all(documents.map(async ({ path: file, rel }) => ({
    file, rel, head: await readHead(file, 64 * 1024).catch(() => null)
  })))
  const mainFiles = candidates.filter(({ head, rel }) => head !== null && DOCUMENTCLASS.test(head) && mayBeRoot(rel))
  const matches = typeof prefix === 'string' && prefix.length <= 8192 && prefix.trim()
    ? candidates.filter(({ head }) => {
      if (head === null) return false
      const text = head.replace(/\r\n?/g, '\n').replace(/^\uFEFF/, '')
      return complete ? text === prefix : text.startsWith(prefix)
    })
    : []
  const choices = new Set()
  let unresolved = matches.length === 0
  for (const { file, rel, head } of matches) {
    const magic = MAGIC_ROOT.exec(head)
    if (magic) {
      const absolute = path.resolve(path.dirname(file), magic[1].trim())
      const target = isInside(worktree, absolute) && await realpath(absolute).catch(() => null)
      if (target && isInside(worktree, target) && /\.tex$/i.test(target) &&
          (await stat(target).catch(() => null))?.isFile()) {
        choices.add(path.relative(worktree, target))
        continue
      }
    }
    if (DOCUMENTCLASS.test(head) && mayBeRoot(rel)) {
      for (const choice of await subfileRoots(worktree, file, rel, head, subfiles)) choices.add(choice)
      continue
    }
    let directory = path.dirname(file)
    while (isInside(worktree, directory)) {
      const nearby = mainFiles.filter(({ file }) => path.dirname(file) === directory)
      if (nearby.length) {
        for (const { rel } of nearby) choices.add(rel)
        break
      }
      if (directory === worktree) {
        unresolved = true
        break
      }
      directory = path.dirname(directory)
    }
  }
  if (unresolved) for (const { rel } of mainFiles) choices.add(rel)
  const roots = [...choices]
  return {
    root: !unresolved && roots.length === 1 ? roots[0] : null,
    roots,
    matched: matches.length > 0,
    sourceFile: matches.length === 1 ? matches[0].rel : null
  }
}

export async function scanTex(root, all = true) {
  const dirs = new Set()
  const docs = []
  let visited = 0
  const queue = [{ dir: root, depth: 0 }]
  while (queue.length > 0 && docs.length < MAX_DOCS && visited < MAX_ENTRIES) {
    const { dir, depth } = queue.shift()
    let entries
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      continue
    }
    entries.sort((a, b) => a.name.localeCompare(b.name))
    for (const entry of entries) {
      visited += 1
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        if (depth < MAX_DEPTH && !entry.name.startsWith('.') && !SKIP_DIRS.has(entry.name)) {
          queue.push({ dir: full, depth: depth + 1 })
        }
      } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.tex')) {
        dirs.add(dir)
        if (all || (await isMainDocument(full))) {
          docs.push({ path: full, rel: path.relative(root, full) })
        }
      }
    }
  }
  return { docs, dirs: [...dirs] }
}

/**
 * The file to compile for `file`: the target of a `% !TEX root = ...` comment, the file itself
 * when it has a \documentclass, or else the nearest main document in the same or a parent folder.
 */
export async function resolveRoot(file, stopAt) {
  let head = ''
  try {
    head = await readHead(file, 64 * 1024)
  } catch {
    return file
  }
  const magic = MAGIC_ROOT.exec(head)
  if (magic) {
    const target = path.resolve(path.dirname(file), magic[1].trim())
    try {
      if ((await stat(target)).isFile()) return target
    } catch {
      // Fall through to the other rules.
    }
  }
  if (DOCUMENTCLASS.test(head)) return file
  let dir = path.dirname(file)
  const limit = stopAt ? path.resolve(stopAt) : path.parse(dir).root
  for (;;) {
    let names = []
    try {
      names = (await readdir(dir)).filter((name) => name.toLowerCase().endsWith('.tex')).sort()
    } catch {
      // Unreadable folder: keep walking up.
    }
    const preferred = ['main.tex', 'thesis.tex', 'paper.tex', 'report.tex']
    names.sort((a, b) => (preferred.includes(b) ? 1 : 0) - (preferred.includes(a) ? 1 : 0))
    for (const name of names) {
      const candidate = path.join(dir, name)
      if (candidate !== file && (await isMainDocument(candidate))) return candidate
    }
    if (dir === limit || path.dirname(dir) === dir) break
    dir = path.dirname(dir)
  }
  return file
}

/** Picks the engine for a main document: the setting, a magic comment, then the preamble. */
export async function chooseEngine(file, setting) {
  if (setting && setting !== 'auto') return setting
  let text = ''
  try {
    text = await readHead(file)
  } catch {
    return 'pdflatex'
  }
  const magic = MAGIC_PROGRAM.exec(text)
  if (magic) {
    const name = magic[1].toLowerCase()
    if (name.startsWith('xe')) return 'xelatex'
    if (name.startsWith('lua')) return 'lualatex'
    if (name.startsWith('pdf')) return 'pdflatex'
  }
  const preamble = text.split(/\\begin\s*\{document\}/)[0]
  return UNICODE_PACKAGES.test(preamble) ? 'xelatex' : 'pdflatex'
}
