// Turns a project index (worker/project-index.mjs) into a flat outline in document order:
// sections with their depth, and figures and tables under them. Numbers come from the index
// (filled from the last build's .aux).
// Own copy: the shared index interface exports only indexProject.
const SECTION_LEVELS = { part: 0, chapter: 1, section: 2, subsection: 3, subsubsection: 4, paragraph: 5, subparagraph: 6 }

function levelOf(level) {
  if (typeof level === 'number') return level
  return SECTION_LEVELS[level] ?? 2
}

/**
 * A comparable position for (file, line) in the whole document. With `index.includes`
 * ([{ file, line, target }], from the minimal index) a file's lines sort where it is included;
 * without it, files sort in the order the index lists them.
 */
export function documentOrder(index) {
  const rank = new Map(index.files.map(({ path }, i) => [path, i]))
  const parents = new Map()
  for (const include of index.includes ?? []) {
    if (!parents.has(include.target)) parents.set(include.target, include)
  }
  const cache = new Map()
  function prefix(file, depth = 0) {
    if (cache.has(file)) return cache.get(file)
    const parent = parents.get(file)
    const key = parent && depth < 64 ? [...prefix(parent.file, depth + 1), parent.line] : [rank.get(file) ?? rank.size]
    cache.set(file, key)
    return key
  }
  return (file, line) => [...prefix(file), line]
}

function compareKeys(a, b) {
  for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) return a[i] - b[i]
  return a.length - b.length
}

/**
 * @param {object} index  ProjectIndex
 * @param {{ floats?: boolean }} options
 */
export function buildOutline(index, { floats = true } = {}) {
  const order = documentOrder(index)
  const labelsByFile = new Map()
  for (const label of index.labels) {
    if (!labelsByFile.has(label.file)) labelsByFile.set(label.file, [])
    labelsByFile.get(label.file).push(label)
  }
  const items = index.sections.map((section) => {
    const level = levelOf(section.level)
    // A \label on the heading line or the next one names the section.
    const label = labelsByFile.get(section.file)?.find((item) => item.line >= section.line && item.line <= section.line + 1)
    return {
      kind: 'section', level, title: section.title || '(untitled)', starred: Boolean(section.starred),
      number: section.number ?? null, label: label?.name ?? null, file: section.file, line: section.line
    }
  })
  if (floats) {
    for (const float of index.floats) {
      items.push({
        kind: float.kind, level: null, title: float.caption || '', starred: false,
        number: float.number ?? null, label: float.label ?? null, file: float.file, line: float.line
      })
    }
  }
  for (const item of items) item.key = order(item.file, item.line)
  items.sort((a, b) => compareKeys(a.key, b.key))
  const stack = []
  return items.map(({ key, ...item }) => {
    if (item.kind === 'section') {
      while (stack.length && stack.at(-1) >= item.level) stack.pop()
      item.depth = stack.length
      stack.push(item.level)
    } else {
      item.depth = stack.length
    }
    if (item.number == null) delete item.number
    if (item.label == null) delete item.label
    if (!item.starred) delete item.starred
    return item
  })
}

/** The outline item whose range holds (file, line): the last heading at or before it. */
export function currentItem(outline, file, line) {
  let found = -1
  for (let i = 0; i < outline.length; i++) {
    const item = outline[i]
    if (item.kind !== 'section') continue
    if (item.file === file && item.line <= line) found = i
  }
  return found
}
