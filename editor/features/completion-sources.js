// Completion logic for the LaTeX Review editor, free of CodeMirror so it can be tested in Node.
// `complete(before, after, data, extra)` finds what the cursor is completing in the current line
// and returns `{ from, to, options, filter }` with offsets relative to the start of `before`.
// Options are plain objects; `snippet` marks a CodeMirror snippet template.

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

/** Splits a comma list argument: completion replaces only the item under the cursor. */
function lastItem(argument, end) {
  const comma = argument.lastIndexOf(',')
  const item = argument.slice(comma + 1)
  const lead = item.length - item.trimStart().length
  return { from: end - item.length + lead, query: item.trimStart() }
}

export function complete(before, after, data, extra = {}) {
  const ref = REF.exec(before)
  if (ref && ref[1] !== 'href') {
    const { from } = lastItem(ref[2], before.length)
    return { from, to: before.length, options: refOptions(data, extra) }
  }
  return null
}
