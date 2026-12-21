// Section 1 (build): `% !TEX options`, `% !BIB program` and `% !BIB options` magic comments.
// As in LaTeX Workshop (MIT, James-Yu/LaTeX-Workshop, src/compile/recipe.ts), only the comment
// block at the top of the main document counts. Options are split without a shell, and options
// that could turn shell escape back on, run programs or move Workshop's output are dropped.
import { readFile } from 'node:fs/promises'
import { splitCommand } from './external-build.mjs'

const TEX_OPTIONS = /^%\s*!\s*TEX\s+(?:TS-)?options\s*=\s*(.*)$/im
const BIB_PROGRAM = /^%\s*!\s*BIB\s+(?:TS-)?program\s*=\s*(\S*)\s*$/im
const BIB_OPTIONS = /^%\s*!\s*BIB\s+(?:TS-)?options\s*=\s*(.*)$/im

export const BIB_PROGRAMS = ['bibtex', 'bibtex8', 'bibtexu', 'upbibtex', 'pbibtex', 'biber']

// Option names, without leading dashes or a value. TeX options are allowed by name, because
// some engines' options run programs (XeTeX's -output-driver, LuaTeX's --lua).
const SAFE_TEX = new Set([
  'halt-on-error', '8bit', 'etex', 'src-specials', 'kpathsea-debug', 'enc', 'mltex', 'output-comment',
  'parse-first-line', 'no-parse-first-line', 'draftmode', 'nosocket', 'safer', 'utc', 'papersize', 'jobname'
])
const UNSAFE_BIB = new Set(['output-directory', 'input-directory', 'output-file', 'outfile', 'output-safechars', 'tool'])

/** The leading comment block of a document: LaTeX Workshop reads magic comments only there. */
export function header(text) {
  const lines = []
  for (const line of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    if (!line.startsWith('%') && line.trim()) break
    lines.push(line)
  }
  return lines.join('\n')
}

const optionName = (arg) => arg.replace(/^-{1,2}/, '').split('=')[0].toLowerCase()

/**
 * Keeps the options that are safe to pass and reports the others. An option without `=` takes the
 * next argument as its value when that does not start with a dash, so dropping an option also
 * drops its value. With `merge` (TeX), a value is joined to its option with `=`, and an argument
 * that belongs to no option is dropped: TeX would read it as a line of input.
 */
export function filterOptions(args, allowed, { merge = false } = {}) {
  const kept = []
  const dropped = []
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]
    if (!arg.startsWith('-')) {
      if (merge) dropped.push(arg)
      else kept.push(arg)
      continue
    }
    const group = !arg.includes('=') && i + 1 < args.length && !args[i + 1].startsWith('-') ? [arg, args[++i]] : [arg]
    if (!allowed(optionName(arg))) dropped.push(group.join(' '))
    else if (merge) kept.push(group.join('='))
    else kept.push(...group)
  }
  return { kept, dropped }
}

const SHELL = /shell|write18|pipes/
const WORKSHOP_SETS = /^--?(?:output-directory|aux-directory|output-format|interaction|recorder|synctex|file-line-error|fmt|jobname|input-directory|output-file)\b/

/**
 * The magic comments of a main document's text. `jobname` comes out of the TeX options, since
 * Workshop must know the output names.
 */
export function parseMagic(text) {
  const head = header(text)
  const warnings = []
  const split = (value, what) => {
    try {
      return splitCommand(value)
    } catch {
      warnings.push(`Ignored the ${what} magic comment: it has an unclosed quote.`)
      return []
    }
  }
  const texMatch = TEX_OPTIONS.exec(head)
  const tex = filterOptions(texMatch ? split(texMatch[1], '% !TEX options') : [], (name) => SAFE_TEX.has(name), { merge: true })
  let jobname = null
  const texOptions = []
  for (const arg of tex.kept) {
    const match = /^--?jobname=(.+)$/.exec(arg)
    if (match && /^[\w.+-]+$/.test(match[1])) jobname = match[1]
    else if (match) tex.dropped.push(arg)
    else texOptions.push(arg)
  }
  const program = BIB_PROGRAM.exec(head)?.[1]?.toLowerCase() || null
  if (program && !BIB_PROGRAMS.includes(program)) warnings.push(`Ignored % !BIB program = ${program}: use one of ${BIB_PROGRAMS.join(', ')}.`)
  const bibMatch = BIB_OPTIONS.exec(head)
  const bib = filterOptions(bibMatch ? split(bibMatch[1], '% !BIB options') : [], (name) => !UNSAFE_BIB.has(name))
  const reason = (arg) => SHELL.test(arg) ? 'Workshop keeps shell escape off.'
    : WORKSHOP_SETS.test(arg) ? 'Workshop sets it.' : arg.startsWith('-') ? 'Workshop does not pass it.' : 'it is not an option.'
  for (const arg of tex.dropped) warnings.push(`Ignored ${arg} from % !TEX options: ${reason(arg)}`)
  for (const arg of bib.dropped) warnings.push(`Ignored ${arg} from % !BIB options: ${reason(arg)}`)
  return {
    texOptions,
    jobname,
    bibProgram: program && BIB_PROGRAMS.includes(program) ? program : null,
    bibOptions: bib.kept,
    hasBib: Boolean(program || bibMatch),
    warnings
  }
}

export async function readMagic(file) {
  return parseMagic(await readFile(file, 'utf8').catch(() => ''))
}

/** compileDocument options for parsed magic comments (none when `magic` is null). */
export function magicCompileOptions(magic) {
  if (!magic) return {}
  return {
    engineOptions: magic.texOptions,
    jobname: magic.jobname ?? undefined,
    bib: magic.hasBib ? { program: magic.bibProgram, args: magic.bibOptions } : undefined
  }
}
