// Minimal version; Section 5 replaces this file.
// Implements the shared interface from the parity proposal with only what hover previews use:
// files, labels (with numbers from the last build's .aux), bib entries and macros.
// indexProject({ root, rootFile, signal, auxFile }) → Promise<ProjectIndex>
import { readFile, realpath, stat } from 'node:fs/promises'
import path from 'node:path'
import { isInside } from './files.mjs'
import { maskComments, parseMacros, skipGroup } from '../editor/features/latex-scan.js'

const MAX_FILES = 500
const MAX_TEX_BYTES = 4 * 1024 * 1024
const MAX_BIB_BYTES = 8 * 1024 * 1024

async function readInside(root, absolute, limit) {
  if (!isInside(root, absolute)) return null
  const target = await realpath(absolute).catch(() => null)
  if (!target || !isInside(root, target)) return null
  const info = await stat(target).catch(() => null)
  if (!info?.isFile() || info.size > limit) return null
  return readFile(target, 'utf8')
}

function lineAt(text, index) {
  let line = 1
  for (let at = text.indexOf('\n'); at >= 0 && at < index; at = text.indexOf('\n', at + 1)) line += 1
  return line
}

function candidates(base, name, extension) {
  const file = path.resolve(base, name)
  return path.extname(name) ? [file, file + extension] : [file + extension, file]
}

export async function indexProject({ root, rootFile, signal, auxFile } = {}) {
  const index = { files: [], labels: [], bib: [], macros: [], packages: [], sections: [], floats: [], graphics: [], glossary: [] }
  const seen = new Set()
  const rootDir = path.dirname(path.resolve(root, rootFile))
  const bibFiles = []
  const queue = [[path.resolve(root, rootFile)]]
  while (queue.length && index.files.length < MAX_FILES) {
    signal?.throwIfAborted()
    const options = queue.shift()
    let text = null
    let found
    for (const option of options) {
      if (seen.has(option)) break
      text = await readInside(root, option, MAX_TEX_BYTES)
      if (text !== null) {
        found = option
        break
      }
    }
    if (text === null || seen.has(found)) continue
    seen.add(found)
    const file = path.relative(root, found)
    index.files.push({ path: file, kind: 'tex' })
    const masked = maskComments(text)
    for (const macro of parseMacros(text)) index.macros.push({ ...macro, file })
    const lines = text.split('\n')
    for (const match of masked.matchAll(/\\label\s*\{([^{}]+)\}/g)) {
      const line = lineAt(text, match.index)
      index.labels.push({ name: match[1].trim(), file, line, context: lines[line - 1].trim() })
    }
    const inputs = /\\(?:(input|include|subfile)|(import|subimport|inputfrom|subinputfrom|includefrom|subincludefrom)\s*\{([^{}]*)\})\s*\{([^{}]+)\}/g
    for (const match of masked.matchAll(inputs)) {
      const [, plain, imported, folder, name] = match
      const command = plain ?? imported
      // \input and \include resolve from the main file's folder; \subimport from this file's.
      const from = /^sub(?!file)/.test(command) ? path.dirname(found) : rootDir
      const dir = folder === undefined ? from : path.resolve(from, folder.trim())
      queue.push(candidates(dir, name.trim(), '.tex'))
    }
    for (const match of masked.matchAll(/\\(?:bibliography|addbibresource|addglobalbib|addsectionbib)\s*(?:\[[^\]]*\])?\s*\{([^{}]+)\}/g)) {
      for (const name of match[1].split(',').map((part) => part.trim()).filter(Boolean)) {
        bibFiles.push(candidates(rootDir, name, '.bib'))
      }
    }
  }
  for (const options of bibFiles) {
    for (const option of options) {
      if (seen.has(option)) break
      const text = await readInside(root, option, MAX_BIB_BYTES)
      if (text === null) continue
      seen.add(option)
      const file = path.relative(root, option)
      index.files.push({ path: file, kind: 'bib' })
      for (const entry of parseBib(text)) index.bib.push({ ...entry, file })
      break
    }
  }
  if (auxFile) {
    const numbers = await readAux(auxFile, signal)
    for (const label of index.labels) {
      const number = numbers.get(label.name)
      if (number !== undefined) label.number = number
    }
  }
  return index
}

// \newlabel{name}{{number}{page}…} from an .aux file and the ones it \@input's.
async function readAux(file, signal, depth = 0, numbers = new Map()) {
  const text = await readFile(file, 'utf8').catch(() => null)
  if (text === null || depth > 4) return numbers
  for (const match of text.matchAll(/\\newlabel\{([^{}]+)\}\{/g)) {
    const start = match.index + match[0].length
    const value = start < text.length && text[start] === '{' ? text.slice(start + 1, skipGroup(text, start) - 1) : null
    if (value !== null && !numbers.has(match[1])) numbers.set(match[1], value)
  }
  for (const match of text.matchAll(/\\@input\{([^{}]+\.aux)\}/g)) {
    signal?.throwIfAborted()
    const nested = path.resolve(path.dirname(file), match[1])
    if (isInside(path.dirname(file), nested)) await readAux(nested, signal, depth + 1, numbers)
  }
  return numbers
}

// BibTeX entries: [{ key, type, fields, line }]. @string macros and # concatenation are expanded;
// @comment and @preamble are skipped. Field names are lower case.
export function parseBib(text) {
  const strings = new Map(Object.entries({
    jan: 'January', feb: 'February', mar: 'March', apr: 'April', may: 'May', jun: 'June',
    jul: 'July', aug: 'August', sep: 'September', oct: 'October', nov: 'November', dec: 'December'
  }))
  const entries = []
  const pattern = /@\s*([A-Za-z]+)\s*([{(])/g
  for (let match; (match = pattern.exec(text));) {
    const type = match[1].toLowerCase()
    const open = match.index + match[0].length - 1
    const end = skipGroup(text, open, match[2], match[2] === '{' ? '}' : ')')
    if (end < 0) break
    pattern.lastIndex = end
    if (type === 'comment' || type === 'preamble') continue
    const body = text.slice(open + 1, end - 1)
    let at = 0
    let key = null
    if (type !== 'string') {
      const comma = body.indexOf(',')
      key = (comma < 0 ? body : body.slice(0, comma)).trim()
      at = comma < 0 ? body.length : comma + 1
      if (!key) continue
    }
    const fields = {}
    while (at < body.length) {
      const name = /^[\s,]*([^\s=,{}"#]+)\s*=\s*/.exec(body.slice(at))
      if (!name) break
      at += name[0].length
      let value = ''
      for (;;) {
        at = body.slice(at).search(/\S|$/) + at
        const char = body[at]
        if (char === '{') {
          const close = skipGroup(body, at)
          if (close < 0) return entries
          value += body.slice(at + 1, close - 1)
          at = close
        } else if (char === '"') {
          let close = at + 1
          let depth = 0
          for (; close < body.length; close += 1) {
            if (body[close] === '\\') close += 1
            else if (body[close] === '{') depth += 1
            else if (body[close] === '}') depth -= 1
            else if (body[close] === '"' && depth === 0) break
          }
          value += body.slice(at + 1, close)
          at = close + 1
        } else {
          const word = /^[^\s,#}]+/.exec(body.slice(at))?.[0] ?? ''
          value += strings.get(word.toLowerCase()) ?? word
          at += word.length
        }
        const next = /^\s*#\s*/.exec(body.slice(at))
        if (!next) break
        at += next[0].length
      }
      if (type === 'string') strings.set(name[1].toLowerCase(), value)
      else fields[name[1].toLowerCase()] = value
    }
    if (key !== null) entries.push({ key, type, fields, line: lineAt(text, match.index) })
  }
  return entries
}
