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
// Their values are checked too: latexmk and XeTeX put them into shell commands.
const SAFE_VALUE = /^[\w.,:+-]+$/
const VALUE_OPTIONS = new Set(['kpathsea-debug', 'output-comment', 'papersize', 'jobname', 'src-specials'])
const SAFE_TEX = new Set([
  'halt-on-error', '8bit', 'etex', 'src-specials', 'kpathsea-debug', 'enc', 'mltex', 'output-comment',
  'parse-first-line', 'no-parse-first-line', 'nosocket', 'safer', 'utc', 'papersize', 'jobname'
])
// BIB options are allowed by exact name per program, with whether they take a value. Biber's
// option parser also accepts underscore spellings, unlisted short flags and abbreviations
// (--output_file, -O, --output-dir, --logfile all write files), so nothing else may pass.
const BIBER_OPTIONS = new Map([
  ['quiet', false], ['q', false], ['sortlocale', true], ['l', true], ['mincrossrefs', true], ['m', true],
  ['isbn10', false], ['isbn13', false], ['isbn-normalise', false], ['validate-datamodel', false],
  ['nodieonerror', false], ['fixinits', false]
])
const BIBTEX_OPTIONS = new Map([['min-crossrefs', true], ['terse', false]])
const BIB_OPTIONS_BY_PROGRAM = {
  biber: BIBER_OPTIONS,
  bibtex: BIBTEX_OPTIONS,
  // bibtex8 and bibtexu have their own options (-M/--min_crossrefs, no --terse).
  bibtexu: new Map([['W', false], ['wolfgang', false], ['s', false], ['statistics', false], ['M', true],
    ['min_crossrefs', true], ['B', false], ['big', false], ['H', false], ['huge', false]]),
  bibtex8: new Map([['W', false], ['wolfgang', false], ['7', false], ['traditional', false],
    ['8', false], ['8bit', false], ['c', true], ['csfile', true], ['s', false], ['statistics', false],
    ['M', true], ['min_crossrefs', true], ['B', false], ['big', false], ['H', false], ['huge', false]]),
  upbibtex: new Map([...BIBTEX_OPTIONS, ['kanji', true], ['guess-input-enc', false], ['no-guess-input-enc', false]]),
  pbibtex: new Map([...BIBTEX_OPTIONS, ['kanji', true], ['guess-input-enc', false], ['no-guess-input-enc', false]])
}

/**
 * Keeps the BIB options `program` is known to accept safely; the rest, and any argument that is
 * neither an option nor the value of one, are dropped. Values must not start with a dash.
 */
export function filterBibOptions(args, program) {
  const allowed = BIB_OPTIONS_BY_PROGRAM[program] ?? new Map()
  const kept = []
  const dropped = []
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]
    const match = /^--?([^=]+)(=.*)?$/.exec(arg)
    const takesValue = match ? allowed.get(match[1]) : undefined
    if (takesValue === undefined || (match[2] !== undefined && !takesValue)) {
      dropped.push(arg)
    } else if (takesValue && match[2] === undefined) {
      const value = args[i + 1]
      if (value === undefined || value.startsWith('-')) dropped.push(arg)
      else kept.push(arg, args[++i])
    } else kept.push(arg)
  }
  return { kept, dropped }
}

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
const WORKSHOP_SETS = /^--?(?:output-directory|aux-directory|output-format|interaction|recorder|synctex|file-line-error|fmt|jobname)\b/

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
    const equals = arg.indexOf('=')
    if (equals >= 0 && !(VALUE_OPTIONS.has(optionName(arg)) && SAFE_VALUE.test(arg.slice(equals + 1)))) {
      tex.dropped.push(arg)
      continue
    }
    const match = /^--?jobname=(.+)$/.exec(arg)
    // A jobname starting with a dash would read as an option to BibTeX and Biber.
    if (match && /^[\w.+][\w.+-]*$/.test(match[1])) jobname = match[1]
    else if (match) tex.dropped.push(arg)
    else texOptions.push(arg)
  }
  const program = BIB_PROGRAM.exec(head)?.[1]?.toLowerCase() || null
  if (program && !BIB_PROGRAMS.includes(program)) warnings.push(`Ignored % !BIB program = ${program}: use one of ${BIB_PROGRAMS.join(', ')}.`)
  const bibMatch = BIB_OPTIONS.exec(head)
  const bibProgram = program && BIB_PROGRAMS.includes(program) ? program : null
  const bibArgs = bibMatch ? split(bibMatch[1], '% !BIB options') : []
  // Which options are safe depends on the program, so options need a % !BIB program comment.
  if (bibArgs.length && !bibProgram) warnings.push('Ignored % !BIB options: add a % !BIB program comment to use them.')
  const bib = bibProgram ? filterBibOptions(bibArgs, bibProgram) : { kept: [], dropped: [] }
  const reason = (arg) => SHELL.test(arg) ? 'Workshop keeps shell escape off.'
    : arg.startsWith('-') && SAFE_TEX.has(optionName(arg)) ? 'its value is not one Workshop passes.'
    : WORKSHOP_SETS.test(arg) ? 'Workshop sets it.' : arg.startsWith('-') ? 'Workshop does not pass it.' : 'it is not an option or its value.'
  for (const arg of tex.dropped) warnings.push(`Ignored ${arg} from % !TEX options: ${reason(arg)}`)
  for (const arg of bib.dropped) warnings.push(`Ignored ${arg} from % !BIB options: ${reason(arg)}`)
  return {
    texOptions,
    jobname,
    bibProgram,
    bibOptions: bib.kept,
    // % !BIB options alone are ignored (see the warning), so they leave latexmk in charge.
    hasBib: Boolean(bibProgram),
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
