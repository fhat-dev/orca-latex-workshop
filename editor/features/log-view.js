// Build log helpers for the LaTeX Review editor: diagnostic labels and which locations open.

const TOOLS = { bibtex: 'BibTeX', biber: 'Biber' }

/** `Error`, or `BibTeX warning` for a diagnostic from a bibliography tool. */
export function issueLabel({ severity, source }) {
  const tool = TOOLS[source]
  return tool ? `${tool} ${severity}` : severity.charAt(0).toUpperCase() + severity.slice(1)
}

/** True for a relative, in-worktree .tex or .bib path the worker can open. */
export function openableLocation(target, line) {
  return Number.isSafeInteger(line) && line > 0 && typeof target === 'string' &&
    /^[^/\\]/.test(target) && !/^[A-Za-z]:/.test(target) &&
    !target.split(/[/\\]/).includes('..') && /\.(?:tex|bib)$/i.test(target)
}

// Raw TeX log highlighting. LaTeX Workshop's log grammar covers its own output channel, not
// TeX logs, so these line patterns follow the TeX log parser in worker/logparse.mjs.
const LINE_KINDS = [
  ['error', /^! |^.*?\.(?:tex|ltx|sty|cls|bib|bbl|dtx|clo|def|cfg|fd):\d+: |^No pages of output\./i],
  ['context', /^l\.\d+/],
  ['warning', /^(?:(?:LaTeX|Package|Class)\b.*?Warning|LaTeX Font Warning|pdfTeX warning)/],
  ['badbox', /^(?:Overfull|Underfull) \\[hv]box/],
  ['info', /^(?:Output written on|Transcript written on|(?:LaTeX|Package|Class)\b.*?Info:)/]
]

/** One kind per line: error, context, warning, badbox, info or plain. */
export function classifyLogLines(text) {
  const lines = text.split(/\r?\n/)
  const kinds = []
  let previous = 'plain'
  for (const line of lines) {
    let kind = LINE_KINDS.find(([, pattern]) => pattern.test(line))?.[0] ?? 'plain'
    if (kind === 'plain' && line.trim()) {
      // Warnings continue on lines indented or starting with `(package)`; TeX prints the rest
      // of an error's source line indented below `l.12`.
      if (previous === 'warning' && /^(?:\s|\([^)]*\))/.test(line)) kind = 'warning'
      else if (previous === 'context' && /^\s/.test(line)) kind = 'context'
    }
    kinds.push(kind)
    previous = kind
  }
  return { lines, kinds }
}

/** Shows `text` in `element` with one span per run of highlighted lines (text only, no HTML). */
export function renderLog(element, text) {
  const { lines, kinds } = classifyLogLines(text)
  const nodes = []
  for (let i = 0; i < lines.length;) {
    let end = i + 1
    while (end < lines.length && kinds[end] === kinds[i]) end += 1
    const chunk = lines.slice(i, end).join('\n') + (end < lines.length ? '\n' : '')
    if (kinds[i] === 'plain') nodes.push(document.createTextNode(chunk))
    else {
      const span = document.createElement('span')
      span.className = 'log-' + kinds[i]
      span.textContent = chunk
      nodes.push(span)
    }
    i = end
  }
  element.replaceChildren(...nodes)
}
