// Completion logic for the LaTeX Review editor, free of CodeMirror so it can be tested in Node.
// `complete(before, after, data, extra)` finds what the cursor is completing in the current line
// and returns `{ from, to, options, filter, extend }` with offsets relative to the start of
// `before`. `to` is always the cursor, since CodeMirror filters on the text from `from` to `to`;
// `extend` is how many characters after the cursor an accepted option also replaces, unless the
// option has its own `extend`. Text after the cursor that is not part of the name or argument being
// completed is never replaced.
// Options are plain objects; `snippet` marks a CodeMirror snippet template.
import { beginHasEnd } from './latex-structure.js'
import { AT_SHORTCUTS, CLASS_PACKAGES, CLASSES, COMMANDS, ENVIRONMENTS, PACKAGE_IMPLIES, PACKAGES } from './latex-data.js'

const CITE = /\\(?!(?:set)?citestyle|citereset)([a-zA-Z]*cite[a-zA-Z]*|nocite|bibentry)\*?(?:\[[^\]]*\]){0,2}\{([^{}]*)$/i
const PATH = /\\(input|include|subfile|includeonly|includestandalone|includegraphics|includepdf|bibliography|addbibresource|addglobalbib)\*?(?:\[[^\]]*\])?\{([^{}]*)$/
const PATH_KINDS = {
  input: 'tex', include: 'tex', subfile: 'tex', includeonly: 'tex', includestandalone: 'tex',
  includegraphics: 'image', includepdf: 'pdf', bibliography: 'bib', addbibresource: 'bib', addglobalbib: 'bib'
}
const EXTENSIONS = {
  tex: /\.tex$/i, image: /\.(?:pdf|png|jpe?g|eps|svg)$/i, pdf: /\.pdf$/i, bib: /\.bib$/i
}
// Commands that take a comma list, and those where TeX adds the extension itself.
const LISTS = new Set(['includeonly', 'bibliography'])
const DROP_EXTENSION = new Set(['input', 'include', 'subfile', 'includeonly', 'includestandalone', 'bibliography'])
const ENVIRONMENT = /\\(begin|end)\s*\{([a-zA-Z*@]*)$/
// A backslash that is not itself escaped (`\\\\` is a line break), then the command's letters.
const COMMAND = /(?<!\\)(?:\\\\)*\\([a-zA-Z@]*\*?)$/
// `@` not inside a word or an e-mail address, and not `\@`.
const AT = /(?<![\\@a-zA-Z0-9])@([^\s@]{0,3}|@)$/
const CLOSERS = { '(': ')', '[': ']', '{': '}' }
const GLOSSARY = /\\([gG]ls(?:pl|text|plural|first|desc|symbol|name|disp|link)?|GLS(?:pl)?|[aA]cr(?:short|long|full)(?:pl)?|[aA]c[sflp]?p?)\*?(?:\[[^\]]*\])?\{([^{}]*)$/
const PACKAGE = /\\(usepackage|RequirePackage|documentclass)(?:\[[^\]]*\])?\{([^{}]*)$/
const REF = /\\([a-zA-Z]*ref|[cC](?:page)?refrange(?:\*?\{[^{}]*\})?|labelc(?:page)?ref)\*?(?:\[[^\]]*\])?\{([^{}]*)$/

/** Labels defined in unsaved editor text, so a label typed a moment ago can be referenced. */
export function bufferLabels(text) {
  const found = new Set()
  if (text.length > 2_000_000) return found
  for (const match of text.matchAll(/\\label\s*\{([^{}#\s]+)\}/g)) found.add(match[1])
  return found
}

const NUMBER_WORDS = {
  equation: (n) => `(${n})`, figure: (n) => `Figure ${n}`, table: (n) => `Table ${n}`,
  chapter: (n) => `Chapter ${n}`, section: (n) => `Section ${n}`, subsection: (n) => `Section ${n}`,
  subsubsection: (n) => `Section ${n}`, appendix: (n) => `Appendix ${n}`, item: (n) => `Item ${n}`,
  theorem: (n) => `Theorem ${n}`, lemma: (n) => `Lemma ${n}`, part: (n) => `Part ${n}`
}

/** `(2.1)`, `Figure 3` or the bare number, followed by the page when known. */
export function describeNumber({ number, type, page }) {
  if (!number) return ''
  const text = (Object.hasOwn(NUMBER_WORDS, type ?? '') ? NUMBER_WORDS[type] : (n) => n)(number)
  return page ? `${text} · p. ${page}` : text
}

function refOptions(data, extra) {
  const options = []
  const seen = new Set()
  for (const label of data?.labels ?? []) {
    if (seen.has(label.name)) continue
    seen.add(label.name)
    options.push({
      label: label.name, type: 'variable', detail: describeNumber(label),
      info: [label.context, `${label.file}:${label.line}`].filter(Boolean).join('\n')
    })
  }
  for (const name of extra.bufferLabels?.() ?? []) {
    if (!seen.has(name)) options.push({ label: name, type: 'variable', detail: 'unsaved' })
  }
  return options
}

/** Lower case, without accents or TeX accent commands, for searching. */
export function fold(value) {
  return String(value ?? '')
    .replace(/\\[^a-zA-Z\s]|\\[a-zA-Z]+\s*|[{}]/g, '')
    .normalize('NFD').replace(/\p{M}/gu, '')
    .toLowerCase()
}

/** `Knuth`, `Knuth and Lamport` or `Knuth et al.` from a BibTeX author list. */
export function shortAuthors(authors) {
  const names = String(authors ?? '').split(/\s+and\s+/).map((name) => name.trim()).filter(Boolean)
  const last = (name) => (name.includes(',') ? name.split(',')[0] : name.split(/\s+/).at(-1))
    .replace(/\\[^a-zA-Z\s]|\\[a-zA-Z]+\s*|[{}]/g, '').trim()
  if (!names.length) return ''
  if (names.length === 1) return last(names[0])
  if (names.length === 2) return `${last(names[0])} and ${last(names[1])}`
  return `${last(names[0])} et al.`
}

// Folding every field of a large bibliography on each keystroke is slow, and an entry never changes:
// a new index has new entry objects.
const foldedEntries = new WeakMap()

function foldedEntry(entry, fields, field) {
  const wanted = fields.join()
  let folded = foldedEntries.get(entry)
  if (folded?.wanted !== wanted) {
    // Search words hold no spaces, so none can match across two fields.
    folded = { wanted, key: fold(entry.key), text: fields.map((name) => fold(field(entry, name))).join('\n') }
    foldedEntries.set(entry, folded)
  }
  return folded
}

function citeOptions(data, query, taken) {
  const fields = data?.settings?.citationFields ?? ['author', 'year', 'title']
  const tokens = fold(query).split(/\s+/).filter(Boolean)
  const scored = []
  // biblatex sources often have `date` instead of `year`.
  const field = (entry, name) => entry.fields[name] ?? (name === 'year' ? entry.fields.date?.slice(0, 4) : undefined)
  for (const [order, entry] of (data?.bib ?? []).entries()) {
    if (taken.has(entry.key)) continue
    const { key, text } = foldedEntry(entry, fields, field)
    let score = 0
    for (const token of tokens) {
      const points = key.startsWith(token) ? 3 : key.includes(token) ? 2 : text.includes(token) ? 1 : 0
      if (!points) {
        score = -1
        break
      }
      score += points
    }
    if (score >= 0) scored.push({ entry, score, order })
  }
  scored.sort((a, b) => b.score - a.score || a.order - b.order)
  return scored.slice(0, 200).map(({ entry }) => {
    const author = entry.fields.author ?? entry.fields.editor
    const shown = fields.filter((name) => field(entry, name))
    return {
      label: entry.key, type: 'text',
      detail: [shortAuthors(author), field(entry, 'year')].filter(Boolean).join(' '),
      info: [`@${entry.type}`, ...shown.map((name) => `${name}: ${field(entry, name)}`)].join('\n')
    }
  })
}

/** `to` relative to the folder `from`, both relative to the worktree with `/` separators. */
export function relativePath(from, to) {
  const source = from === '.' || !from ? [] : from.split('/')
  const target = to.split('/')
  let common = 0
  while (common < source.length && common < target.length - 1 && source[common] === target[common]) common += 1
  return [...source.slice(common).map(() => '..'), ...target.slice(common)].join('/')
}

function pathOptions(data, command) {
  const kind = PATH_KINDS[command]
  const rootDir = data?.rootDir ?? '.'
  const seen = new Set()
  const options = []
  const add = (label, file) => {
    if (seen.has(label)) return
    seen.add(label)
    options.push({ label, type: 'text', detail: file === label ? undefined : file })
  }
  for (const file of data?.paths ?? []) {
    if (!EXTENSIONS[kind].test(file) || (kind === 'tex' && file === data.rootFile)) continue
    let label = relativePath(rootDir, file)
    if (DROP_EXTENSION.has(command)) label = label.replace(/\.(?:tex|bib)$/i, '')
    add(label, file)
    if (kind !== 'image') continue
    // \graphicspath folders let a figure be named without its folder.
    for (const folder of data.graphicsPaths ?? []) {
      const prefix = folder.replace(/^\.\//, '').replace(/\/?$/, '/')
      if (label.startsWith(prefix)) add(label.slice(prefix.length), file)
    }
  }
  return options
}

/**
 * A test for a data entry's package list: true when one of them is loaded. Without an index every
 * entry is offered, since nothing is known about the document.
 */
export function packageFilter(data) {
  if (!data?.packages) return () => true
  const loaded = new Set()
  const add = (name) => {
    if (loaded.has(name)) return
    loaded.add(name)
    for (const implied of PACKAGE_IMPLIES[name] ?? []) add(implied)
  }
  for (const name of data.packages) add(name)
  for (const name of CLASS_PACKAGES[data.documentClass] ?? []) add(name)
  return (packages) => !packages || packages.split('|').some((name) => loaded.has(name))
}

/** The innermost environment opened before the cursor and not yet closed. */
export function openEnvironment(text) {
  const stack = []
  const clean = text.replace(/(^|[^\\])%.*$/gm, '$1')
  for (const match of clean.matchAll(/\\(begin|end)\s*\{([^{}]+)\}/g)) {
    if (match[1] === 'begin') stack.push(match[2])
    else {
      const at = stack.lastIndexOf(match[2])
      if (at >= 0) stack.length = at
    }
  }
  return stack.at(-1) ?? null
}

function environmentOptions(data, command, closing, extra) {
  const available = packageFilter(data)
  const options = []
  const seen = new Set()
  const tail = closing ? '' : '}'
  if (command === 'end') {
    const open = openEnvironment(extra.textBefore?.() ?? '')
    if (open) {
      seen.add(open)
      options.push({ label: open, type: 'type', detail: 'open', apply: open + tail, boost: 99 })
    }
  }
  const add = (name, args, body, detail) => {
    if (seen.has(name)) return
    seen.add(name)
    if (command === 'end') {
      options.push({ label: name, type: 'type', detail, apply: name + tail })
      return
    }
    options.push({
      label: name, type: 'type', detail,
      snippet: name + '}' + args + '\n\t' + (body || '${}') + '\n\\end{' + name + '}'
    })
  }
  for (const env of data?.environments ?? []) add(env.name, '{${}}'.repeat(env.mandatory ?? 0), '', 'defined in project')
  for (const [name, args, body, packages] of ENVIRONMENTS) {
    if (available(packages)) add(name, args, body, packages?.split('|')[0])
  }
  return options
}

function commandOptions(data) {
  const available = packageFilter(data)
  const seen = new Set()
  const options = []
  for (const macro of data?.macros ?? []) {
    if (seen.has(macro.name)) continue
    seen.add(macro.name)
    const mandatory = macro.mandatory ?? macro.args ?? 0
    options.push({
      label: '\\' + macro.name, type: 'function', detail: 'defined in project',
      info: macro.definition || undefined,
      ...(mandatory ? { snippet: '\\' + macro.name + '{${}}'.repeat(mandatory) } : {})
    })
  }
  for (const { name, args, packages, restart } of COMMANDS) {
    if (seen.has(name) || !available(packages)) continue
    seen.add(name)
    options.push({
      label: '\\' + name, type: args ? 'function' : 'keyword', detail: packages?.split('|')[0],
      ...(args ? { snippet: '\\' + name + args } : {}), ...(restart ? { restart: true } : {})
    })
  }
  return options
}

/** The `@` shortcuts in effect: the defaults with the custom JSON object's entries on top. */
export function atShortcuts(custom) {
  const shortcuts = { ...AT_SHORTCUTS }
  if (!custom?.trim()) return shortcuts
  try {
    const parsed = JSON.parse(custom)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('expected an object')
    for (const [key, value] of Object.entries(parsed)) {
      const name = key.replace(/^@/, '')
      if (!name || /\s/.test(name)) continue
      if (value === null || value === '') delete shortcuts[name]
      else if (typeof value === 'string') shortcuts[name] = value
    }
  } catch (error) {
    console.warn('Ignoring the custom @ shortcuts setting:', error.message)
  }
  return shortcuts
}

const shortcutCache = { custom: undefined, shortcuts: null }

/** `text`, with a space when a command name at its end would run into a letter that follows. */
function separated(text, after) {
  return /\\[a-zA-Z]+$/.test(text) && /^[a-zA-Z]/.test(after) ? text + ' ' : text
}

/** Fits command options to the text after the cursor: `typed` is the name so far, without its `\`. */
function fitCommands(options, typed, after) {
  // Inside a name such as \sec|tion, replace the rest too. In `\al|x` the `x` is separate text.
  const rest = typed.endsWith('*') ? '' : /^[a-zA-Z]*/.exec(after)[0]
  const whole = '\\' + typed + rest
  const known = rest !== '' && options.some(({ label }) => label === whole)
  const hasArgument = /^\*?(?:\[|\s*\{)/
  const editing = hasArgument.test(after.slice(rest.length))
  const extend = known ? rest.length : 0
  if (!rest && !editing && after[0] !== '*') return { extend, options }
  return {
    extend,
    options: options.map((option) => {
      const { label, snippet, restart, ...plain } = option
      let taken = known || (typed && editing && label.startsWith(whole)) ? rest.length : 0
      if (label.endsWith('*') && taken === rest.length && after[taken] === '*') taken += 1
      const following = after.slice(taken)
      const own = taken === extend ? {} : { extend: taken }
      // The command already has its arguments: insert only the name.
      if (hasArgument.test(following)) return { label, ...plain, ...own }
      const text = separated(snippet ?? label, following)
      if (text === (snippet ?? label)) return { ...option, ...own }
      return snippet ? { ...option, ...own, snippet: text } : { ...option, ...own, apply: text }
    })
  }
}

/**
 * Fits the options for an argument to the rest of the item after the cursor, up to its `,` or `}`.
 * In a comma list, a space after the cursor starts the next item, unless the whole is a known name.
 */
function fitArgument(options, typed, after, list) {
  const item = /^([^{},\\%#]*)[,}]/.exec(after)?.[1].trimEnd()
  if (!item) return { extend: 0, options }
  const word = /^\S*/.exec(item)[0]
  if (!list || word === item || options.some(({ label }) => label === typed + item)) return { extend: item.length, options }
  return { extend: word.length, options: options.map((option) => ({ ...option, apply: option.label + ',' })) }
}

function atOptions(data, query, after) {
  if (shortcutCache.custom !== data.settings.atShortcutsCustom) {
    shortcutCache.custom = data.settings.atShortcutsCustom
    shortcutCache.shortcuts = atShortcuts(shortcutCache.custom)
  }
  return Object.entries(shortcutCache.shortcuts)
    .filter(([key]) => key.startsWith(query))
    .map(([key, template]) => ({
      label: '@' + key, type: 'constant',
      detail: template.replace(/\$\{[^}]*\}/g, '').replace(/\\([{}])/g, '$1'),
      snippet: separated(template, after)
    }))
}

/** Splits a comma list argument: completion replaces only the item under the cursor. */
function lastItem(argument, end) {
  const comma = argument.lastIndexOf(',')
  const item = argument.slice(comma + 1)
  const lead = item.length - item.trimStart().length
  return { from: end - item.length + lead, query: item.trimStart() }
}

/**
 * True when the cursor is inside a `%` comment: a `%` not escaped by an odd run of backslashes, nor
 * in a URL or `\verb`.
 */
export function inComment(before) {
  before = before.replace(/\\(?:url|path|nolinkurl|href)\s*\{[^{}]*\}?|\\verb\*?([^\sA-Za-z*]).*?(?:\1|$)/g, (raw, _, at) =>
    /(?:^|[^\\])(?:\\\\)*%/.test(before.slice(0, at)) ? raw : '')
  return /(?:^|[^\\])(?:\\\\)*%/.test(before)
}

export function complete(before, after, data, extra = {}) {
  const at = data?.settings?.atShortcuts ? AT.exec(before) : null
  // `@%` is a shortcut, not the start of a comment.
  if (inComment(at ? before.slice(0, at.index) : before)) return null
  const cite = CITE.exec(before)
  if (cite) {
    const { from, query } = lastItem(cite[2], before.length)
    const taken = new Set(cite[2].split(',').slice(0, -1).map((key) => key.trim()))
    // Every typed word must match the key or a configured field, so do our own filtering.
    return { from, to: before.length, filter: false, ...fitArgument(citeOptions(data, query, taken), query, after, true) }
  }
  const environment = ENVIRONMENT.exec(before)
  if (environment) {
    const [matched, command, typed] = environment
    const from = before.length - typed.length
    const rest = /^([a-zA-Z*@]*)\}/.exec(after)
    const nameLength = rest?.[1].length ?? 0
    const following = after.slice(rest?.[0].length ?? 0)
    // Editing the name of an existing \begin{…}, or several names at once: insert only the name.
    const existing = extra.nameOnly || (command === 'begin' && (following.trim() !== '' ||
      (extra.around && beginHasEnd(extra.around().before.slice(0, -matched.length), following + extra.around().after.slice(after.length)))))
    if (existing) {
      const options = environmentOptions(data, 'end', true, command === 'end' ? extra : {})
        .map(({ label, type, detail, boost }) => ({ label, type, detail, ...(boost ? { boost } : {}) }))
      return { from, to: before.length, extend: nameLength, options }
    }
    return {
      from,
      to: before.length,
      extend: rest?.[0].length ?? 0,
      options: environmentOptions(data, command, false, extra)
    }
  }
  const file = PATH.exec(before)
  if (file) {
    const list = LISTS.has(file[1])
    const { from, query } = list ? lastItem(file[2], before.length) : { from: before.length - file[2].length, query: file[2] }
    return { from, to: before.length, ...fitArgument(pathOptions(data, file[1]), query, after, list) }
  }
  const command = COMMAND.exec(before)
  if (command) {
    return { from: before.length - command[1].length - 1, to: before.length, ...fitCommands(commandOptions(data), command[1], after) }
  }
  if (at) {
    const query = at[1]
    const closer = CLOSERS[query.at(-1)]
    return {
      from: before.length - query.length - 1, to: before.length, filter: false,
      extend: closer && after.startsWith(closer) ? 1 : 0, options: atOptions(data, query, after)
    }
  }
  const glossary = GLOSSARY.exec(before)
  if (glossary) {
    const options = (data?.glossary ?? []).map(({ name, text, description }) => ({
      label: name, type: 'variable', detail: text === name ? undefined : text, info: description || undefined
    }))
    return { from: before.length - glossary[2].length, to: before.length, ...fitArgument(options, glossary[2], after, false) }
  }
  const pkg = PACKAGE.exec(before)
  if (pkg) {
    const names = pkg[1] === 'documentclass' ? CLASSES : [...new Set([...(data?.packages ?? []), ...PACKAGES])]
    const { from, query } = lastItem(pkg[2], before.length)
    const options = names.map((name) => ({ label: name, type: 'namespace' }))
    return { from, to: before.length, ...fitArgument(options, query, after, true) }
  }
  const ref = REF.exec(before)
  if (ref && ref[1] !== 'href') {
    const { from, query } = lastItem(ref[2], before.length)
    return { from, to: before.length, ...fitArgument(refOptions(data, extra), query, after, true) }
  }
  return null
}
