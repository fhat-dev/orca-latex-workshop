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
 * @param {object} index  ProjectIndex
 * @param {{ floats?: boolean }} options
 */
export function buildOutline(index, { floats = true } = {}) {
  const items = index.sections.map((section) => {
    const level = levelOf(section.level)
    return {
      kind: 'section', level, title: section.title || '(untitled)', starred: Boolean(section.starred),
      number: section.number ?? null, label: section.label ?? null, file: section.file, line: section.line, order: section.order
    }
  })
  if (floats) {
    for (const float of index.floats) {
      items.push({
        kind: float.kind, level: null, title: float.caption || '', starred: false,
        number: float.number ?? null, label: float.label ?? null, file: float.file, line: float.line, order: float.order
      })
    }
  }
  items.sort((a, b) => a.order - b.order)
  const stack = []
  return items.map(({ order, ...item }) => {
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
