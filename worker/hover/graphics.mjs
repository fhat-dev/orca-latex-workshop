// Image preview for \includegraphics: PNG, JPEG, GIF, WebP and SVG files become a data URL. PDF and
// EPS figures are described (name, size, page size) because nothing in the worker rasterises them.
import { open, readFile } from 'node:fs/promises'
import path from 'node:path'
import { maskComments, skipGroup } from '../../editor/features/latex-scan.js'
import { readSource, resolveInside } from './source.mjs'

const MAX_IMAGE_BYTES = 4 * 1024 * 1024
const CACHE_CHARS = 12 * 1024 * 1024
// Data URLs of recently previewed images by path; an entry is replaced when the file changes.
const cache = new Map()
let cachedChars = 0
const EXTENSIONS = ['.pdf', '.png', '.jpg', '.jpeg', '.eps', '.svg', '.gif', '.webp', '.PDF', '.PNG', '.JPG', '.JPEG']
const TYPES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml' }

// Folders from \graphicspath{{a/}{b/}}.
export function graphicsPaths(source) {
  const text = maskComments(source)
  const folders = []
  for (const match of text.matchAll(/\\graphicspath\s*\{/g)) {
    const open = match.index + match[0].length - 1
    const end = skipGroup(text, open)
    if (end < 0) continue
    for (const folder of text.slice(open + 1, end - 1).matchAll(/\{([^{}]*)\}/g)) {
      if (folder[1].trim()) folders.push(folder[1].trim())
    }
  }
  return folders
}

// Worktree-relative candidates for a graphics name, in TeX's search order.
export function graphicCandidates(name, { rootDir, sourceDir, folders }) {
  const bases = []
  for (const dir of [rootDir, sourceDir]) {
    if (dir === undefined) continue
    bases.push(dir, ...folders.map((folder) => path.join(dir, folder)))
  }
  const extension = path.extname(name)
  const names = EXTENSIONS.includes(extension) ? [name] : [name, ...EXTENSIONS.map((ext) => name + ext)]
  const seen = new Set()
  const result = []
  for (const base of bases) {
    for (const candidate of names) {
      const file = path.normalize(path.join(base, candidate))
      if (!seen.has(file)) {
        seen.add(file)
        result.push(file)
      }
    }
  }
  return result
}

async function pdfPageSize(file) {
  const handle = await open(file, 'r')
  try {
    const buffer = Buffer.alloc(256 * 1024)
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)
    const box = /\/MediaBox\s*\[\s*([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s*\]/.exec(buffer.subarray(0, bytesRead).toString('latin1'))
    if (!box) return null
    const [x0, y0, x1, y1] = box.slice(1).map(Number)
    return { width: Math.round(Math.abs(x1 - x0)), height: Math.round(Math.abs(y1 - y0)) }
  } finally {
    await handle.close()
  }
}

export async function previewGraphic(session, { name, sourceFile, text }) {
  const root = session.workspace.path
  const rootDir = path.dirname(session.root)
  const sourceDir = typeof sourceFile === 'string' ? path.dirname(sourceFile) : undefined
  const sources = [await readSource(root, session.root)]
  if (sourceFile && sourceFile !== session.root) sources.push(text ?? await readSource(root, sourceFile))
  else if (text !== null && text !== undefined) sources[0] = text
  const folders = sources.filter((source) => typeof source === 'string').flatMap(graphicsPaths)
  for (const candidate of graphicCandidates(name, { rootDir, sourceDir, folders })) {
    const file = await resolveInside(root, candidate)
    if (!file) continue
    const relative = path.relative(root, file.path).split(path.sep).join('/')
    const extension = path.extname(file.path).toLowerCase()
    const type = TYPES[extension]
    if (type && file.size <= MAX_IMAGE_BYTES) {
      const version = `${file.size}:${file.mtimeMs}`
      const cached = cache.get(file.path)
      const url = cached?.version === version
        ? cached.url
        : `data:${type};base64,${(await readFile(file.path)).toString('base64')}`
      // Look again after the read: another hover may have replaced the entry meanwhile.
      const previous = cache.get(file.path)
      if (previous) {
        cache.delete(file.path)
        cachedChars -= previous.url.length
      }
      cache.set(file.path, { version, url })
      cachedChars += url.length
      for (const [key, entry] of cache) {
        if (cachedChars <= CACHE_CHARS || key === file.path) break
        cache.delete(key)
        cachedChars -= entry.url.length
      }
      return { name, found: true, file: relative, size: file.size, url }
    }
    const result = { name, found: true, file: relative, size: file.size }
    if (type) return { ...result, message: 'Too large to preview.' }
    if (extension === '.pdf') {
      const page = await pdfPageSize(file.path).catch(() => null)
      return { ...result, ...(page ? { page } : {}), message: 'PDF figures are not previewed.' }
    }
    return { ...result, message: `${extension.slice(1).toUpperCase() || 'This'} files are not previewed.` }
  }
  return { name, found: false }
}
