// ChkTeX: runs on the root file, which also checks every file it \input's, and turns its
// report into lint issues.
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { charColumn, findTool, projectPath, runTool } from './tools.mjs'

const SEP = '\x1f'
// chktex copies the format literally; a real newline ends each record.
export const CHKTEX_FORMAT = ['%f', '%l', '%c', '%d', '%k', '%n', '%m'].join(SEP) + '\n'

// Options a person may add. Everything else (output files, other input files, the report
// format) is dropped so the worker's own format always applies.
const VALUE_FLAGS = new Set(['-w', '-e', '-m', '-n', '-l', '-S', '--warnon', '--erroron', '--msgon', '--nowarn', '--localrc', '--set'])
const SWITCHES = /^(?:-[wemn](?:\d+|all)|-[xgI][01]?|-[rL]|--(?:warnon|erroron|msgon|nowarn|localrc|set)=.+|--(?:reset|nolinesupp)|--(?:wipeverb|globalrc|inputfiles)(?:=[01])?)$/

/** Splits the extra-arguments setting into words (simple quotes allowed) and keeps safe options. */
export function chktexArgs(setting = '') {
  const words = []
  const pattern = /"([^"]*)"|'([^']*)'|(\S+)/g
  for (const match of String(setting).matchAll(pattern)) words.push(match[1] ?? match[2] ?? match[3])
  const kept = []
  for (let i = 0; i < words.length; i += 1) {
    const word = words[i]
    if (VALUE_FLAGS.has(word) && i + 1 < words.length && !words[i + 1].startsWith('-')) {
      kept.push(word, words[i + 1])
      i += 1
    } else if (SWITCHES.test(word) || /^-l\S+$/.test(word) || /^-S\S+$/.test(word)) {
      kept.push(word)
    }
  }
  return kept
}

/**
 * Whether a chktexrc's CmdLine blocks hold only options a person may add. chktex runs them as
 * given, so a project's file could otherwise name an output file for it to overwrite.
 */
export function safeChktexrc(text) {
  const lines = text.replace(/^[ \t]*#.*$/gm, '')
  const blocks = [...lines.matchAll(/CmdLine\s*=?\s*\{([^}]*)\}/gi)]
  return blocks.length === (lines.match(/CmdLine/gi) ?? []).length && blocks.every(([, body]) => {
    const words = body.split(/\s+/).filter((word) => word && !/^-(?:q|v\d?|b0)$/.test(word))
    return !/["'!]/.test(body) && !words.some((word) => /^(?:-l|--localrc)/.test(word)) &&
      chktexArgs(words.join(' ')).length === words.length
  })
}

const SEVERITY = { Error: 'error', Warning: 'warning', Message: 'info' }

/**
 * Parses chktex output written with CHKTEX_FORMAT. `lineOf(file, line)` returns the source
 * line's text, used to turn chktex's byte columns into character columns.
 */
export function parseChktex(stdout, { workspace, cwd, lineOf = () => null }) {
  const issues = []
  for (const record of stdout.split('\n')) {
    const fields = record.replace(/\r$/, '').split(SEP)
    if (fields.length < 7) continue
    const [file, lineText, columnText, lengthText, kind, code] = fields
    const message = fields.slice(6).join(SEP).trim()
    const line = Number(lineText)
    if (!file || !Number.isSafeInteger(line) || line < 1 || !message) continue
    let column = Number(columnText)
    let length = Number(lengthText)
    const text = lineOf(path.resolve(cwd, file), line)
    if (text != null && Number.isSafeInteger(column) && column > 0) {
      const end = charColumn(text, column + (Number.isSafeInteger(length) ? length : 0))
      column = charColumn(text, column)
      length = Math.max(0, end - column)
    }
    issues.push({
      source: 'chktex',
      severity: SEVERITY[kind] ?? 'warning',
      file: projectPath(workspace, cwd, file),
      line,
      column: Number.isSafeInteger(column) && column > 0 ? column : null,
      length: Number.isSafeInteger(length) && length > 0 ? length : null,
      code: /^\d+$/.test(code) ? Number(code) : null,
      message
    })
  }
  return issues
}

/** Reads source lines lazily; one read per file. */
export function lineReader() {
  const files = new Map()
  return {
    async load(file) {
      if (!files.has(file)) files.set(file, await readFile(file, 'utf8').then((text) => text.split(/\r?\n/), () => null))
    },
    lineOf(file, line) {
      return files.get(file)?.[line - 1] ?? null
    }
  }
}

/** Lints `rootFile` (relative to `workspace`) and returns { issues, notes }. */
export async function runChktex({ workspace, rootFile, extraDir, args = '', signal }) {
  const tool = await findTool('chktex', extraDir)
  if (!tool.path) {
    return { issues: [], notes: ['ChkTeX is not installed. It comes with TeX Live and MiKTeX; check the Extra TeX bin folder setting.'] }
  }
  const root = path.resolve(workspace, rootFile)
  const cwd = path.dirname(root)
  const rc = await readFile(path.join(cwd, '.chktexrc'), 'latin1').catch(() => '')
  if (!safeChktexrc(rc)) {
    return { issues: [], notes: ['ChkTeX did not run: the CmdLine setting in .chktexrc has options the plugin does not allow.'] }
  }
  // With one column per tab, chktex's columns are byte offsets. `./` keeps a file name that starts
  // with - from being read as an option.
  const result = await runTool(tool.path, ['-q', ...chktexArgs(args), '-STabSize=1', '-f', CHKTEX_FORMAT, './' + path.basename(root)], {
    cwd, signal, env: { ...process.env, PATH: [...tool.dirs, process.env.PATH ?? ''].join(path.delimiter) }
  })
  if (signal?.aborted) return { issues: [], notes: [] }
  if (result.timedOut) return { issues: [], notes: ['ChkTeX took too long and was stopped.'] }
  const reader = lineReader()
  const files = new Set()
  for (const record of result.stdout.split('\n')) {
    const file = record.split(SEP)[0]
    if (file && record.includes(SEP)) files.add(path.resolve(cwd, file))
  }
  await Promise.all([...files].map((file) => reader.load(file)))
  const issues = parseChktex(result.stdout, { workspace, cwd, lineOf: reader.lineOf })
  const notes = []
  // Exit code 2 or 3 only says warnings or errors were found.
  if (!issues.length && result.code !== 0 && result.code !== 2 && result.code !== 3) {
    notes.push(`ChkTeX failed: ${(result.stderr.trim().split('\n').pop() || `exit code ${result.code}`).slice(0, 300)}`)
  }
  return { issues, notes }
}
