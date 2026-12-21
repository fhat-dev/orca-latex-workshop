// Minimal version; Section 5 replaces this file.
//
// Indexes the files reachable from a root .tex file: labels, bibliography entries, macro
// definitions, sections and floats, in document order. Only the fields Section 7 (navigation)
// needs are filled. Paths are relative to the worktree root and lines are 1-based.
//
// With `auxFile` (the last build's main .aux), `number` is filled on labels, sections and floats.
//
// Extra fields beyond the shared interface: `sections[].starred`, `includes` ([{ file, line,
// target }], where each file is included, for document order across files), `missing`
// ([{ path, file, line }], \input targets not found; Section 5's index has it too), and the
// `overrides` option ({ [relativePath]: text }) for an editor's unsaved buffer.
import { readFile, realpath, stat } from 'node:fs/promises'
import path from 'node:path'
import { isInside } from './files.mjs'

const MAX_FILES = 500
const MAX_AUX_FILES = 200
const LISTS = new Set(['toc', 'lof', 'lot'])
const MAX_BYTES = 4 * 1024 * 1024
const VERBATIM = new Set(['verbatim', 'verbatim*', 'Verbatim', 'Verbatim*', 'lstlisting', 'minted', 'comment', 'filecontents', 'filecontents*'])
export const SECTION_LEVELS = { part: 0, chapter: 1, section: 2, subsection: 3, subsubsection: 4, paragraph: 5, subparagraph: 6 }
const FLOAT_KIND = /^(?:sideways)?(figure|table)\*?$|^(?:sub|wrap)(figure|table)$/

// Blanks comments and verbatim bodies but keeps every line (and line length up to the comment),
// so offsets still map to source lines.
export function stripComments(text) {
  const lines = text.split(/\r\n?|\n/)
  let verbatim = null
  return lines.map((line) => {
    if (verbatim) {
      const end = line.indexOf(`\\end{${verbatim}}`)
      if (end < 0) return ''
      verbatim = null
      return ' '.repeat(end) + line.slice(end)
    }
    let cut = line.length
    for (let i = 0; i < line.length; i++) {
      if (line[i] === '\\') { i++; continue }
      if (line[i] === '%') { cut = i; break }
    }
    const kept = line.slice(0, cut)
    const begin = /\\begin\s*\{([^}]+)\}/g
    let match
    while ((match = begin.exec(kept))) {
      if (!VERBATIM.has(match[1])) continue
      const rest = kept.slice(match.index + match[0].length)
      if (rest.includes(`\\end{${match[1]}}`)) continue
      verbatim = match[1]
      return kept.slice(0, match.index + match[0].length)
    }
    return kept
  }).join('\n')
}

// The balanced group starting at text[start] ('{' or '['); returns its inner text and end index.
export function readGroup(text, start, open = '{') {
  const close = open === '{' ? '}' : ']'
  if (text[start] !== open) return null
  let depth = 0
  for (let i = start; i < text.length; i++) {
    const char = text[i]
    if (char === '\\') { i++; continue }
    if (char === '{' || (open === '[' && char === '[')) depth++
    else if (char === '}' || (open === '[' && char === ']')) {
      depth--
      if (depth === 0) {
        if (char !== close) return null
        return { value: text.slice(start + 1, i), end: i + 1 }
      }
      if (depth < 0) return null
    }
  }
  return null
}

function skipSpace(text, index) {
  while (index < text.length && /[ \t\r\n]/.test(text[index])) index++
  return index
}

function lineStarts(text) {
  const starts = [0]
  for (let i = 0; i < text.length; i++) if (text[i] === '\n') starts.push(i + 1)
  return starts
}

function lineOf(starts, offset) {
  let low = 0
  let high = starts.length - 1
  while (low < high) {
    const middle = (low + high + 1) >> 1
    if (starts[middle] <= offset) low = middle
    else high = middle - 1
  }
  return low + 1
}

export function cleanTitle(title) {
  return title
    .replace(/\\(?:label|index|footnote|hspace\*?|vspace\*?)\s*\{(?:[^{}]|\{[^{}]*\})*\}/g, '')
    .replace(/\\protect\b\s*/g, '')
    .replace(/\\(?:textbf|textit|emph|texttt|textsc|textrm|textsf|mbox|text|mathrm|ensuremath)\s*\{((?:[^{}]|\{[^{}]*\})*)\}/g, '$1')
    .replace(/\\(?:ignorespaces|centering|small|footnotesize|bfseries|itshape)\b\s*/g, '')
    .replace(/~|\\[ ,;:!]/g, ' ')
    .replace(/[{}]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

async function resolveInput(worktree, base, name, extensions) {
  const raw = name.trim().replace(/^"|"$/g, '')
  if (!raw || raw.includes('\0')) return null
  const candidates = path.extname(raw) && extensions.some((ext) => raw.toLowerCase().endsWith(ext))
    ? [raw]
    : [...extensions.map((ext) => raw + ext), raw]
  for (const candidate of candidates) {
    const absolute = path.resolve(base, candidate)
    if (!isInside(worktree, absolute)) continue
    const real = await realpath(absolute).catch(() => null)
    if (!real || !isInside(worktree, real)) continue
    if ((await stat(real).catch(() => null))?.isFile()) return path.relative(worktree, real)
  }
  return null
}

function parseBib(text, file, entries) {
  const starts = lineStarts(text)
  const entry = /@([A-Za-z]+)\s*([{(])\s*([^,\s{}()]+)\s*,/g
  let match
  while ((match = entry.exec(text))) {
    const type = match[1].toLowerCase()
    if (type === 'string' || type === 'comment' || type === 'preamble') continue
    const fields = {}
    const body = match[2] === '{' ? readGroup(text, match.index + match[0].indexOf('{')) : null
    const content = body?.value ?? text.slice(match.index, match.index + 2000)
    const field = /(\w+)\s*=\s*(?:\{((?:[^{}]|\{[^{}]*\})*)\}|"([^"]*)"|(\w+))/g
    let item
    while ((item = field.exec(content))) fields[item[1].toLowerCase()] = (item[2] ?? item[3] ?? item[4] ?? '').trim()
    entries.push({ key: match[3], type, fields, file, line: lineOf(starts, match.index) })
  }
}

/**
 * @param {{ root: string, rootFile: string, signal?: AbortSignal, auxFile?: string, overrides?: Record<string,string> }} options
 *   root: absolute worktree path; rootFile: main .tex path relative to root; auxFile: absolute.
 */
export async function indexProject({ root, rootFile, signal, auxFile, overrides = {} }) {
  const index = { files: [], labels: [], bib: [], macros: [], packages: [], sections: [], floats: [], graphics: [], glossary: [], includes: [], missing: [] }
  const seen = new Set()
  const bibSeen = new Set()
  const rootDir = path.dirname(path.resolve(root, rootFile))

  async function read(relative) {
    if (Object.hasOwn(overrides, relative)) return overrides[relative]
    const absolute = path.join(root, relative)
    const info = await stat(absolute)
    if (info.size > MAX_BYTES) return ''
    return readFile(absolute, 'utf8')
  }

  async function addBib(name) {
    const file = await resolveInput(root, rootDir, name, ['.bib'])
    if (!file || bibSeen.has(file)) return
    bibSeen.add(file)
    index.files.push({ path: file, kind: 'bib' })
    const text = await read(file).catch(() => '')
    parseBib(text, file, index.bib)
  }

  async function visit(relative, importDir) {
    if (signal?.aborted) throw signal.reason ?? new Error('Aborted')
    if (seen.has(relative) || seen.size >= MAX_FILES) return
    seen.add(relative)
    index.files.push({ path: relative, kind: 'tex' })
    let raw
    try {
      raw = await read(relative)
    } catch {
      return
    }
    const sourceLines = raw.split(/\r\n?|\n/)
    const text = stripComments(raw)
    const starts = lineStarts(text)
    const fileDir = path.dirname(path.join(root, relative))
    const command = /\\([A-Za-z@]+)(\*?)/g
    const openFloats = []
    let match
    while ((match = command.exec(text))) {
      const name = match[1]
      const at = match.index
      let cursor = match.index + match[0].length
      const line = () => lineOf(starts, at)
      const arg = (open = '{') => {
        const start = skipSpace(text, cursor)
        const group = readGroup(text, start, open)
        if (group) cursor = group.end
        return group?.value ?? null
      }
      if (name in SECTION_LEVELS) {
        arg('[')
        const title = arg()
        if (title === null) continue
        index.sections.push({ level: SECTION_LEVELS[name], title: cleanTitle(title), file: relative, line: line(), starred: match[2] === '*' })
      } else if (name === 'label') {
        const value = arg()
        if (!value) continue
        const lineNumber = line()
        index.labels.push({ name: value.trim(), file: relative, line: lineNumber, context: (sourceLines[lineNumber - 1] ?? '').trim().slice(0, 160) })
        const float = openFloats.at(-1)
        if (float && !float.label) float.label = value.trim()
      } else if (name === 'begin') {
        const env = arg()
        const kind = env && FLOAT_KIND.exec(env)
        if (kind) {
          const float = { kind: kind[1] ?? kind[2], caption: '', file: relative, line: line(), env }
          index.floats.push(float)
          openFloats.push(float)
        }
      } else if (name === 'end') {
        const env = arg()
        if (openFloats.at(-1)?.env === env) openFloats.pop()
      } else if (name === 'caption' || name === 'captionof') {
        if (name === 'captionof') arg()
        const short = arg('[')
        const caption = arg()
        const float = openFloats.at(-1)
        if (float && !float.caption && caption !== null) float.caption = cleanTitle(short ?? caption)
      } else if (name === 'input' || name === 'include' || name === 'subfile' || name === 'InputIfFileExists') {
        let value = arg()
        if (value === null && name === 'input') {
          const bare = /^\s+([^\s\\{}%]+)/.exec(text.slice(cursor))
          if (bare) value = bare[1]
        }
        if (!value) continue
        const base = name === 'subfile' ? fileDir : (importDir ?? rootDir)
        const target = await resolveInput(root, base, value, ['.tex'])
        if (!target) {
          index.missing.push({ path: value.trim(), file: relative, line: line() })
          continue
        }
        if (!seen.has(target)) index.includes.push({ file: relative, line: line(), target })
        await visit(target, importDir)
      } else if (/^(?:sub)?(?:import|includefrom|inputfrom)$/.test(name)) {
        const dir = arg()
        const file = arg()
        if (dir === null || !file) continue
        const base = name.startsWith('sub') ? path.resolve(fileDir, dir) : path.resolve(rootDir, dir)
        const target = await resolveInput(root, base, file, ['.tex'])
        if (!target) {
          index.missing.push({ path: file.trim(), file: relative, line: line() })
          continue
        }
        if (!seen.has(target)) index.includes.push({ file: relative, line: line(), target })
        await visit(target, base)
      } else if (name === 'bibliography' || name === 'addbibresource' || name === 'addglobalbib' || name === 'addsectionbib') {
        arg('[')
        const value = arg()
        if (!value) continue
        for (const item of value.split(',')) await addBib(item)
      } else if (/^(?:re)?newcommand$|^providecommand$|^DeclareRobustCommand$|^DeclareMathOperator$|^(?:New|Renew|Provide|Declare)DocumentCommand$|^def$|^gdef$|^edef$|^xdef$|^let$/.test(name)) {
        const start = skipSpace(text, cursor)
        let macro
        if (text[start] === '{') {
          const group = readGroup(text, start)
          macro = group && /^\s*\\([A-Za-z@]+|.)\s*$/.exec(group.value)?.[1]
          if (group) cursor = group.end
        } else {
          const bare = /^\\([A-Za-z@]+|.)/.exec(text.slice(start))
          macro = bare?.[1]
          if (bare) cursor = start + bare[0].length
        }
        if (!macro) continue
        const args = /^\s*\[(\d)\]/.exec(text.slice(cursor))
        const lineNumber = line()
        index.macros.push({
          name: macro, args: args ? Number(args[1]) : 0,
          definition: (sourceLines[lineNumber - 1] ?? '').trim().slice(0, 200), file: relative, line: lineNumber
        })
      } else if (name === 'usepackage' || name === 'RequirePackage') {
        const options = arg('[')
        const value = arg()
        if (!value) continue
        for (const item of value.split(',').map((part) => part.trim()).filter(Boolean)) {
          index.packages.push({ name: item, options: options ?? '', file: relative, line: line() })
        }
      } else if (name === 'includegraphics') {
        arg('[')
        const value = arg()
        if (value) index.graphics.push({ path: value.trim(), file: relative, line: line() })
      }
    }
  }

  const rootRelative = path.relative(root, path.resolve(root, rootFile))
  await visit(rootRelative, null)
  if (auxFile) applyNumbers(index, await readAux(auxFile))
  return index
}

// Numbers from the .aux: a label's \newlabel; a section's or float's own \label, else the
// numbered table-of-contents (or list of figures or tables) entries matched in order when their
// count agrees with the source.
function applyNumbers(index, aux) {
  for (const label of index.labels) {
    if (aux.labels.has(label.name)) label.number = aux.labels.get(label.name)
  }
  const labelsByFile = new Map()
  for (const label of index.labels) {
    if (!labelsByFile.has(label.file)) labelsByFile.set(label.file, [])
    labelsByFile.get(label.file).push(label)
  }
  const levelNames = Object.keys(SECTION_LEVELS)
  const headingLines = new Set(index.sections.map(({ file, line }) => file + ':' + line))
  const groups = new Map()
  const add = (list, kind, item) => {
    const key = list + ':' + kind
    if (!groups.has(key)) groups.set(key, { list, kind, items: [] })
    groups.get(key).items.push(item)
  }
  for (const section of index.sections) {
    // A \label on the heading line, or on the next line when no other heading is there.
    const label = labelsByFile.get(section.file)?.find((item) => item.line === section.line ||
      (item.line === section.line + 1 && !headingLines.has(section.file + ':' + item.line)))
    if (label?.number) section.number = label.number
    if (!section.starred) add('toc', levelNames[section.level], section)
  }
  for (const float of index.floats) {
    if (float.label && aux.labels.has(float.label)) float.number = aux.labels.get(float.label)
    add(float.kind === 'figure' ? 'lof' : 'lot', float.kind, float)
  }
  for (const { list, kind, items } of groups.values()) {
    const entries = aux[list].filter((entry) => entry.kind === kind && entry.number)
    if (entries.length !== items.length) continue
    items.forEach((item, i) => { item.number ??= entries[i].number })
  }
}

function groups(text, start, count) {
  const values = []
  let cursor = start
  for (let i = 0; i < count; i++) {
    while (/\s/.test(text[cursor] ?? '')) cursor++
    const group = readGroup(text, cursor)
    if (!group) return null
    values.push(group.value)
    cursor = group.end
  }
  return values
}

// `\numberline {1.2}Title` or `\numberline {3}{\ignorespaces Caption}`.
function numbered(entry) {
  const at = entry.indexOf('\\numberline')
  if (at < 0) return null
  const [number] = groups(entry, at + '\\numberline'.length, 1) ?? []
  return number?.trim() || null
}

function parseAux(text, result = { labels: new Map(), toc: [], lof: [], lot: [] }) {
  const pattern = /\\(newlabel|@writefile)\b/g
  let match
  while ((match = pattern.exec(text))) {
    const start = match.index + match[0].length
    if (match[1] === 'newlabel') {
      const [name, value] = groups(text, start, 2) ?? []
      if (!name || value === undefined || name.endsWith('@cref')) continue
      const [number] = groups(value, 0, 1) ?? []
      if (number !== undefined && !result.labels.has(name)) result.labels.set(name, number.trim())
    } else {
      const [list, entry] = groups(text, start, 2) ?? []
      if (!LISTS.has(list) || !entry?.includes('\\contentsline')) continue
      const [kind, body] = groups(entry, entry.indexOf('\\contentsline') + '\\contentsline'.length, 2) ?? []
      if (!kind) continue
      result[list].push({ kind, number: numbered(body) })
    }
  }
  return result
}

/** Parses `auxPath` and every `\@input{…}` it names inside `outDir`, in reading order. */
export async function readAux(auxPath, outDir = path.dirname(auxPath)) {
  const result = { labels: new Map(), toc: [], lof: [], lot: [] }
  let files = 0
  async function visit(file) {
    if (files++ >= MAX_AUX_FILES || !isInside(outDir, file)) return
    const text = await readFile(file, 'utf8').catch(() => null)
    if (text === null) return
    // Keep reading order: split at each \@input and recurse there.
    const pieces = []
    const pattern = /\\@input\s*\{([^}]*)\}/g
    let last = 0
    let match
    while ((match = pattern.exec(text))) {
      pieces.push({ text: text.slice(last, match.index) })
      pieces.push({ input: match[1] })
      last = match.index + match[0].length
    }
    pieces.push({ text: text.slice(last) })
    for (const piece of pieces) {
      if (piece.text) parseAux(piece.text, result)
      else if (piece.input) await visit(path.resolve(outDir, piece.input))
    }
  }
  await visit(auxPath)
  return result
}

