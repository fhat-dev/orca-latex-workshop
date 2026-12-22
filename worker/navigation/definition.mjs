// Go to definition: finds where a \ref label, \cite key, input file or user macro is defined.
import { realpath, stat } from 'node:fs/promises'
import path from 'node:path'
import { isInside } from '../files.mjs'

const EXTENSIONS = {
  input: ['.tex'],
  graphics: ['.pdf', '.png', '.jpg', '.jpeg', '.eps', '.svg']
}

async function resolveFile(worktree, bases, name, extensions) {
  const raw = name.trim().replace(/^"|"$/g, '')
  if (!raw || raw.includes('\0') || path.isAbsolute(raw)) return null
  const candidates = extensions.some((ext) => raw.toLowerCase().endsWith(ext)) ? [raw] : [...extensions.map((ext) => raw + ext), raw]
  for (const base of bases) {
    for (const candidate of candidates) {
      const absolute = path.resolve(base, candidate)
      if (!isInside(worktree, absolute)) continue
      const real = await realpath(absolute).catch(() => null)
      if (real && isInside(worktree, real) && (await stat(real).catch(() => null))?.isFile()) {
        return path.relative(worktree, real)
      }
    }
  }
  return null
}

/** What the index found for the same argument, for files only the extra search folders have. */
function indexedFile(index, { kind, name }) {
  if (kind === 'graphics') return index.graphics.find((item) => item.path === name.trim() && item.resolved)?.resolved
  return index.includes.find((item) => item.name === name.trim())?.target
}

/**
 * @param {object} index  ProjectIndex
 * @param {{ kind: 'ref'|'cite'|'input'|'graphics'|'macro', name: string, file?: string, dir?: string }} token
 * @param {{ root: string, rootFile: string }} project  absolute worktree and main file relative to it
 * @returns {Promise<{ file: string, line: number } | null>}
 */
export async function findDefinition(index, token, { root, rootFile }) {
  const { kind, name } = token
  if (typeof name !== 'string' || !name || name.length > 500) return null
  if (kind === 'ref') {
    const label = index.labels.find((item) => item.name === name)
    return label ? { file: label.file, line: label.line } : null
  }
  if (kind === 'cite') {
    const entry = index.bib.find((item) => item.key === name)
    return entry ? { file: entry.file, line: entry.line } : null
  }
  if (kind === 'macro') {
    const bare = name.replace(/^\\/, '')
    const macro = index.macros.find((item) => item.name.replace(/^\\/, '') === bare)
    return macro ? { file: macro.file, line: macro.line } : null
  }
  if (kind === 'input' || kind === 'graphics') {
    const bases = [path.dirname(path.resolve(root, rootFile))]
    if (typeof token.file === 'string' && !path.isAbsolute(token.file)) {
      const current = path.dirname(path.resolve(root, token.file))
      if (isInside(root, current)) bases.push(current)
    }
    // \import{dir}{file} and \subimport{dir}{file}: the editor sends the folder too.
    if (typeof token.dir === 'string' && token.dir) {
      for (const base of [...bases]) bases.unshift(path.resolve(base, token.dir))
    }
    if (kind === 'graphics') bases.splice(1, 0, ...index.graphicsPaths.map((folder) => path.resolve(bases[0], folder)))
    const file = await resolveFile(root, bases, name, EXTENSIONS[kind]) ?? indexedFile(index, token)
    return file ? { file, line: 1 } : null
  }
  return null
}
