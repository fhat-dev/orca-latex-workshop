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

/** Indexes a session's project, with `text` standing in for the saved contents of `file`. */
export async function indexSession(session, { file, text } = {}) {
  const root = session.workspace.path
  const overrides = {}
  if (validRelative(file) && /\.tex$/i.test(file) && typeof text === 'string' && text.length <= MAX_BUFFER) {
    overrides[path.normalize(file)] = text
  }
  const pdf = session.latest?.pdf
  const auxFile = typeof pdf === 'string' ? pdf.replace(/\.pdf$/i, '.aux') : undefined
  return indexProject({ root, rootFile: session.root, signal: session.signal, auxFile, overrides })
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

  orca.panels.handle('outline.tree', async ({ key, file, text } = {}) => {
    const session = await sessionFor(key)
    const index = await indexSession(session, { file, text })
    const floats = session.settings?.outlineFloats !== false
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
