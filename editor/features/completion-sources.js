// Completion logic for the LaTeX Review editor, free of CodeMirror so it can be tested in Node.
// `complete(before, after, data, extra)` finds what the cursor is completing in the current line
// and returns `{ from, to, options, filter }` with offsets relative to the start of `before`.
// Options are plain objects; `snippet` marks a CodeMirror snippet template.

const CITE = /\\([a-zA-Z]*cite[a-zA-Z]*|nocite|bibentry)\*?(?:\[[^\]]*\]){0,2}\{([^{}]*)$/i
const REF = /\\([a-zA-Z]*ref|[cC]ref(?:range)?|labelc(?:page)?ref)\*?(?:\[[^\]]*\])?\{([^{}]*)$/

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

function citeOptions(data, query, taken) {
  const fields = data?.settings?.citationFields ?? ['author', 'year', 'title']
  const tokens = fold(query).split(/\s+/).filter(Boolean)
  const scored = []
  // biblatex sources often have `date` instead of `year`.
  const field = (entry, name) => entry.fields[name] ?? (name === 'year' ? entry.fields.date?.slice(0, 4) : undefined)
  for (const [order, entry] of (data?.bib ?? []).entries()) {
    if (taken.has(entry.key)) continue
    const key = fold(entry.key)
    const values = fields.map((name) => fold(field(entry, name)))
    let score = 0
    for (const token of tokens) {
      const points = key.startsWith(token) ? 3 : key.includes(token) ? 2 : values.some((value) => value.includes(token)) ? 1 : 0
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

/** Splits a comma list argument: completion replaces only the item under the cursor. */
function lastItem(argument, end) {
  const comma = argument.lastIndexOf(',')
  const item = argument.slice(comma + 1)
  const lead = item.length - item.trimStart().length
  return { from: end - item.length + lead, query: item.trimStart() }
}

export function complete(before, after, data, extra = {}) {
  const cite = CITE.exec(before)
  if (cite) {
    const { from, query } = lastItem(cite[2], before.length)
    const taken = new Set(cite[2].split(',').slice(0, -1).map((key) => key.trim()))
    // Every typed word must match the key or a configured field, so do our own filtering.
    return { from, to: before.length, options: citeOptions(data, query, taken), filter: false }
  }
  const ref = REF.exec(before)
  if (ref && ref[1] !== 'href') {
    const { from } = lastItem(ref[2], before.length)
    return { from, to: before.length, options: refOptions(data, extra) }
  }
  return null
}
