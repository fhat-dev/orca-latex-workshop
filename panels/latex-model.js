// Pure helpers for the LaTeX panel (panels/latex.jsx), kept apart so `node --test` can run them.

const number = (value) => Number(value).toLocaleString('en-US')
const plural = (count, word) => `${number(count)} ${word}${count === 1 ? '' : 's'}`

/** The build badge: its text and tone. */
export function buildBadge(build) {
  if (!build) return { label: 'No build', tone: 'neutral' }
  if (build.status === 'building') return { label: 'Compiling', tone: 'accent' }
  if (build.status === 'failed') return build.stopped ? { label: 'Build stopped', tone: 'neutral' } : { label: 'Build failed', tone: 'danger' }
  if (build.status === 'ready') {
    return build.errors || build.warnings
      ? { label: 'Compiled with warnings', tone: 'warning' }
      : { label: 'Compiled', tone: 'success' }
  }
  return { label: 'Ready to compile', tone: 'neutral' }
}

/** "Build 4 · 1.25 s · 2 errors, 1 warning", or null before the first build. */
export function buildSummary(build) {
  if (!build?.buildNumber) return null
  const parts = [`Build ${build.buildNumber}`]
  if (Number.isFinite(build.durationMs)) parts.push(`${(build.durationMs / 1000).toFixed(2)} s`)
  const problems = [
    build.errors && plural(build.errors, 'error'),
    build.warnings && plural(build.warnings, 'warning'),
    build.badboxes && `${number(build.badboxes)} bad box${build.badboxes === 1 ? '' : 'es'}`
  ].filter(Boolean)
  if (problems.length) parts.push(problems.join(', '))
  return parts.join(' · ')
}

/**
 * The .tex or .bib file and line a diagnostic opens, or null. Mirrors the build log in the editor: a
 * relative path without `..`, or the root when only a line is known.
 */
export function issueTarget(issue, root) {
  const file = issue.file || (issue.line ? root : null)
  if (!Number.isSafeInteger(issue.line) || issue.line < 1 || typeof file !== 'string') return null
  if (/^[/\\]/.test(file) || /^[A-Za-z]:/.test(file) || file.split(/[/\\]/).includes('..') || !/\.(?:tex|bib)$/i.test(file)) return null
  return { file, line: issue.line }
}

const ISSUE_ICONS = { error: 'error', warning: 'warning', badbox: 'info' }

/** A diagnostic as a list row. */
export function issueItem(issue, root, index) {
  const target = issueTarget(issue, root)
  const where = issue.file || (issue.line ? root : '')
  return {
    key: `${index}`,
    icon: ISSUE_ICONS[issue.severity] ?? 'info',
    title: issue.message || issue.severity,
    description: [issue.severity === 'badbox' ? 'bad box' : issue.severity, [where, issue.line].filter(Boolean).join(':')].filter(Boolean).join(' · '),
    target
  }
}

/** KeyValue rows for a word count, or a message when there is none. */
export function wordCountView(count) {
  if (!count) return { message: 'Choose Count words to count this document with texcount.' }
  if (count.missing) return { message: 'texcount was not found. Install it with your TeX distribution (TeX Live: tlmgr install texcount) or set Extra TeX bin folder.', tone: 'warning' }
  if (count.error) return { message: count.error, tone: 'warning' }
  return {
    title: count.scope === 'project' ? `${count.file} and its inputs` : count.file,
    items: [
      { label: 'Words', value: number(count.total) },
      { label: 'Text', value: number(count.text) },
      { label: 'Headers', value: number(count.headers) },
      { label: 'Captions and other', value: number(count.captions) },
      { label: 'Sections', value: number(count.headerCount) },
      { label: 'Floats', value: number(count.floats) },
      { label: 'Formulas', value: `${number(count.inlineMath)} inline, ${number(count.displayMath)} displayed` }
    ],
    notes: count.errors ?? []
  }
}
