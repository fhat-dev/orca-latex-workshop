// Section 1 (build): documents written with the subfiles package. A subfile starts with
// \documentclass[<main file>]{subfiles}; it can be built alone or through its main document.
import { realpath, stat } from 'node:fs/promises'
import path from 'node:path'
import { isInside } from './files.mjs'

// No two neighbouring parts can take the same characters, so a long unclosed [ fails fast.
const SUBFILE = /^[^%\n\\]*\\documentclass[ \t]*\[([^\]\n]{1,500})\][ \t]*\{[ \t]*subfiles[ \t]*\}/m

/** The main file named by a subfile's \documentclass, as written, or null. */
export function subfileMain(text) {
  return SUBFILE.exec(text)?.[1].trim() || null
}

/** The subfile's main document, relative to the worktree, when it exists inside it. */
export async function resolveSubfileMain(worktree, file, text) {
  const written = subfileMain(text)
  if (!written) return null
  const name = /\.tex$/i.test(written) ? written : written + '.tex'
  const absolute = path.resolve(path.dirname(file), name)
  const target = isInside(worktree, absolute) && await realpath(absolute).catch(() => null)
  if (!target || !isInside(worktree, target) || !(await stat(target).catch(() => null))?.isFile()) return null
  return path.relative(worktree, target)
}

/**
 * The roots to offer for a subfile, per the buildSubfiles setting: the subfile itself
 * (`subfile`, the default), its main document (`main`), or both for the person to choose (`ask`).
 */
export async function subfileRoots(worktree, file, rel, text, mode = 'subfile') {
  if (mode !== 'main' && mode !== 'ask') return [rel]
  const main = await resolveSubfileMain(worktree, file, text)
  if (!main) return [rel]
  return mode === 'main' ? [main] : [rel, main]
}
