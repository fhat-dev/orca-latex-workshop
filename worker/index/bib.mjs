// A small, forgiving BibTeX parser: entries with key, type, fields and line. Handles @string
// macros, `#` concatenation, braces and quotes; skips @comment and @preamble.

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

function readBraced(text, pos) {
  let depth = 0
  for (let i = pos; i < text.length; i += 1) {
    if (text[i] === '\\') {
      i += 1
      continue
    }
    if (text[i] === '{') depth += 1
    else if (text[i] === '}' && --depth === 0) return { value: text.slice(pos + 1, i), end: i + 1 }
  }
  return null
}

function readQuoted(text, pos) {
  let depth = 0
  for (let i = pos + 1; i < text.length; i += 1) {
    if (text[i] === '\\') {
      i += 1
      continue
    }
    if (text[i] === '{') depth += 1
    else if (text[i] === '}') depth -= 1
    else if (text[i] === '"' && depth === 0) return { value: text.slice(pos + 1, i), end: i + 1 }
  }
  return null
}

/** Reads `a # "b" # {c}` up to `,` or the closing delimiter. */
function readValue(text, pos, strings) {
  const parts = []
  for (;;) {
    pos = skip(text, pos)
    const char = text[pos]
    let part
    if (char === '{') part = readBraced(text, pos)
    else if (char === '"') part = readQuoted(text, pos)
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

/** Removes outer braces used for case protection and collapses whitespace. */
export function cleanBibValue(value) {
  return value.replace(/\s+/g, ' ').replace(/[{}]/g, '').trim()
}

/** Parses BibTeX text. `file` is copied onto each entry. */
export function parseBib(text, file) {
  const entries = []
  const strings = new Map()
  const lineOf = lineCounter(text)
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
      const body = head[2] === '{' ? readBraced(text, at + head[0].length - 1) : null
      pos = body ? body.end : cursor
      continue
    }
    if (type === 'string') {
      const match = /^\s*([^\s=,{}]+)\s*=/.exec(text.slice(cursor, cursor + 200))
      if (match) {
        const value = readValue(text, cursor + match[0].length, strings)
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
      const value = readValue(text, cursor + field[0].length, strings)
      if (!value) break
      entry.fields[field[1].toLowerCase()] = cleanBibValue(value.value)
      cursor = value.end
    }
    entries.push(entry)
    pos = cursor
  }
  return entries
}
