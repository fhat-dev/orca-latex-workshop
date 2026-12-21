// Text helpers for the project index: comment and verbatim stripping, TeX argument readers, and
// line lookup. Everything here is pure so it can be tested without files.

const VERBATIM_ENVS = [
  'verbatim', 'verbatim\\*', 'Verbatim', 'Verbatim\\*', 'BVerbatim', 'LVerbatim', 'lstlisting',
  'minted', 'comment', 'alltt', 'filecontents', 'filecontents\\*', 'luacode', 'luacode\\*', 'pycode'
]
const BEGIN_VERBATIM = new RegExp(`\\\\begin\\s*\\{(${VERBATIM_ENVS.join('|')})\\}`)
const INLINE_VERB = /\\(?:verb|lstinline)\*?([^a-zA-Z\s{[*])(.*?)\1/g

/** The index of the first `%` that starts a comment, or -1. */
export function commentIndex(line) {
  for (let i = 0; i < line.length; i += 1) {
    if (line[i] !== '%') continue
    let slashes = 0
    for (let j = i - 1; j >= 0 && line[j] === '\\'; j -= 1) slashes += 1
    if (slashes % 2 === 0) return i
  }
  return -1
}

/**
 * Removes comments and blanks verbatim content. Line breaks are kept, so line numbers in the result
 * match the source. Line endings are normalised to `\n`.
 */
export function cleanTex(text) {
  const lines = text.replace(/^\uFEFF/, '').split(/\r\n|\r|\n/)
  const out = []
  let verbatim = null
  for (const line of lines) {
    let result = ''
    let rest = line
    for (;;) {
      if (verbatim) {
        const end = rest.indexOf(`\\end{${verbatim}}`)
        if (end < 0) break
        rest = rest.slice(end)
        verbatim = null
        continue
      }
      const blanked = rest.replace(INLINE_VERB, (match) => ' '.repeat(match.length))
      const comment = commentIndex(blanked)
      const segment = comment < 0 ? blanked : blanked.slice(0, comment)
      const begin = BEGIN_VERBATIM.exec(segment)
      if (begin) {
        const stop = begin.index + begin[0].length
        result += segment.slice(0, stop)
        verbatim = begin[1]
        rest = rest.slice(stop)
        continue
      }
      result += segment
      break
    }
    out.push(result)
  }
  return out.join('\n')
}

/** Offsets of each line start, for `lineAt`. */
export function lineStarts(text) {
  const starts = [0]
  for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) starts.push(i + 1)
  return starts
}

/** 1-based line of `offset`. */
export function lineAt(starts, offset) {
  let low = 0
  let high = starts.length - 1
  while (low < high) {
    const middle = (low + high + 1) >> 1
    if (starts[middle] <= offset) low = middle
    else high = middle - 1
  }
  return low + 1
}

// An optional argument may not run further than this; a `[` with no `]` nearby is plain text.
const MAX_OPTIONAL = 4096
const MAX_SPACE = 1024

/**
 * Matches every `{` and `[` of `text` in one pass: `close[i]` is the offset of the `}` closing the
 * `{` at `i`, and `bracket[i]` the first `]` at the same brace depth after the `[` at `i` (before
 * its group closes), or -1. Readers given this object answer in constant time, so a file full of
 * arguments, closed or not, is read in linear time. Callers keep it for one text; nothing is cached
 * between texts.
 */
export function scanGroups(text) {
  const close = new Int32Array(text.length).fill(-1)
  const bracket = new Int32Array(text.length).fill(-1)
  // Open `{` offsets, as a typed stack.
  const braces = new Int32Array(text.length)
  let depth = 0
  // `[` offsets waiting for a `]`, by brace depth; an entry exists only once a `[` appears there,
  // so a flood of `{` costs no more than the tables themselves.
  const pending = new Map()
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i]
    if (char === '\\') i += 1
    else if (char === '{') {
      braces[depth] = i
      depth += 1
      pending.delete(depth)
    } else if (char === '}') {
      pending.delete(depth)
      if (depth) {
        depth -= 1
        close[braces[depth]] = i
      }
    } else if (char === '[') {
      if (!pending.has(depth)) pending.set(depth, [])
      pending.get(depth).push(i)
    } else if (char === ']') {
      for (const at of pending.get(depth) ?? []) bracket[at] = i
      pending.delete(depth)
    }
  }
  return { text, close, bracket }
}

function skipSpace(text, pos) {
  // TeX skips spaces and at most one line break between arguments; be a little more lenient.
  const stop = Math.min(text.length, pos + MAX_SPACE)
  while (pos < stop && /\s/.test(text[pos])) pos += 1
  return pos
}

/** Finds the end of a group by scanning; for short strings such as an argument's value. */
function scanEnd(text, start, open) {
  let depth = 0
  const stop = open === '[' ? Math.min(text.length, start + MAX_OPTIONAL) : text.length
  for (let i = start; i < stop; i += 1) {
    const char = text[i]
    if (char === '\\') i += 1
    else if (char === '{') depth += 1
    else if (char === '}') {
      depth -= 1
      if (open === '{' && depth === 0) return i
      if (depth < 0) return -1
    } else if (char === ']' && open === '[' && depth === 0) return i
  }
  return -1
}

/**
 * Reads a balanced group opened by `open` at or after `pos` (whitespace allowed). `source` is the
 * text, or `scanGroups(text)` for long texts read many times.
 */
function readDelimited(source, pos, open) {
  const scanned = typeof source !== 'string'
  const text = scanned ? source.text : source
  const start = skipSpace(text, pos)
  if (text[start] !== open) return null
  const end = !scanned ? scanEnd(text, start, open)
    : open === '{' ? source.close[start]
      : source.bracket[start] - start > MAX_OPTIONAL ? -1 : source.bracket[start]
  return end < 0 ? null : { value: text.slice(start + 1, end), end: end + 1 }
}

/** `{…}` at `pos`, balanced: `{ value, end }` or null. `source`: text or `scanGroups(text)`. */
export function readGroup(source, pos) {
  return readDelimited(source, pos, '{')
}

/** `[…]` at `pos`, with braces inside allowed: `{ value, end }` or null. */
export function readOptional(source, pos) {
  return readDelimited(source, pos, '[')
}

/** A `{\name}` group or a bare `\name` token. */
export function readCommandName(source, pos) {
  const text = typeof source === 'string' ? source : source.text
  const group = readGroup(source, pos)
  if (group) {
    const name = /^\s*(\\[a-zA-Z@]+|\\.)\s*$/.exec(group.value)
    return name ? { value: name[1], end: group.end } : null
  }
  const start = skipSpace(text, pos)
  const token = /^\\(?:[a-zA-Z@]+|.)/.exec(text.slice(start, start + 200))
  return token ? { value: token[0], end: start + token[0].length } : null
}

/** Collapses whitespace and trims; keeps a value short enough to send to the editor. */
export function squash(value, limit = 300) {
  const text = value.replace(/\s+/g, ' ').trim()
  return text.length > limit ? text.slice(0, limit - 1) + '…' : text
}

/** Splits a comma list, trimming and dropping empty items. */
export function commaList(value) {
  return value.split(',').map((item) => item.trim()).filter(Boolean)
}

/** Lower-case text with TeX commands, braces and punctuation removed, for loose comparison. */
export function normalizeTitle(value) {
  return value
    .replace(/\\(?:ignorespaces|relax|protect|label\s*\{[^}]*\})\s*/g, '')
    .replace(/\\[a-zA-Z@]+\s*/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, '')
    .toLowerCase()
}
