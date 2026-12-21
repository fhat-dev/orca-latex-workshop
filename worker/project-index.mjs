// Minimal version; Section 5 replaces this file.
// Implements only `files` and `packages` of the ProjectIndex interface in
// proposals/latex-workshop-parity.md §3, for the LaTeX panel's package documentation list.
import { readFile, realpath, stat } from 'node:fs/promises'
import path from 'node:path'
import { isInside } from './files.mjs'

const MAX_FILES = 500
const MAX_BYTES = 2 * 1024 * 1024
const INPUT = /\\(?:input|include|subfile|InputIfFileExists)\s*\{([^{}]+)\}/g
const PACKAGE = /\\(?:usepackage|RequirePackage)\s*(?:\[([^\]]*)\])?\s*\{([^{}]+)\}/g

/** Blanks comments, keeping offsets and line numbers. `\%` is not a comment. */
export function stripComments(text) {
  return text.replace(/(^|[^\\])((?:\\\\)*)%.*$/gm, (match, before, slashes) => before + slashes + ' '.repeat(match.length - before.length - slashes.length))
}

const lineAt = (text, index) => text.slice(0, index).split('\n').length

/**
 * indexProject({ root, rootFile, signal }) → { files, packages, labels: [], ... }
 * `root` is the worktree folder, `rootFile` the main .tex file relative to it. Inputs resolve
 * from the main file's folder, as TeX does when it builds there, and must stay in the worktree.
 */
export async function indexProject({ root, rootFile, signal }) {
  const files = []
  const packages = []
  const seen = new Set()
  const baseDir = path.dirname(path.resolve(root, rootFile))
  const queue = [path.resolve(root, rootFile)]
  while (queue.length && files.length < MAX_FILES) {
    signal?.throwIfAborted()
    const absolute = queue.shift()
    const real = await realpath(absolute).catch(() => null)
    if (!real || seen.has(real) || !isInside(root, absolute) || !isInside(root, real)) continue
    seen.add(real)
    const info = await stat(real).catch(() => null)
    if (!info?.isFile() || info.size > MAX_BYTES) continue
    const relative = path.relative(root, real).split(path.sep).join('/')
    files.push({ path: relative, kind: 'tex' })
    const text = stripComments(await readFile(real, 'utf8'))
    for (const match of text.matchAll(PACKAGE)) {
      const options = match[1]?.trim() ?? ''
      for (const name of match[2].split(',').map((item) => item.trim()).filter(Boolean)) {
        packages.push({ name, options, file: relative, line: lineAt(text, match.index) })
      }
    }
    for (const match of text.matchAll(INPUT)) {
      const name = match[1].trim()
      if (!name) continue
      queue.push(path.resolve(baseDir, path.extname(name) ? name : name + '.tex'))
    }
  }
  return { files, labels: [], bib: [], macros: [], packages, sections: [], floats: [], graphics: [], glossary: [] }
}
