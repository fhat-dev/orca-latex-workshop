// A small, forgiving BibTeX parser: entries with key, type, fields and line. Handles @string
// macros, `#` concatenation, braces and quotes; skips @comment and @preamble.
import { scanGroups } from './tex.mjs'

const MONTHS = {
  jan: 'January', feb: 'February', mar: 'March', apr: 'April', may: 'May', jun: 'June',
  jul: 'July', aug: 'August', sep: 'September', oct: 'October', nov: 'November', dec: 'December'
}

function lineCounter(text) {
  let offset = 0
  let line = 1
  return (target) => {
    for (; offset < target; offset += 1) if (text[offset] === '\n') line += 1
    return line
  }
}

function skip(text, pos) {
  while (pos < text.length && /\s/.test(text[pos])) pos += 1
  return pos
}

function readBraced(groups, pos) {
  const { text } = groups
  const end = groups.close[pos]
  return end < 0 ? null : { value: text.slice(pos + 1, end), end: end + 1 }
}

// A quoted value ends at the next `"` outside braces. A new entry at the start of a line, or more
// than MAX_QUOTED characters, means it was never closed; braces are skipped with the precomputed
// matches, so broken files stay close to linear.
const MAX_QUOTED = 16 * 1024

function readQuoted(groups, pos) {
  const { text, close } = groups
  for (let i = pos + 1, stop = Math.min(text.length, pos + MAX_QUOTED); i < stop; i += 1) {
    const char = text[i]
    if (char === '\\') i += 1
    else if (char === '{') {
      if (close[i] < 0) return null
      i = close[i]
    } else if (char === '"') return { value: text.slice(pos + 1, i), end: i + 1 }
    else if (char === '\n' && text[i + 1] === '@') return null
  }
  return null
}

/** Reads `a # "b" # {c}` up to `,` or the closing delimiter. */
function readValue(groups, pos, strings) {
  const { text } = groups
  const parts = []
  for (;;) {
    pos = skip(text, pos)
    const char = text[pos]
    let part
    if (char === '{') part = readBraced(groups, pos)
    else if (char === '"') part = readQuoted(groups, pos)
    else {
      const word = /^[^\s,#{}()"=]+/.exec(text.slice(pos, pos + 200))
      if (!word) return null
      const name = word[0].toLowerCase()
      part = { value: strings.get(name) ?? MONTHS[name] ?? word[0], end: pos + word[0].length }
    }
    if (!part) return null
    parts.push(part.value)
    pos = skip(text, part.end)
    if (text[pos] !== '#') return { value: parts.join(''), end: pos }
    pos += 1
  }
}

/**
 * Collapses whitespace. The delimiting braces or quotes are already gone; inner braces (case
 * protection, math, \url{…}) are kept so consumers see valid TeX.
 */
export function cleanBibValue(value) {
  return value.replace(/\s+/g, ' ').trim()
}

/** Parses BibTeX text. `file` is copied onto each entry. */
export function parseBib(text, file) {
  const entries = []
  const strings = new Map()
  const lineOf = lineCounter(text)
  const groups = scanGroups(text)
  let pos = 0
  for (;;) {
    const at = text.indexOf('@', pos)
    if (at < 0) break
    const head = /^@\s*([a-zA-Z]+)\s*([{(])/.exec(text.slice(at, at + 100))
    if (!head) {
      pos = at + 1
      continue
    }
    const type = head[1].toLowerCase()
    const close = head[2] === '{' ? '}' : ')'
    let cursor = at + head[0].length
    if (type === 'comment' || type === 'preamble') {
      const body = head[2] === '{' ? readBraced(groups, at + head[0].length - 1) : null
      pos = body ? body.end : cursor
      continue
    }
    if (type === 'string') {
      const match = /^\s*([^\s=,{}]+)\s*=/.exec(text.slice(cursor, cursor + 200))
      if (match) {
        const value = readValue(groups, cursor + match[0].length, strings)
        if (value) {
          strings.set(match[1].toLowerCase(), value.value)
          cursor = value.end
        }
      }
      pos = cursor
      continue
    }
    const keyMatch = /^\s*([^\s,{}()"#%'=~\\]+)\s*,/.exec(text.slice(cursor, cursor + 500))
    if (!keyMatch) {
      pos = cursor
      continue
    }
    const entry = { key: keyMatch[1], type, fields: {}, file, line: lineOf(at) }
    cursor += keyMatch[0].length
    for (;;) {
      cursor = skip(text, cursor)
      if (text[cursor] === close || cursor >= text.length) {
        cursor += 1
        break
      }
      if (text[cursor] === ',') {
        cursor += 1
        continue
      }
      const field = /^([^\s=,{}"#]+)\s*=/.exec(text.slice(cursor, cursor + 200))
      if (!field) break
      const value = readValue(groups, cursor + field[0].length, strings)
      if (!value) break
      entry.fields[field[1].toLowerCase()] = cleanBibValue(value.value)
      cursor = value.end
    }
    entries.push(entry)
    pos = cursor
  }
  return entries
}
