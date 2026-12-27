// Serves the project index to the LaTeX Review editor's completion (`complete.index`).
import { createHash } from 'node:crypto'
import { readdir, stat } from 'node:fs/promises'
import path from 'node:path'
import { indexSession } from './index/session-index.mjs'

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
 *
 * Request: `{ key, version? }`. The reply is the full index plus its `version`, or
 * `{ unchanged: true, version }` when the request names the current version.
 */
export function registerCompletion(orca, { session, settings }) {
  const cache = new WeakMap()

  // A folder's modification time changes when a file is created, removed or renamed in it.
  const stampFolders = (dirs) => Promise.all(dirs.map((dir) => stat(dir).then(({ mtimeMs }) => mtimeMs, () => null)))
    .then((times) => times.join('|'))

  /** The project's files, listed again only when one of its folders changed. */
  async function projectPaths(workspace, previous) {
    if (previous && await stampFolders(previous.dirs) === previous.stamps) return previous
    const scan = await scanProject(workspace)
    return { ...scan, stamps: await stampFolders(scan.dirs) }
  }

  orca.panels.handle('complete.index', async ({ key, version } = {}) => {
    const current = settings() ?? {}
    if (current.completeEnabled === false) return { enabled: false }
    if (typeof key !== 'string') return null
    const entry = await session(key)
    if (!entry) return null
    entry.touch()
    const cached = cache.get(entry)
    const [index, files] = await Promise.all([
      indexSession(entry, { settings: current }),
      projectPaths(entry.workspace.path, cached?.files)
    ])
    const settingsKey = JSON.stringify([current.completeCitationFields, current.completeAtShortcuts, current.completeAtShortcutsCustom])
    let { payload } = cached ?? {}
    if (!cached || cached.index !== index || cached.files !== files || cached.settingsKey !== settingsKey) {
      // Orca refuses a reply holding `undefined`, such as the number of a label not built yet.
      const json = JSON.stringify(completionPayload(index, files.paths, current, entry.root))
      const next = JSON.parse(json)
      // The version names the contents, so an index rebuilt to the same result is still unchanged.
      next.version = createHash('sha256').update(json).digest('hex').slice(0, 32)
      if (next.version !== payload?.version) payload = next
      cache.set(entry, { index, files, settingsKey, payload })
    }
    return version === payload.version ? { unchanged: true, version } : payload
  })
}
