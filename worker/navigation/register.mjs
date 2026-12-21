// Section 7 (navigation) panel requests: outline.tree, outline.definition, outline.open.
import { realpath, stat } from 'node:fs/promises'
import path from 'node:path'
import { isInside } from '../files.mjs'
import { indexProject } from '../project-index.mjs'
import { findDefinition } from './definition.mjs'
import { buildOutline } from './outline.mjs'

const MAX_BUFFER = 1024 * 1024

export function validRelative(file) {
  return typeof file === 'string' && file.length > 0 && file.length < 1000 && !path.isAbsolute(file) &&
    !/^[A-Za-z]:/.test(file) && !file.split(/[/\\]/).includes('..') && !file.includes('\0')
}

const cache = new WeakMap()

async function stamp(file) {
  const info = await stat(file).catch(() => null)
  return info ? { key: `${info.mtimeMs}:${info.size}`, time: info.mtimeMs } : { key: null, time: 0 }
}

async function stamps(root, index) {
  const list = index.files.map(({ path: file }) => path.join(root, file))
  return { list, values: await Promise.all(list.map(stamp)) }
}

async function unchanged(previous) {
  const values = await Promise.all(previous.stamps.list.map(stamp))
  return values.every((value, i) => value.key === previous.stamps.values[i].key)
}

/**
 * Indexes a session's project, with `text` standing in for the saved contents of `file`. The
 * last index is reused while the build, the unsaved text and every indexed file are unchanged.
 */
export async function indexSession(session, { file, text } = {}) {
  const root = session.workspace.path
  const overrides = {}
  let override = null
  if (validRelative(file) && /\.tex$/i.test(file) && typeof text === 'string' && text.length <= MAX_BUFFER) {
    override = [path.normalize(file), text]
    overrides[override[0]] = text
  }
  const pdf = session.latest?.pdf
  const auxFile = typeof pdf === 'string' ? pdf.replace(/\.pdf$/i, '.aux') : undefined
  const previous = cache.get(session)
  if (previous && previous.build === session.latest?.id && previous.rootFile === session.root &&
      previous.override?.[0] === override?.[0] && previous.override?.[1] === override?.[1] &&
      await unchanged(previous)) {
    return previous.index
  }
  const build = session.latest?.id
  const started = Date.now()
  const index = await indexProject({ root, rootFile: session.root, signal: session.signal, auxFile, overrides })
  const current = await stamps(root, index)
  // Don't cache while an \input target is missing (creating it changes no indexed file), or
  // when a file was written while indexing and may not match what was read.
  if (!index.missing?.length && current.values.every(({ time }) => time < started - 1000)) {
    cache.set(session, { build, rootFile: session.root, override, index, stamps: current })
  } else {
    cache.delete(session)
  }
  return index
}

/**
 * @param {object} orca  the worker API
 * @param {{ sessions: Map<string, Promise<{ session: object }>>, openSource: Function }} options
 *   openSource(workspace, { file, line }) opens a .tex file in LaTeX Review at a line.
 */
export function registerNavigation(orca, { sessions, openSource }) {
  async function sessionFor(key) {
    const entry = typeof key === 'string' ? await sessions.get(key) : null
    if (!entry) throw new Error('The review session expired. Reopen the outline.')
    entry.session.touch()
    return entry.session
  }

  orca.panels.handle('outline.tree', async ({ key, file, text, floats: showFloats } = {}) => {
    const session = await sessionFor(key)
    const index = await indexSession(session, { file, text })
    // The editor sends the setting it just read; the worker's copy can lag behind a change.
    const floats = typeof showFloats === 'boolean' ? showFloats : session.settings?.outlineFloats !== false
    return { root: session.root, items: buildOutline(index, { floats }) }
  })

  orca.panels.handle('outline.definition', async ({ key, file, text, kind, name, dir } = {}) => {
    const session = await sessionFor(key)
    const index = await indexSession(session, { file, text })
    return findDefinition(index, { kind, name, file, dir }, { root: session.workspace.path, rootFile: session.root })
  })

  orca.panels.handle('outline.open', async ({ key, file, line } = {}) => {
    const session = await sessionFor(key)
    if (!validRelative(file)) throw new Error('Invalid source location.')
    if (/\.tex$/i.test(file)) return openSource(session.workspace, { file: path.normalize(file), line: Number.isSafeInteger(line) && line > 0 ? line : 1 })
    // Orca opens other files without a line.
    const workspace = session.workspace
    const absolute = path.resolve(workspace.path, file)
    const target = isInside(workspace.path, absolute) && await realpath(absolute).catch(() => null)
    if (!target || !isInside(workspace.path, target) || !(await stat(target).catch(() => null))?.isFile()) {
      throw new Error('The file is unavailable in this worktree.')
    }
    await orca.host.call('editor.open', { workspaceId: workspace.id, path: path.relative(workspace.path, target).split(path.sep).join('/') })
    return { opened: true, lineIgnored: true }
  })
}
