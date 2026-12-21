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
