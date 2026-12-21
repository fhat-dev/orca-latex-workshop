// Hover previews for the LaTeX Review editor (Section 6). Panel requests:
//   hover.ref      { key, label, sourceFile?, text? }  → label number, location and source lines
//   hover.cite     { key, keys }                       → bibliography entries
//   hover.graphics { key, path, sourceFile?, text? }   → image preview
// Each returns null when its setting is off, so the editor shows no tooltip.
import path from 'node:path'
import { indexProject } from '../project-index.mjs'
import { findMath, maskComments, prepareMath } from '../../editor/features/latex-scan.js'
import { previewGraphic } from './graphics.mjs'
import { readSource } from './source.mjs'

const INDEX_TTL_MS = 2000
const CONTEXT_LINES = 2
const MAX_CONTEXT_LINES = 12
const indexes = new WeakMap()

function auxFileOf(session) {
  const pdf = session.latest?.pdf
  return typeof pdf === 'string' ? pdf.replace(/\.pdf$/i, '.aux') : undefined
}

// One index per session, reused for INDEX_TTL_MS so a burst of hovers reads the project once.
export function projectIndex(session) {
  const cached = indexes.get(session)
  const auxFile = auxFileOf(session)
  if (cached && cached.expires > Date.now() && cached.auxFile === auxFile) return cached.index
  const index = indexProject({ root: session.workspace.path, rootFile: session.root, signal: session.signal, auxFile })
  indexes.set(session, { index, auxFile, expires: Date.now() + INDEX_TTL_MS })
  index.catch(() => {
    if (indexes.get(session)?.index === index) indexes.delete(session)
  })
  return index
}

const enabled = (session, key) => session.settings?.[key] !== false
const sameFile = (a, b) => typeof a === 'string' && typeof b === 'string' &&
  path.normalize(a) === path.normalize(b)

function text(value, limit) {
  return typeof value === 'string' && value.length <= limit ? value : null
}

// Lines around a label: the whole math environment it sits in, or CONTEXT_LINES either side.
export function labelContext(source, line, name, number) {
  const lines = source.split('\n')
  const offset = lines.slice(0, line - 1).reduce((sum, row) => sum + row.length + 1, 0)
  const column = maskComments(lines[line - 1] ?? '').search(/\\label\s*\{/)
  const math = findMath(source, offset + Math.max(0, column))
  let first = Math.max(1, line - CONTEXT_LINES)
  let last = Math.min(lines.length, line + CONTEXT_LINES)
  if (math) {
    first = source.slice(0, math.from).split('\n').length
    last = Math.min(source.slice(0, math.to).split('\n').length, first + MAX_CONTEXT_LINES - 1)
  }
  return {
    lines: lines.slice(first - 1, last).map((content, at) => ({ line: first + at, text: content })),
    math: math ? { tex: prepareMath(math.tex, { label: name, number }), display: math.display } : null
  }
}

export async function referenceHover(session, { label, sourceFile, text: buffer }) {
  if (!enabled(session, 'hoverReference')) return null
  const name = text(label, 500)?.trim()
  if (!name) return null
  const index = await projectIndex(session)
  // Labels in the open file come from its unsaved text, so new ones resolve before a save.
  const current = text(buffer, 8 * 1024 * 1024)
  let hit = null
  if (current !== null && typeof sourceFile === 'string') {
    const masked = maskComments(current)
    const match = [...masked.matchAll(/\\label\s*\{([^{}]+)\}/g)].find((item) => item[1].trim() === name)
    if (match) hit = { name, file: sourceFile, line: current.slice(0, match.index).split('\n').length }
  }
  const indexed = index.labels.find((item) => item.name === name)
  if (!hit && indexed && !(current !== null && sameFile(indexed.file, sourceFile))) hit = indexed
  if (!hit) return { label: name, found: false }
  const number = index.labels.find((item) => item.name === name && item.number !== undefined)?.number
  const source = sameFile(hit.file, sourceFile) && current !== null
    ? current
    : await readSource(session.workspace.path, hit.file)
  const context = source === null ? { lines: [], math: null } : labelContext(source, hit.line, name, number && cleanNumber(number))
  return {
    label: name, found: true, file: hit.file.split(path.sep).join('/'), line: hit.line,
    ...(number === undefined ? {} : { number: cleanNumber(number) }), ...context
  }
}

// \newlabel numbers can hold hyperref or cleveref markup, e.g. {\relax 2.1}.
function cleanNumber(value) {
  return String(value).replace(/\\[A-Za-z@]+\s*/g, '').replace(/[{}]/g, '').trim()
}

const BIB_FIELDS = ['author', 'editor', 'title', 'booktitle', 'journal', 'journaltitle', 'publisher', 'school',
  'institution', 'series', 'volume', 'number', 'pages', 'year', 'date', 'doi', 'url', 'eprint', 'note']

export async function citationHover(session, { keys }) {
  if (!enabled(session, 'hoverCitation')) return null
  if (!Array.isArray(keys)) return null
  const wanted = keys.filter((key) => typeof key === 'string' && key && key.length <= 500).slice(0, 8)
  if (!wanted.length) return null
  const index = await projectIndex(session)
  return {
    bibFiles: index.files.filter(({ kind }) => kind === 'bib').length,
    entries: wanted.map((key) => {
      const entry = index.bib.find((item) => item.key === key)
      if (!entry) return { key, found: false }
      const fields = BIB_FIELDS.filter((name) => entry.fields[name]).map((name) => [name, entry.fields[name].slice(0, 2000)])
      return { key, found: true, type: entry.type, fields, file: entry.file.split(path.sep).join('/'), line: entry.line }
    })
  }
}

export async function graphicsHover(session, { path: name, sourceFile, text: buffer }) {
  if (!enabled(session, 'hoverGraphics')) return null
  const file = text(name, 1000)?.trim()
  if (!file) return null
  return previewGraphic(session, { name: file, sourceFile, text: text(buffer, 8 * 1024 * 1024) })
}

export function registerHover(orca, sessionFor) {
  const handle = (name, run) => orca.panels.handle(name, async (input) => {
    const session = await sessionFor(input?.key)
    if (!session) return null
    session.touch()
    return run(session, input)
  })
  handle('hover.ref', referenceHover)
  handle('hover.cite', citationHover)
  handle('hover.graphics', graphicsHover)
}
