// Section 7 (navigation) panel requests: outline.tree, outline.definition, outline.open.
import { realpath, stat } from 'node:fs/promises'
import path from 'node:path'
import { isInside } from '../files.mjs'
import { indexSession, validRelative } from '../index/session-index.mjs'
import { findDefinition } from './definition.mjs'
import { buildOutline } from './outline.mjs'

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
    if (typeof file === 'string' && path.isAbsolute(file)) {
      throw new Error(`This is defined outside the worktree, in ${file}${Number.isSafeInteger(line) ? `, line ${line}` : ''}.`)
    }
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
