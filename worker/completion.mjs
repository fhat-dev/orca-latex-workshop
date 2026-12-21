// Serves the project index to the LaTeX Review editor's completion (`complete.index`).
import { readdir, stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { indexProject } from './project-index.mjs'
import { detectTools } from './tools.mjs'

const FRESH_MS = 2000
// While the indexed files are unchanged the index is reused; a full rescan (which also notices
// new files and inputs that appeared) happens at most this often.
const REBUILD_MS = 30_000
const TOOLS_MS = 5 * 60_000
const FORGET_MS = 60_000
const SKIP_DIRS = new Set(['node_modules', 'build', 'dist', 'out', 'target', 'vendor', '__pycache__'])
const PATH_EXTENSIONS = new Set(['.tex', '.bib', '.pdf', '.png', '.jpg', '.jpeg', '.eps', '.svg'])
const MAX_PATHS = 3000
const MAX_ENTRIES = 20000
const MAX_DEPTH = 6
const BIB_FIELDS = ['author', 'editor', 'title', 'year', 'date', 'journal', 'journaltitle', 'booktitle', 'publisher']

/** Files completion can offer for \input, \includegraphics and friends, relative to `root`. */
export async function listProjectPaths(root) {
  return (await scanProject(root)).paths
}

/** The closest folder at or above `target`'s folder that exists inside `workspace`, or null. */
async function nearestFolder(workspace, target) {
  let folder = path.dirname(target)
  while (folder.startsWith(workspace) && path.relative(workspace, folder) !== '..') {
    if ((await stat(folder).catch(() => null))?.isDirectory()) return folder
    if (folder === workspace) return null
    folder = path.dirname(folder)
  }
  return null
}

/** The offered files, and every folder looked at (absolute) so changes to them can be noticed. */
async function scanProject(root) {
  const found = []
  const dirs = []
  const queue = [{ dir: root, depth: 0 }]
  let visited = 0
  while (queue.length && found.length < MAX_PATHS && visited < MAX_ENTRIES) {
    const { dir, depth } = queue.shift()
    dirs.push(dir)
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
    entries.sort((a, b) => a.name.localeCompare(b.name))
    for (const entry of entries) {
      visited += 1
      if (entry.name.startsWith('.')) continue
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        if (depth < MAX_DEPTH && !SKIP_DIRS.has(entry.name)) queue.push({ dir: full, depth: depth + 1 })
      } else if (entry.isFile() && PATH_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) {
        found.push(path.relative(root, full).split(path.sep).join('/'))
        if (found.length >= MAX_PATHS) break
      }
    }
  }
  return { paths: found, dirs }
}

function words(value) {
  return String(value ?? '').toLowerCase().split(/[\s,;]+/).filter((word) => /^[a-z]+$/.test(word))
}

/** The part of the index the editor needs, kept small. */
export function completionPayload(index, paths, settings, rootFile) {
  const citationFields = words(settings.completeCitationFields ?? 'author year title')
  const fields = new Set([...BIB_FIELDS, ...citationFields])
  return {
    enabled: true,
    settings: {
      citationFields: citationFields.length ? citationFields : ['author', 'year', 'title'],
      atShortcuts: settings.completeAtShortcuts === true,
      atShortcutsCustom: typeof settings.completeAtShortcutsCustom === 'string' ? settings.completeAtShortcutsCustom : ''
    },
    rootDir: path.posix.dirname(rootFile.split(path.sep).join('/')),
    rootFile: rootFile.split(path.sep).join('/'),
    labels: index.labels.map(({ name, file, line, context, number, page, type }) => ({ name, file, line, context, number, page, type })),
    bib: index.bib.map(({ key, type, fields: values }) => ({
      key, type, fields: Object.fromEntries(Object.entries(values).filter(([name]) => fields.has(name)))
    })),
    macros: index.macros.map(({ name, args, mandatory, definition }) => ({ name, args, mandatory, definition })),
    environments: index.environments.map(({ name, mandatory }) => ({ name, mandatory })),
    packages: [...new Set(index.packages.map(({ name }) => name))],
    documentClass: index.documentClass?.name ?? null,
    glossary: index.glossary.map(({ name, text, description }) => ({ name, text, description })),
    graphicsPaths: index.graphicsPaths,
    paths
  }
}

/**
 * Registers `complete.index`. `session(key)` resolves a review session (or null) and
 * `settings()` returns the plugin's current settings.
 */
export function registerCompletion(orca, { session, settings }) {
  const cache = new Map()
  let toolchain

  function kpsewhich(current) {
    const folder = String(current.texBinDir ?? '').trim()
    const extraDir = folder.startsWith('~/') ? path.resolve(os.homedir(), folder.slice(2)) : folder
    // Detection is redone now and then, so a TeX installed later is found without a reload.
    if (toolchain?.extraDir !== extraDir || Date.now() - toolchain.time > TOOLS_MS) {
      toolchain = {
        extraDir,
        time: Date.now(),
        result: path.isAbsolute(extraDir) || !extraDir
          ? detectTools(extraDir).then(({ tools }) => tools.kpsewhich, () => null)
          : Promise.resolve(null)
      }
    }
    return toolchain.result
  }

  async function build(entry, current) {
    const workspace = entry.workspace.path
    const aux = entry.latest?.synctex ? entry.latest.synctex.replace(/\.synctex\.gz$/, '.aux') : undefined
    const kb = Number.isSafeInteger(current.indexBibMaxSizeKb) ? current.indexBibMaxSizeKb : 2048
    const [index, { paths, dirs }] = await Promise.all([
      indexProject({
        root: workspace, rootFile: entry.root, signal: entry.signal, auxFile: aux,
        kpsewhich: await kpsewhich(current), bibMaxBytes: kb * 1024
      }),
      scanProject(workspace)
    ])
    const indexed = index.files.filter(({ path: file }) => !path.isAbsolute(file)).map(({ path: file }) => path.join(workspace, file))
    // A folder's mtime changes when a file is created, removed or renamed in it, so watching the
    // folders catches a missing \input that now exists and new files for path completion.
    // The path scan skips build folders, hidden and deep ones, so also watch the nearest existing
    // folder of each input that could not be found.
    const rootDir = path.dirname(path.join(workspace, entry.root))
    const waiting = await Promise.all(index.missing.filter(({ reason }) => !reason).flatMap(({ path: name, file }) =>
      [rootDir, path.dirname(path.join(workspace, file))].map((base) => nearestFolder(workspace, path.resolve(base, name)))))
    const files = [...new Set([...indexed, ...indexed.map((file) => path.dirname(file)), ...dirs, ...waiting.filter(Boolean)])]
    return { payload: completionPayload(index, paths, current, entry.root), files, signature: await signature(files) }
  }

  /** Size and modification time of each indexed file and folder, to tell whether the index is current. */
  async function signature(files) {
    const parts = await Promise.all(files.map((file) => stat(file).then((info) => `${info.size}:${info.mtimeMs}`, () => '-')))
    return parts.join('|')
  }

  orca.panels.handle('complete.index', async ({ key } = {}) => {
    const current = settings() ?? {}
    if (current.completeEnabled === false) return { enabled: false }
    if (typeof key !== 'string') return null
    const entry = await session(key)
    if (!entry) return null
    entry.touch()
    const now = Date.now()
    for (const [name, value] of cache) if (now - value.time > FORGET_MS) cache.delete(name)
    const settingsKey = JSON.stringify([current.completeCitationFields, current.completeAtShortcuts,
      current.completeAtShortcutsCustom, current.indexBibMaxSizeKb, current.texBinDir, entry.latest?.id])
    const cached = cache.get(key)
    if (cached && cached.settingsKey === settingsKey) {
      if (now - cached.time < FRESH_MS) return (await cached.promise).payload
      if (now - cached.builtAt < REBUILD_MS) {
        const result = await cached.promise.catch(() => null)
        if (result && cache.get(key) === cached && await signature(result.files) === result.signature) {
          cached.time = Date.now()
          return result.payload
        }
      }
    }
    const promise = build(entry, current)
    cache.set(key, { time: now, builtAt: now, settingsKey, promise })
    promise.catch(() => {
      if (cache.get(key)?.promise === promise) cache.delete(key)
    })
    return (await promise).payload
  })
}
