// Which warnings and badboxes the build log lists, from the log… settings. Errors are always
// listed: hiding one would hide why a build failed.

const PATTERNS = [
  ['latex', 'logLatexExclude', 'LaTeX'],
  ['bibtex', 'logBibtexExclude', 'BibTeX'],
  ['biber', 'logBiberExclude', 'Biber']
]

const BADBOXES = {
  both: () => true,
  overfull: (message) => /^Overfull/.test(message),
  underfull: (message) => /^Underfull/.test(message),
  none: () => false
}

/**
 * @param {Record<string, unknown>} [settings]
 * @returns {{ keep: (issue: { severity: string, message: string, source?: string }) => boolean,
 *   problems: { severity: 'warning', file: null, line: null, message: string }[] }}
 */
export function issueFilter(settings = {}) {
  const problems = []
  const patterns = {}
  for (const [tool, key, name] of PATTERNS) {
    const value = typeof settings[key] === 'string' ? settings[key].trim() : ''
    if (!value) continue
    try {
      patterns[tool] = new RegExp(value)
    } catch (error) {
      problems.push({
        severity: 'warning', file: null, line: null,
        message: `Log exclusion pattern for ${name} is not a valid regular expression and was ignored: ${error.message}`
      })
    }
  }
  const badbox = BADBOXES[settings.logBadboxes] ?? BADBOXES.both
  const keep = (issue) => {
    if (issue.severity === 'error') return true
    if (issue.severity === 'badbox' && !badbox(issue.message)) return false
    const pattern = patterns[issue.source ?? 'latex']
    return !pattern || !pattern.test(issue.message)
  }
  return { keep, problems }
}
