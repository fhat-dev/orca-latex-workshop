// The project index of a review session, shared by completion, hover, the outline and go to
// definition, so they agree about the same document.
import { stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { searchPaths } from '../build-paths.mjs'
import { isInside } from '../files.mjs'
import { readSource } from '../hover/source.mjs'
import { indexProject } from '../project-index.mjs'
import { detectTools } from '../tools.mjs'

const TOOLS_MS = 5 * 60_000
// Unchanged files keep an index valid. One with missing files is also redone after this long, since
// not every place they may appear in is watched.
const MISSING_MS = 30_000
const MAX_BUFFER = 1024 * 1024

let toolchain

function findKpsewhich(setting) {
  const folder = String(setting ?? '').trim()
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

/** The `indexProject` options for a review session, from its last build and the plugin settings. */
export async function indexOptions(session, settings = session.settings ?? {}) {
  const root = session.workspace.path
  const pdf = session.latest?.pdf
  const kb = Number.isSafeInteger(settings.indexBibMaxSizeKb) ? settings.indexBibMaxSizeKb : 2048
  return {
    root, rootFile: session.root, signal: session.signal,
    auxFile: typeof pdf === 'string' ? pdf.replace(/\.pdf$/i, '.aux') : undefined,
    bibMaxBytes: kb * 1024,
    searchDirs: searchPaths(settings.buildSearchPaths, root).dirs,
    kpsewhich: await findKpsewhich(settings.texBinDir)
  }
}

export function validRelative(file) {
  return typeof file === 'string' && file.length > 0 && file.length < 1000 && !path.isAbsolute(file) &&
    !/^[A-Za-z]:/.test(file) && !file.split(/[/\\]/).includes('..') && !file.includes('\0')
}

async function stamp(file) {
  const info = await stat(file).catch(() => null)
  return info ? { key: `${info.mtimeMs}:${info.size}`, time: info.mtimeMs } : { key: null, time: 0 }
}

/** The closest folder at or above `target`'s folder that exists inside `root`. */
export async function nearestFolder(root, target) {
  let folder = path.dirname(target)
  while (isInside(root, folder) && folder !== root) {
    if ((await stat(folder).catch(() => null))?.isDirectory()) return folder
    folder = path.dirname(folder)
  }
  return root
}

/**
 * What the index was read from: every indexed file and the .aux, plus the nearest existing folder of each
 * missing one (looked up from the root file's folder, the including file's folder and the search
 * folders), whose modification time changes when the file is created.
 */
async function watchList({ root, rootFile, searchDirs, auxFile }, index) {
  const files = new Set(index.files.map(({ path: file }) => path.resolve(root, file)))
  const rootDir = path.dirname(path.resolve(root, rootFile))
  files.add(auxFile ?? path.resolve(root, rootFile).replace(/\.[^.]+$/, '.aux'))
  for (const item of index.missing) {
    if (item.reason) continue
    for (const base of [rootDir, path.dirname(path.resolve(root, item.file)), ...searchDirs]) {
      const target = path.resolve(base, item.path)
      if (isInside(root, target)) files.add(await nearestFolder(root, target))
    }
  }
  return [...files]
}

const caches = new WeakMap()

/**
 * The index of `session`'s project. `text` stands in for the saved contents of the .tex file
 * `file` (relative to the worktree); without it, or when it is too large, saved text is used. The
 * index of the saved files and that of the last unsaved buffer are kept per session, and reused
 * while the settings, the build, the buffer and every file read are unchanged. Callers share the
 * returned object and must not change it.
 */
export async function indexSession(session, { settings, file, text } = {}) {
  const options = await indexOptions(session, settings)
  let override = validRelative(file) && /\.tex$/i.test(file) && typeof text === 'string' && text.length <= MAX_BUFFER
    ? { file: path.normalize(file), text } : null
  // Without unsaved changes the index of the saved files is the same.
  const lines = (source) => source?.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
  if (override && lines(await readSource(options.root, override.file)) === lines(text)) override = null
  if (!caches.has(session)) caches.set(session, { bibCache: new Map() })
  const cache = caches.get(session)
  const slot = override ? 'buffer' : 'saved'
  const { signal, ...inputs } = options
  const key = JSON.stringify([inputs, session.latest?.id, override?.file])
  const same = (entry) => entry?.key === key && entry.text === override?.text

  const previous = cache[slot]
  if (same(previous)) {
    // Still being built: everyone waits for the same index.
    if (!previous.stamps) return previous.index
    if (Date.now() < previous.expires) {
      const values = await Promise.all(previous.files.map(stamp))
      if (values.every((value, i) => value.key === previous.stamps[i].key)) return previous.index
    }
    // Another caller may have replaced it during the check.
    if (cache[slot] !== previous && same(cache[slot])) return cache[slot].index
  }

  const started = Date.now()
  const index = indexProject({ ...options, bibCache: cache.bibCache, overrides: override ? { [override.file]: override.text } : {} })
  const entry = { key, text: override?.text, index }
  cache[slot] = entry
  const drop = () => { if (cache[slot] === entry) delete cache[slot] }
  try {
    const result = await index
    const files = await watchList(options, result)
    const stamps = await Promise.all(files.map(stamp))
    // Don't keep it when a file was written while indexing and may not match what was read. A
    // future mtime (clock skew) counts as old.
    const finished = Date.now()
    if (stamps.every(({ time }) => time < started - 1000 || time > finished + 1000)) {
      Object.assign(entry, { files, stamps, expires: result.missing.some(({ reason }) => !reason) ? finished + MISSING_MS : Infinity })
    } else drop()
    return result
  } catch (error) {
    drop()
    throw error
  }
}
