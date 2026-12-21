// Minimal version; Section 5 replaces this file.
// Implements only what lint needs from the shared interface: files, labels and bib entries.
// Lint keeps its own copies of the text helpers (worker/lint/source-text.mjs).
// indexProject({ root, rootFile, signal }) → Promise<ProjectIndex>
import { readFile, realpath, stat } from 'node:fs/promises'
import path from 'node:path'
import { lineLocator, stripTex } from './lint/source-text.mjs'

const MAX_FILES = 2000
const MAX_BYTES = 8 * 1024 * 1024

function inside(root, file) {
  const relative = path.relative(root, file)
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))
}

const INPUTS = /\\(input|include|subfile|import|subimport|includefrom|subincludefrom|inputfrom|subinputfrom)\*?\s*\{([^}]*)\}(?:\s*\{([^}]*)\})?/g
const BIBS = /\\(?:bibliography|addbibresource|addglobalbib|addsectionbib)\s*(?:\[[^\]]*\])?\s*\{([^}]*)\}/g
const LABELS = /\\label\s*\{([^}#\\]+)\}/g

async function resolveFile(candidates) {
  for (const candidate of candidates) {
    const info = await stat(candidate).catch(() => null)
    if (info?.isFile()) return candidate
  }
  return null
}

/** Reads `.bib` entries with their line; enough to locate a key. */
export function scanBibEntries(text) {
  const entries = []
  const lineAt = lineLocator(text)
  const pattern = /@\s*([A-Za-z]+)\s*[{(]\s*([^\s,{}()=]+)\s*,/g
  for (const match of text.matchAll(pattern)) {
    const type = match[1].toLowerCase()
    if (type === 'comment' || type === 'string' || type === 'preamble') continue
    entries.push({ key: match[2], type, fields: {}, line: lineAt(match.index) })
  }
  return entries
}

export async function indexProject({ root, rootFile, signal }) {
  const workspace = await realpath(root)
  const result = { files: [], labels: [], bib: [], macros: [], packages: [], sections: [], floats: [], graphics: [], glossary: [] }
  const rootPath = path.resolve(workspace, rootFile)
  const rootDir = path.dirname(rootPath)
  const seen = new Set()
  const queue = [rootPath]
  const bibFiles = []
  const relative = (file) => path.relative(workspace, file).split(path.sep).join('/')
  while (queue.length && seen.size < MAX_FILES) {
    if (signal?.aborted) break
    const file = queue.shift()
    const real = await realpath(file).catch(() => null)
    if (!real || seen.has(real) || !inside(workspace, real)) continue
    seen.add(real)
    const info = await stat(real).catch(() => null)
    if (!info?.isFile() || info.size > MAX_BYTES) continue
    const text = stripTex(await readFile(real, 'utf8').catch(() => ''))
    const name = relative(file)
    result.files.push({ path: name, kind: 'tex' })
    const sourceLines = text.split('\n')
    const lineAt = lineLocator(text)
    for (const match of text.matchAll(LABELS)) {
      const line = lineAt(match.index)
      result.labels.push({ name: match[1].trim(), file: name, line, context: sourceLines[line - 1].trim().slice(0, 120) })
    }
    for (const match of text.matchAll(INPUTS)) {
      const [, command, first, rawSecond] = match
      // Only the import family takes a second argument: after \input{x}, a {…} is text.
      const second = /import|from$/.test(command) ? rawSecond : undefined
      const target = second === undefined ? first : second
      if (!target?.trim()) continue
      // \import and \subimport take a folder and a file; \subimport's folder is relative to this file.
      const folder = second === undefined ? '' : first.trim()
      const base = /^sub/.test(command) ? path.dirname(file) : rootDir
      const resolved = path.resolve(base, folder, target.trim())
      const found = await resolveFile(/\.[A-Za-z]+$/.test(target) ? [resolved, resolved + '.tex'] : [resolved + '.tex', resolved])
      if (found) queue.push(found)
    }
    for (const match of text.matchAll(BIBS)) {
      for (const entry of match[1].split(',')) {
        const target = entry.trim()
        if (!target) continue
        const resolved = path.resolve(rootDir, target)
        const found = await resolveFile(/\.bib$/i.test(target) ? [resolved] : [resolved + '.bib', resolved])
        if (found) bibFiles.push(found)
      }
    }
  }
  for (const file of bibFiles) {
    const real = await realpath(file).catch(() => null)
    if (!real || seen.has(real) || !inside(workspace, real)) continue
    seen.add(real)
    const info = await stat(real).catch(() => null)
    if (!info?.isFile() || info.size > MAX_BYTES) continue
    const name = relative(file)
    result.files.push({ path: name, kind: 'bib' })
    for (const entry of scanBibEntries(await readFile(real, 'utf8').catch(() => ''))) result.bib.push({ ...entry, file: name })
  }
  return result
}
