// Turns BibTeX and Biber logs (.blg) into build diagnostics. The patterns follow LaTeX
// Workshop's bibtexlog.ts and biberlog.ts (James-Yu/LaTeX-Workshop @ f4a161f, MIT); entry
// keys are located by scanning the .bib files instead of LaTeX Workshop's citation index.
import { readFile } from 'node:fs/promises'
import path from 'node:path'

// For warnings only: an error is never left out.
const MAX_BIB_WARNINGS = 50

/**
 * @typedef {{ severity: 'error' | 'warning', file: string | null, line: number | null,
 *   message: string, key?: string, source: 'bibtex' | 'biber' }} BibIssue
 */

const NO_CITATIONS = /^I found no \\citation commands/

/** BibTeX's .blg. Files are returned as BibTeX names them (usually `refs.bib`). */
export function parseBibtexLog(text) {
  const lines = text.split(/\r?\n/)
  const issues = []
  const files = []
  const push = (severity, message, extra = {}) =>
    issues.push({ severity, file: null, line: null, message: message.trim(), source: 'bibtex', ...extra })
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    let match = /^Database file #\d+: (.+)$/.exec(line)
    if (match) {
      files.push(match[1].trim())
      continue
    }
    match = /^Warning--(.+)$/.exec(line)
    if (match) {
      const where = /^--line (\d+) of file (.+)$/.exec(lines[i + 1] ?? '')
      if (where) {
        push('warning', match[1], { file: where[2].trim(), line: Number(where[1]) })
        i += 1
        continue
      }
      const entry = /^(.+) in (\S+)\s*$/.exec(match[1])
      if (entry) push('warning', entry[1], { key: entry[2] })
      else push('warning', match[1])
      continue
    }
    match = /^(.*)---line (\d+) of file (.+)$/.exec(line)
    if (match) {
      // A macro error puts its message on the line before `---line N of file F`.
      const message = match[1].trim() || (lines[i - 1] ?? '').trim()
      push('error', message || 'BibTeX error', { file: match[3].trim(), line: Number(match[2]) })
      continue
    }
    match = /^(A bad cross reference---entry ".+?")$/.exec(line)
    if (match) {
      const next = lines[i + 1] ?? ''
      push('error', /^refers to entry/.test(next) ? `${match[1]} ${next.trim()}` : match[1])
      continue
    }
    match = /^(.*)---while reading file (.+)$/.exec(line)
    if (match) {
      // A document that cites nothing yet still gets its PDF.
      push(NO_CITATIONS.test(match[1]) ? 'warning' : 'error', `${match[1].trim()} (while reading ${match[2].trim()})`)
      continue
    }
    match = /^(I couldn't open .+)$/.exec(line)
    if (match) push('error', match[1])
  }
  return { issues, files }
}

/** Biber's .blg. Files are returned as Biber names its data sources. */
export function parseBiberLog(text) {
  const issues = []
  const files = []
  let current = null
  for (const raw of text.split(/\r?\n/)) {
    // Biber prefixes each line with `[ms] Module.pm:line> `.
    const line = raw.replace(/^\[\d+\]\s+[^>]*>\s*/, '')
    let match = /^INFO - Found BibTeX data source '(.*)'$/.exec(line)
    if (match) {
      current = match[1]
      files.push(current)
      continue
    }
    match = /^(ERROR|WARN) - (.*)$/.exec(line)
    if (!match) continue
    const severity = match[1] === 'ERROR' ? 'error' : 'warning'
    const message = match[2].trim()
    // Biber parses a converted temporary copy, so the reported path is not the user's file.
    const subsystem = /^BibTeX subsystem: .*?, line (\d+), (.*)$/.exec(message)
    if (subsystem) {
      issues.push({ severity, file: current, line: Number(subsystem[1]), message: subsystem[2], source: 'biber' })
      continue
    }
    const duplicate = /^Duplicate entry key '([^']+)' in file '([^']+)'/.exec(message)
    if (duplicate) {
      issues.push({ severity, file: duplicate[2], line: null, key: duplicate[1], message, source: 'biber' })
      continue
    }
    if (/^I didn't find a database entry for '/.test(message)) {
      issues.push({ severity, file: null, line: null, message, source: 'biber' })
      continue
    }
    const entry = /entry '([^']+)'/.exec(message)
    issues.push({ severity, file: null, line: null, message, source: 'biber', ...(entry ? { key: entry[1] } : {}) })
  }
  return { issues, files }
}

async function readText(file) {
  try {
    return await readFile(file, 'utf8')
  } catch {
    return null
  }
}

/** The first existing file for a name a bibliography tool reported, looked up in `dirs`. */
async function resolveBibFile(name, dirs) {
  const candidates = []
  const names = /\.bib$/i.test(name) ? [name] : [name, `${name}.bib`]
  for (const candidate of names) {
    if (path.isAbsolute(candidate)) candidates.push(candidate)
    else for (const dir of dirs) candidates.push(path.resolve(dir, candidate))
  }
  for (const candidate of candidates) {
    const text = await readText(candidate)
    if (text !== null) return { file: candidate, text }
  }
  return null
}

const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** 1-based line of `@type{key,` in a .bib text, or null. */
export function findEntryLine(text, key) {
  const pattern = new RegExp(`@\\s*[A-Za-z]+\\s*[{(]\\s*${escapeRegExp(key)}\\s*,`)
  const lines = text.split(/\r?\n/)
  for (let i = 0; i < lines.length; i += 1) if (pattern.test(lines[i])) return i + 1
  return null
}

/**
 * Diagnostics from `<outDir>/<base>.blg`, with .bib files resolved to absolute paths.
 * @param {{ outDir: string, base: string, dirs: string[], keep?: (issue: BibIssue) => boolean }} options
 * @returns {Promise<BibIssue[]>}
 */
export async function bibIssues({ outDir, base, dirs, keep = () => true }) {
  const text = await readText(path.join(outDir, `${base}.blg`))
  if (!text) return []
  const biber = /INFO - This is Biber/.test(text.slice(0, 2000))
  const { issues, files } = biber ? parseBiberLog(text) : parseBibtexLog(text)
  const searchDirs = [outDir, ...dirs]
  const resolved = new Map()
  const resolve = async (name) => {
    if (!resolved.has(name)) resolved.set(name, await resolveBibFile(name, searchDirs))
    return resolved.get(name)
  }
  const sources = []
  for (const name of files) {
    const found = await resolve(name)
    if (found) sources.push(found)
  }
  const result = []
  let warnings = 0
  for (const issue of issues) {
    if (issue.severity !== 'error' && warnings >= MAX_BIB_WARNINGS) continue
    let { file, line } = issue
    if (file) {
      const found = await resolve(file)
      if (found) {
        file = found.file
        if (!line && issue.key) line = findEntryLine(found.text, issue.key)
      } else {
        // Found by kpsewhich outside the document folders: a bare name would point at a
        // project file that does not exist, so keep the message without a location.
        file = null
      }
    } else if (issue.key) {
      for (const source of sources) {
        const at = findEntryLine(source.text, issue.key)
        if (at) {
          file = source.file
          line = at
          break
        }
      }
    }
    const { key: _key, ...rest } = issue
    const located = { ...rest, file, line: file ? line : null }
    if (located.severity !== 'error') {
      if (!keep(located)) continue
      warnings += 1
    }
    result.push(located)
  }
  return result
}

/**
 * Whether a BibTeX step's failing exit code hides no error: bibtex8 and bibtexu exit with 1 for
 * warnings, and every BibTeX calls a document without citations an error.
 */
export async function bibExitIsHarmless({ outDir, base, step }) {
  if (step.code <= 0 || step.tool === 'biber') return false
  const text = await readText(path.join(outDir, `${base}.blg`))
  if (!text) return false
  const { issues } = parseBibtexLog(text)
  return !issues.some(({ severity }) => severity === 'error') &&
    ((step.code === 1 && /^bibtex[8u]$/.test(step.tool)) || issues.some(({ message }) => NO_CITATIONS.test(message)))
}
