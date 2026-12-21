// Pure LaTeX scanners for hover previews. No imports: the editor frame and the worker
// (worker/hover/*.mjs) both load this file.

export const MATH_ENVIRONMENTS = [
  'equation', 'align', 'gather', 'multline', 'flalign', 'alignat', 'eqnarray', 'math', 'displaymath',
  'dmath', 'dgroup', 'darray'
]
const mathEnvironment = new RegExp(`^(?:${MATH_ENVIRONMENTS.join('|')})\\*?$`)
const SCAN_LIMIT = 20_000

// Comments become spaces, so offsets stay the same.
export function maskComments(text) {
  return text.replace(/(^|[^\\])((?:\\\\)*)%[^\n]*/g, (all, before, slashes) =>
    before + slashes + ' '.repeat(all.length - before.length - slashes.length))
}

// Number of backslashes ending just before `index`.
function backslashesBefore(text, index) {
  let count = 0
  while (index - count - 1 >= 0 && text[index - count - 1] === '\\') count += 1
  return count
}

// The paragraph around `pos`: math cannot span a blank line in LaTeX.
function paragraph(text, pos) {
  const lower = Math.max(0, pos - SCAN_LIMIT)
  const upper = Math.min(text.length, pos + SCAN_LIMIT)
  const before = text.slice(lower, pos)
  const blank = /\n[ \t]*\n/g
  let start = lower
  for (const match of before.matchAll(blank)) start = lower + match.index + match[0].length
  blank.lastIndex = pos
  const after = blank.exec(text.slice(0, upper))
  return { start, end: after ? after.index : upper }
}

function openerAt(text, index) {
  const char = text[index]
  if (char === '$') {
    if (backslashesBefore(text, index) % 2) return null
    return text[index + 1] === '$'
      ? { length: 2, close: '$$', display: true }
      : { length: 1, close: '$', display: false }
  }
  if (char !== '\\' || backslashesBefore(text, index) % 2) return null
  const next = text[index + 1]
  if (next === '(') return { length: 2, close: '\\)', display: false }
  if (next === '[') return { length: 2, close: '\\]', display: true }
  const begin = /^\\begin\s*\{([^{}]+)\}/.exec(text.slice(index, index + 40))
  if (begin && mathEnvironment.test(begin[1].trim())) {
    return { length: begin[0].length, environment: begin[1].trim(), display: true }
  }
  return null
}

function closerFrom(text, from, end, opener) {
  if (opener.environment) {
    const pattern = /\\end\s*\{([^{}]+)\}/g
    pattern.lastIndex = from
    for (let match; (match = pattern.exec(text)) && match.index < end;) {
      if (match[1].trim() === opener.environment && backslashesBefore(text, match.index) % 2 === 0) {
        return { index: match.index, length: match[0].length }
      }
    }
    return null
  }
  for (let index = text.indexOf(opener.close, from); index >= 0 && index < end; index = text.indexOf(opener.close, index + 1)) {
    if (opener.close === '$' && text[index + 1] === '$') {
      index += 1
      continue
    }
    const slashes = backslashesBefore(text, index)
    if (opener.close[0] === '$' ? slashes % 2 === 0 : slashes % 2 === 0) return { index, length: opener.close.length }
  }
  return null
}

// The math region containing `pos` (delimiters included), or null.
// { from, to, tex, display, environment? }: `tex` is what MathJax should render.
export function findMath(text, pos) {
  if (pos < 0 || pos > text.length) return null
  const masked = maskComments(text)
  const { start, end } = paragraph(masked, pos)
  for (let index = start; index < end && index <= pos;) {
    const opener = openerAt(masked, index)
    if (!opener) {
      index += masked[index] === '\\' ? 2 : 1
      continue
    }
    const closer = closerFrom(masked, index + opener.length, end, opener)
    if (!closer) {
      index += opener.length
      continue
    }
    const to = closer.index + closer.length
    if (pos >= index && pos <= to) {
      const tex = opener.environment
        ? masked.slice(index, to)
        : masked.slice(index + opener.length, closer.index)
      if (!tex.trim()) return null
      return { from: index, to, tex: tex.trim(), display: opener.display, environment: opener.environment }
    }
    index = to
  }
  return null
}

// The braced argument of a command under `pos`, on one line.
// { command, argument, from, to, items: [{ text, from, to }], item? }
// `item` is the comma-separated entry under the pointer, when the pointer is inside the braces.
export function argumentAt(text, pos) {
  const lineStart = text.lastIndexOf('\n', pos - 1) + 1
  let lineEnd = text.indexOf('\n', pos)
  if (lineEnd < 0) lineEnd = text.length
  const line = maskComments(text.slice(lineStart, lineEnd))
  const pattern = /\\([A-Za-z]+)\*?((?:\s*\[[^\]]*\])*)\s*\{([^{}]*)\}/g
  for (const match of line.matchAll(pattern)) {
    const from = lineStart + match.index
    const to = from + match[0].length
    if (pos < from || pos > to) continue
    if (backslashesBefore(line, match.index) % 2) continue
    const open = to - match[3].length - 2
    const items = []
    let offset = open + 1
    for (const part of match[3].split(',')) {
      const trimmed = part.trim()
      if (trimmed) {
        const itemFrom = offset + part.indexOf(trimmed)
        items.push({ text: trimmed, from: itemFrom, to: itemFrom + trimmed.length })
      }
      offset += part.length + 1
    }
    const inside = pos > open && pos < to
    const item = inside ? items.find((entry) => pos >= entry.from && pos <= entry.to) : undefined
    return { command: match[1], argument: match[3], from, to, items, item }
  }
  return null
}

// The balanced group starting at text[index] === open; returns the index after it, or -1.
export function skipGroup(text, index, open = '{', close = '}') {
  if (text[index] !== open) return -1
  let depth = 0
  for (let at = index; at < text.length; at += 1) {
    const char = text[at]
    if (char === '\\') {
      at += 1
      continue
    }
    if (char === open) depth += 1
    else if (char === close && --depth === 0) return at + 1
  }
  return -1
}

function skipSpace(text, index) {
  while (/\s/.test(text[index] ?? '')) index += 1
  return index
}

// Macro definitions: \newcommand, \renewcommand, \providecommand (and starred), \DeclareMathOperator,
// \def with plain #n parameters. Returns [{ name, args, optional?, definition, line }] where `name`
// includes the backslash and line is 1-based. Operators become \operatorname{…} definitions.
export function parseMacros(source) {
  const text = maskComments(source)
  const macros = []
  const pattern = /\\(newcommand|renewcommand|providecommand|DeclareMathOperator|DeclareRobustCommand|def)(\*?)/g
  for (let match; (match = pattern.exec(text));) {
    if (backslashesBefore(text, match.index) % 2) continue
    let at = skipSpace(text, match.index + match[0].length)
    let name
    if (text[at] === '{') {
      const end = skipGroup(text, at)
      if (end < 0) continue
      name = text.slice(at + 1, end - 1).trim()
      at = end
    } else {
      const bare = /^\\(?:[A-Za-z@]+|.)/.exec(text.slice(at))
      if (!bare) continue
      name = bare[0]
      at += bare[0].length
    }
    if (!/^\\(?:[A-Za-z@]+|[^A-Za-z@\s])$/.test(name)) continue
    let args = 0
    let optional
    if (match[1] === 'def') {
      const params = /^(?:#[1-9])*/.exec(text.slice(at))[0]
      args = params.length / 2
      at += params.length
    } else if (match[1] !== 'DeclareMathOperator') {
      at = skipSpace(text, at)
      if (text[at] === '[') {
        const end = skipGroup(text, at, '[', ']')
        if (end < 0) continue
        args = Number.parseInt(text.slice(at + 1, end - 1), 10) || 0
        at = skipSpace(text, end)
        if (text[at] === '[') {
          const close = skipGroup(text, at, '[', ']')
          if (close < 0) continue
          optional = text.slice(at + 1, close - 1)
          at = close
        }
      }
    }
    at = skipSpace(text, at)
    const end = skipGroup(text, at)
    if (end < 0) continue
    let definition = text.slice(at + 1, end - 1)
    if (match[1] === 'DeclareMathOperator') definition = `\\operatorname${match[2]}{${definition}}`
    const line = source.slice(0, match.index).split('\n').length
    macros.push({ name, args, ...(optional === undefined ? {} : { optional }), definition, line })
    pattern.lastIndex = end
  }
  return macros
}

// Ready-to-render TeX for a math region: labels removed, or the label `label` turned into
// \tag{number} so the right row of an align gets the number.
export function prepareMath(tex, { label, number } = {}) {
  let tagged = false
  const result = tex.replace(/\\label\s*\{([^{}]*)\}/g, (all, name) => {
    if (!tagged && number && name.trim() === label) {
      tagged = true
      return `\\tag{${number}}`
    }
    return ''
  })
  return result
}

// Commands whose argument is a label, a citation key or a graphics file.
export const REFERENCE_COMMANDS = /^(?:ref|eqref|pageref|autoref|Autoref|vref|Vref|vpageref|cref|Cref|cpageref|Cpageref|crefrange|Crefrange|labelcref|labelcpageref|nameref|Nameref|namecref|nameCref|lcnamecref|subref|hyperref)$/
export const CITATION_COMMANDS = /^(?:[a-zA-Z]*cite[a-zA-Z]*|bibentry|fullcite|footfullcite|nocite)$/
export const GRAPHICS_COMMANDS = /^(?:includegraphics|includesvg)$/

// Readable text from a BibTeX field value: braces, common accents and a few commands removed.
export function cleanTeX(value) {
  const accents = { '`': '\u0300', "'": '\u0301', '^': '\u0302', '~': '\u0303', '"': '\u0308', '=': '\u0304', '.': '\u0307', u: '\u0306', v: '\u030C', H: '\u030B', c: '\u0327', k: '\u0328' }
  const letters = { ss: 'ß', ae: 'æ', AE: 'Æ', oe: 'œ', OE: 'Œ', o: 'ø', O: 'Ø', aa: 'å', AA: 'Å', l: 'ł', L: 'Ł', i: 'ı', j: 'ȷ' }
  return String(value)
    .replace(/\\([`'^~"=.uvHck])\s*\{?\\?([A-Za-z])\}?/g, (all, accent, letter) => (letter + accents[accent]).normalize('NFC'))
    .replace(/\\(ss|ae|AE|oe|OE|aa|AA|o|O|l|L|i|j)(?![A-Za-z])\s*/g, (all, name) => letters[name])
    .replace(/\\(?:textbf|textit|emph|textsc|textrm|textsf|texttt|mathrm|mbox|url|enquote)\s*\{/g, '{')
    .replace(/\\&/g, '&').replace(/\\%/g, '%').replace(/\\\$/g, '$').replace(/\\_/g, '_').replace(/\\#/g, '#')
    .replace(/~/g, '\u00A0').replace(/---/g, '—').replace(/--/g, '–').replace(/``|''/g, '"')
    .replace(/[{}]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}
