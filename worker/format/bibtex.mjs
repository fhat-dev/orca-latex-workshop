// A .bib formatter in plain JavaScript: one field per line, a consistent indent, entry types and
// field names in one case, braces (or quotes) around values, and optional sorting, field order,
// alignment and duplicate handling. Text between entries, @string, @preamble and @comment are
// kept. Text it cannot parse is returned unchanged by the caller (formatBibtex throws).
// Defaults follow LaTeX Workshop's bibtex-format settings (MIT, James-Yu/LaTeX-Workshop).

export class BibParseError extends Error {}

const DEFAULTS = {
  indent: '  ',
  align: false,
  case: 'lower',
  trailingComma: false,
  surround: 'braces',
  duplicates: 'keep',
  sortBy: [],
  firstFields: []
}

/** Reads the advanced `name=value, …` option string plus the separate sort and field settings. */
export function bibFormatOptions(settings = {}) {
  const options = { ...DEFAULTS }
  for (const part of String(settings.bibFormatOptions ?? '').split(/[,;\n]/)) {
    const match = /^\s*([A-Za-z]+)\s*=\s*(.*?)\s*$/.exec(part)
    if (!match) continue
    const [, name, value] = match
    const flag = /^(?:true|yes|on|1)$/i.test(value) ? true : /^(?:false|no|off|0)$/i.test(value) ? false : null
    switch (name.toLowerCase()) {
      case 'indent':
        if (/^tab$/i.test(value)) options.indent = '\t'
        else if (/^\d+$/.test(value) && Number(value) <= 16) options.indent = ' '.repeat(Number(value))
        break
      case 'align': if (flag !== null) options.align = flag; break
      case 'trailingcomma': if (flag !== null) options.trailingComma = flag; break
      case 'case': if (/^(?:lower|upper|keep)$/i.test(value)) options.case = value.toLowerCase(); break
      case 'surround': if (/^(?:braces|quotes|keep)$/i.test(value)) options.surround = value.toLowerCase(); break
      case 'duplicates': if (/^(?:keep|comment)$/i.test(value)) options.duplicates = value.toLowerCase(); break
    }
  }
  options.sortBy = list(settings.bibFormatSortBy)
  options.firstFields = list(settings.bibFormatFirstFields)
  return options
}

const list = (value) => String(value ?? '').split(/[,\s]+/).map((item) => item.trim().toLowerCase()).filter(Boolean)

// ---------------------------------------------------------------------------------------------
// Parsing

const IDENT = /[^\s"#%'(),={}]+/y

/**
 * Splits .bib text into items: { kind: 'text', raw } between entries, { kind: 'raw', type, raw }
 * for @comment, @preamble and @string, and { kind: 'entry', type, key, fields, raw } for the rest.
 * A field is { name, parts: [{ kind: 'braces'|'quotes'|'number'|'macro', text }] }.
 */
export function parseBibtex(text) {
  const items = []
  let at = 0
  let textStart = 0
  // Whether a % comes before `scanned` on its line, in the text since the last item.
  let scanned = 0
  let commented = false
  const pushText = (end) => {
    if (end > textStart) items.push({ kind: 'text', raw: text.slice(textStart, end) })
  }
  while (at < text.length) {
    const next = text.indexOf('@', at)
    if (next < 0) break
    const header = /@\s*([A-Za-z][\w-]*)\s*([{(])/y
    header.lastIndex = next
    const match = header.exec(text)
    // An @ in free text (an e-mail address) is not an entry, and neither is one after % on the
    // same line: an entry someone commented out stays commented out.
    const between = text.slice(scanned, next)
    const newline = between.lastIndexOf('\n')
    commented = (newline < 0 && commented) || between.includes('%', newline + 1)
    scanned = next
    if (!match || commented) {
      at = next + 1
      continue
    }
    pushText(next)
    const type = match[1]
    const open = match[2]
    const close = open === '{' ? '}' : ')'
    const lower = type.toLowerCase()
    if (lower === 'comment' || lower === 'preamble' || lower === 'string') {
      const end = skipBalanced(text, header.lastIndex - 1, open)
      items.push({ kind: 'raw', type, raw: text.slice(next, end) })
      at = textStart = scanned = end
      continue
    }
    const entry = parseEntry(text, header.lastIndex, close)
    items.push({ kind: 'entry', type, ...entry.value, raw: text.slice(next, entry.end) })
    at = textStart = scanned = entry.end
  }
  pushText(text.length)
  return items
}

function fail(text, at, message) {
  const line = text.slice(0, at).split('\n').length
  throw new BibParseError(`${message} on line ${line}.`)
}

/**
 * End (exclusive) of the group opened at `start`. A brace group counts nested braces. A
 * parenthesis group also skips "…" strings and {…} groups and counts nested parentheses outside
 * them, so `@string(a = "x)y")` ends at its last parenthesis.
 */
function skipBalanced(text, start, open) {
  if (open === '{') {
    let depth = 0
    for (let i = start; i < text.length; i += 1) {
      if (text[i] === '{') depth += 1
      else if (text[i] === '}' && --depth === 0) return i + 1
    }
    fail(text, start, 'Unbalanced braces')
  }
  let parens = 0
  let braces = 0
  let quoted = false
  for (let i = start; i < text.length; i += 1) {
    const char = text[i]
    if (char === '{') braces += 1
    else if (char === '}') {
      if (--braces < 0) break
    } else if (braces === 0 && char === '"') quoted = !quoted
    else if (braces === 0 && !quoted && char === '(') parens += 1
    else if (braces === 0 && !quoted && char === ')' && --parens === 0) return i + 1
  }
  fail(text, start, 'Unbalanced parentheses')
}

function skipSpace(text, at) {
  while (at < text.length && /\s/.test(text[at])) at += 1
  return at
}

function parseEntry(text, at, close) {
  at = skipSpace(text, at)
  const keyMatch = /[^\s,{}()=]*/y
  keyMatch.lastIndex = at
  const key = keyMatch.exec(text)[0]
  at = skipSpace(text, keyMatch.lastIndex)
  const fields = []
  if (text[at] === close) return { value: { key, fields }, end: at + 1 }
  if (text[at] !== ',') fail(text, at, `Expected a comma after the key "${key}"`)
  at += 1
  for (;;) {
    at = skipSpace(text, at)
    if (text[at] === close) return { value: { key, fields }, end: at + 1 }
    if (text[at] === ',') { at += 1; continue }
    IDENT.lastIndex = at
    const name = IDENT.exec(text)?.[0]
    if (!name) fail(text, at, `Expected a field name in "${key}"`)
    at = skipSpace(text, IDENT.lastIndex)
    if (text[at] !== '=') fail(text, at, `Expected "=" after "${name}" in "${key}"`)
    at = skipSpace(text, at + 1)
    const parts = []
    for (;;) {
      const part = parseValuePart(text, at, key)
      parts.push(part.value)
      at = skipSpace(text, part.end)
      if (text[at] !== '#') break
      at = skipSpace(text, at + 1)
    }
    fields.push({ name, parts })
    if (text[at] === ',') { at += 1; continue }
    if (text[at] === close) return { value: { key, fields }, end: at + 1 }
    fail(text, at, `Expected "," or the end of "${key}"`)
  }
}

function parseValuePart(text, at, key) {
  const char = text[at]
  if (char === '{') {
    const end = skipBalanced(text, at, '{')
    return { value: { kind: 'braces', text: text.slice(at + 1, end - 1) }, end }
  }
  if (char === '"') {
    let depth = 0
    for (let i = at + 1; i < text.length; i += 1) {
      if (text[i] === '{') depth += 1
      else if (text[i] === '}') depth -= 1
      else if (text[i] === '"' && depth === 0 && text[i - 1] !== '\\') {
        return { value: { kind: 'quotes', text: text.slice(at + 1, i) }, end: i + 1 }
      }
      if (depth < 0) break
    }
    fail(text, at, `Unterminated quoted value in "${key}"`)
  }
  IDENT.lastIndex = at
  const word = IDENT.exec(text)?.[0]
  if (!word) fail(text, at, `Expected a value in "${key}"`)
  return { value: { kind: /^\d+$/.test(word) ? 'number' : 'macro', text: word }, end: IDENT.lastIndex }
}

// ---------------------------------------------------------------------------------------------
// Printing

/** True when `text` can sit between quotes: no top-level `"`. */
function quotable(text) {
  let depth = 0
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === '{') depth += 1
    else if (text[i] === '}') depth -= 1
    else if (text[i] === '"' && depth === 0) return false
  }
  return true
}

function printPart(part, surround) {
  if (part.kind === 'number' || part.kind === 'macro') return part.text
  const kind = surround === 'braces' ? 'braces' : surround === 'quotes' && quotable(part.text) ? 'quotes' : part.kind
  return kind === 'braces' ? `{${part.text}}` : `"${part.text}"`
}

const applyCase = (text, mode) => mode === 'lower' ? text.toLowerCase() : mode === 'upper' ? text.toUpperCase() : text

function orderFields(fields, firstFields) {
  if (!firstFields.length) return fields
  const rank = (field) => {
    const index = firstFields.indexOf(field.name.toLowerCase())
    return index < 0 ? firstFields.length : index
  }
  return fields.map((field, index) => ({ field, index }))
    .sort((a, b) => rank(a.field) - rank(b.field) || a.index - b.index)
    .map(({ field }) => field)
}

export function printEntry(entry, options = DEFAULTS) {
  const fields = orderFields(entry.fields, options.firstFields ?? [])
  const names = fields.map((field) => applyCase(field.name, options.case))
  const width = options.align ? Math.max(0, ...names.map((name) => name.length)) : 0
  const lines = fields.map((field, index) => {
    const value = field.parts.map((part) => printPart(part, options.surround)).join(' # ')
    const comma = index < fields.length - 1 || options.trailingComma ? ',' : ''
    return `${options.indent}${names[index].padEnd(width)} = ${value}${comma}`
  })
  const head = `@${applyCase(entry.type, options.case)}{${entry.key}`
  return lines.length ? `${head},\n${lines.join('\n')}\n}` : `${head}}`
}

// ---------------------------------------------------------------------------------------------
// Sorting

function fieldValue(entry, name) {
  const field = entry.fields.find((item) => item.name.toLowerCase() === name)
  return field ? field.parts.map((part) => part.text).join('').replace(/[{}]/g, '').trim() : ''
}

function compareBy(sortBy) {
  const keys = sortBy.map((spec) => {
    const descending = spec.endsWith('-desc')
    return { name: descending ? spec.slice(0, -5) : spec, descending }
  })
  return (a, b) => {
    for (const { name, descending } of keys) {
      const value = (entry) => name === 'key' ? entry.key : name === 'type' ? entry.type.toLowerCase() : fieldValue(entry, name)
      const left = value(a)
      const right = value(b)
      let order
      if (/^\d+$/.test(left) && /^\d+$/.test(right)) order = Number(left) - Number(right)
      // Entries without the field sort last either way.
      else if (!left !== !right) return left ? -1 : 1
      else order = left.localeCompare(right, undefined, { sensitivity: 'base', numeric: true })
      if (order) return descending ? -order : order
    }
    return 0
  }
}

/**
 * Moves each crossref parent in `groups` (one per key) after its last child: BibTeX only finds a parent that comes later.
 * Entries in a crossref cycle keep their order at the end.
 */
function parentsAfterChildren(groups) {
  const byKey = new Map(groups.map((group) => [group.entry.key.toLowerCase(), group]))
  const parentOf = new Map()
  const waiting = new Map()
  for (const group of groups) {
    const key = fieldValue(group.entry, 'crossref').toLowerCase()
    const parent = key && byKey.get(key)
    if (!parent || parent === group) continue
    parentOf.set(group, parent)
    waiting.set(parent, (waiting.get(parent) ?? 0) + 1)
  }
  if (!parentOf.size) return groups
  const result = new Set()
  const passed = new Set()
  for (let group of groups) {
    passed.add(group)
    while (group && passed.has(group) && !waiting.get(group)) {
      result.add(group)
      const parent = parentOf.get(group)
      if (parent) waiting.set(parent, waiting.get(parent) - 1)
      group = parent
    }
  }
  return [...result, ...groups.filter((group) => !result.has(group))]
}

// ---------------------------------------------------------------------------------------------

/**
 * Text on the line where an item ends (`@book{…} % note`) becomes that item's `after`. When
 * sorting, text at the top of the file that a blank line separates from the first entry is split
 * off as `pinned`.
 */
function placeText(items, sorting) {
  const result = []
  for (const item of items) {
    const previous = result.at(-1)
    if (item.kind !== 'text') {
      result.push(item)
      continue
    }
    let raw = item.raw
    if (previous) {
      const end = raw.indexOf('\n')
      previous.after = (end < 0 ? raw : raw.slice(0, end)).trim()
      raw = end < 0 ? '' : raw.slice(end)
    } else if (sorting) {
      const lines = raw.split('\n')
      let blank = lines.length - 2
      while (blank >= 0 && lines[blank].trim()) blank -= 1
      if (blank > 0) {
        result.push({ kind: 'text', raw: lines.slice(0, blank + 1).join('\n'), pinned: true })
        raw = lines.slice(blank + 1).join('\n')
      }
    }
    if (raw.trim()) result.push({ kind: 'text', raw })
  }
  return result
}

/** Formats .bib text. Throws BibParseError when the text cannot be parsed. */
export function formatBibtex(text, options = DEFAULTS) {
  options = { ...DEFAULTS, ...options }
  const newline = text.includes('\r\n') ? '\r\n' : '\n'
  const source = text.replace(/\r\n?/g, '\n').replace(/^\uFEFF/, '')
  const bom = text.startsWith('\uFEFF') ? '\uFEFF' : ''
  const sorting = options.sortBy.length > 0
  const items = placeText(parseBibtex(source), sorting)

  // Each entry carries the free text and @comments just before it, so sorting moves them along.
  let groups = []
  let pending = []
  const head = []
  // The first entry with a key is the one BibTeX and Biber use, so later ones are the duplicates.
  // Keys that differ in case are different entries to Biber.
  const seen = new Set()
  for (const item of items) {
    if (item.kind === 'entry') {
      groups.push({ entry: item, before: pending, duplicate: Boolean(item.key) && seen.has(item.key) })
      seen.add(item.key)
      pending = []
    } else if (sorting && (item.pinned || (item.kind === 'raw' && item.type.toLowerCase() !== 'comment'))) {
      // @string and @preamble must stay before the entries that use them.
      head.push(...pending, item)
      pending = []
    } else {
      pending.push(item)
    }
  }
  if (sorting) {
    const compare = compareBy(options.sortBy)
    // Entries that repeat a key stay behind the first one, so the same one keeps being used.
    const byKey = new Map()
    for (const group of groups) {
      const key = group.entry.key.toLowerCase() || group
      byKey.set(key, [...(byKey.get(key) ?? []), group])
    }
    const first = [...byKey.values()].map(([group]) => group).sort((a, b) => compare(a.entry, b.entry))
    groups = parentsAfterChildren(first).flatMap((group) => byKey.get(group.entry.key.toLowerCase() || group))
  }

  let result = ''
  let separator = ''
  const add = (item, block) => {
    result += separator + block + (item.after ? ` ${item.after}` : '')
    separator = '\n\n'
  }
  const addItem = (item) => add(item, item.kind === 'text' ? item.raw.trimEnd().replace(/^\s*\n/, '') : item.raw.trim())
  for (const item of head) addItem(item)
  for (const { entry, before, duplicate } of groups) {
    for (const item of before) addItem(item)
    // A comment directly above an entry stays there, which also ties it to the entry when sorting.
    const above = before.at(-1)
    if (above?.kind === 'text' && !/\n[ \t]*\n[ \t]*$/.test(above.raw)) separator = '\n'
    const printed = printEntry(entry, options)
    // BibTeX still reads an @ inside @comment{…}, so the entry goes in without its own, and one
    // with another @ in it cannot be commented out.
    const comment = options.duplicates === 'comment' && duplicate && !printed.includes('@', 1)
    add(entry, comment ? `@comment{${printed.slice(1)}}` : printed)
  }
  for (const item of pending) addItem(item)
  return bom + (result ? result + '\n' : '').replace(/\n/g, newline)
}
