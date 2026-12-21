import { readFile, realpath, stat } from 'node:fs/promises'
import path from 'node:path'
import { isInside } from '../files.mjs'

// A regular file inside the worktree (symlinks resolved), or null.
export async function resolveInside(root, relative) {
  if (typeof relative !== 'string' || !relative || path.isAbsolute(relative)) return null
  const absolute = path.resolve(root, relative)
  if (!isInside(root, absolute)) return null
  const target = await realpath(absolute).catch(() => null)
  if (!target || !isInside(root, target)) return null
  const info = await stat(target).catch(() => null)
  return info?.isFile() ? { path: target, size: info.size, mtimeMs: info.mtimeMs } : null
}

export async function readSource(root, relative, limit = 8 * 1024 * 1024) {
  const file = await resolveInside(root, relative)
  if (!file || file.size > limit) return null
  return readFile(file.path, 'utf8').catch(() => null)
}
