// Runs one build of a LaTeX document: latexmk when available, otherwise the engine with
// BibTeX or Biber and reruns until the cross-references settle.
import { spawn } from 'node:child_process'
import { mkdir, readdir, readFile, realpath, stat } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { killTree } from './build-control.mjs'
import { latexmkRcArgs } from './latexmkrc.mjs'
import { bibExitIsHarmless, bibIssues } from './log/biblog.mjs'
import { needsRerun, parseLog, sortIssues } from './logparse.mjs'
import { findRequirements } from './requirements.mjs'

const STEP_TIMEOUT_MS = 180_000
const MAX_ENGINE_RUNS = 4
const LOG_TAIL_BYTES = 12 * 1024
const LATEXMK_GUARD = fileURLToPath(new URL('./latexmk-guard.pl', import.meta.url))

/**
 * Whether a main document's path is safe to hand to TeX tools. latexmk and XeTeX both build shell
 * commands from the file name, even with shell escape off, and a leading dash or & is an option.
 */
export function isSafeRoot(relative) {
  return !/[\x00-\x1f\x7f]/.test(relative) && !/^[-&|]|[`"$\\]/.test(path.basename(relative))
}

export function run(command, args, { cwd, env, signal, timeoutMs = STEP_TIMEOUT_MS }) {
  return new Promise((resolve) => {
    let output = ''
    // Its own process group, so stopping latexmk also stops the engine it started (killTree).
    const child = spawn(command, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32' })
    const collect = (chunk) => {
      output += chunk.toString('utf8')
      if (output.length > 4 * LOG_TAIL_BYTES) output = output.slice(-2 * LOG_TAIL_BYTES)
    }
    child.stdout.on('data', collect)
    child.stderr.on('data', collect)
    const kill = () => {
      killTree(child)
      // A process that left the group can hold these pipes open, and `close` waits for them.
      child.stdout.destroy()
      child.stderr.destroy()
    }
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      kill()
    }, timeoutMs)
    const onAbort = kill
    signal?.addEventListener('abort', onAbort, { once: true })
    if (signal?.aborted) onAbort()
    child.on('error', (error) => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      resolve({ code: -1, output: `${output}\n${error.message}`, timedOut: false })
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      resolve({ code: code ?? -1, output, timedOut })
    })
  })
}

async function readIfExists(file) {
  try {
    return await readFile(file, 'utf8')
  } catch {
    return ''
  }
}

async function exists(file) {
  try {
    await stat(file)
    return true
  } catch {
    return false
  }
}

/**
 * @param {object} options
 * @param {string} options.root        absolute path of the main .tex file
 * @param {string} options.engine      pdflatex | xelatex | lualatex
 * @param {Record<string, string | null>} options.tools  from detectTools
 * @param {string[]} options.searchDirs folders put first on the PATH of the child processes
 * @param {boolean} options.useLatexmk
 * @param {string} options.outDir      absolute output folder
 * @param {string} [options.overlayDir] folder searched before the project: unsaved editor buffers
 * @param {boolean} options.shellEscape
 * @param {boolean} [options.trustProjectLatexmkrc] let latexmk run a latexmkrc in the document's folder
 * @param {ReturnType<import('./preamble.mjs').createPreambleCache>} [options.preambleCache]  precompiled preambles, when on
 * @param {(issue: object) => boolean} [options.keepIssue]  which warnings and badboxes to list (errors are always kept)
 * @param {AbortSignal} [options.signal]
 * @param {number} [options.stepTimeoutMs]  how long one tool may run (tests shorten it)
 */
export async function compileDocument(options) {
  const started = Date.now()
  let format = null
  if (options.preambleCache) {
    const dir = path.dirname(options.root)
    const overlayRoot = options.overlayDir ? path.join(options.overlayDir, path.basename(options.root)) : null
    const text = (overlayRoot && (await readIfExists(overlayRoot))) || (await readIfExists(options.root))
    try {
      await mkdir(options.outDir, { recursive: true })
      format = await options.preambleCache.prepare({
        root: options.root,
        engine: options.engine,
        tools: options.tools,
        env: buildEnv(options, dir),
        dir,
        outDir: options.outDir,
        overlayDir: options.overlayDir,
        text
      })
    } catch {
      format = null
    }
  }
  const result = await compileOnce(options, format)
  if (format && format.entry.state === 'ready') {
    // The first build with a new format: if it has errors, check them against a usual build,
    // and keep the format only when it was not the cause.
    const errors = result.issues.filter((issue) => issue.severity === 'error').length
    if (errors === 0) options.preambleCache.trust(format.entry)
    else {
      const plain = await compileOnce(options, null)
      const plainErrors = plain.issues.filter((issue) => issue.severity === 'error').length
      if (plainErrors < errors) options.preambleCache.reject(options.root)
      else options.preambleCache.trust(format.entry)
      return { ...plain, durationMs: Date.now() - started }
    }
  }
  return { ...result, durationMs: Date.now() - started }
}

/** The child processes' environment: TeX's search paths with the unsaved buffers first. */
export function buildEnv(options, dir) {
  return {
    ...process.env,
    PATH: [...options.searchDirs, process.env.PATH ?? ''].join(path.delimiter),
    // One message per log line, so the log parser sees whole file:line: errors.
    max_print_line: '10000',
    error_line: '254',
    half_error_line: '238',
    // Unsaved buffers come first, then the project folder, then TeX's own tree (the trailing
    // empty entry). BibTeX runs inside the output folder but its .bib files sit with the sources.
    // Extra folders from the buildSearchPaths setting come after the project's.
    TEXINPUTS: [options.overlayDir, dir, ...(options.searchPaths ?? []), ''].filter((entry) => entry !== undefined).join(path.delimiter),
    BIBINPUTS: [options.overlayDir, dir, ...(options.searchPaths ?? []), ''].filter((entry) => entry !== undefined).join(path.delimiter),
    BSTINPUTS: [options.overlayDir, dir, ...(options.searchPaths ?? []), ''].filter((entry) => entry !== undefined).join(path.delimiter),
    // A precompiled preamble sits in the output folder.
    TEXFORMATS: [options.outDir, ''].join(path.delimiter)
  }
}

// Direct engines write one .aux beside each included chapter relative to
// the output root. Unlike latexmk they do not create its parent directories.
// A directory symlink inside the project is followed under its alias name, since TeX
// writes \include{alias/chapter}.aux by the path it was given. Links that leave the project
// or lead back to an ancestor directory (a cycle) are skipped, and the walk is bounded.
async function prepareChapterDirs(source, output, project = source) {
  const root = await realpath(project)
  const inside = (file) => file === root || file.startsWith(root + path.sep)
  let budget = 10_000
  async function walk(directory, target, ancestors) {
    if (--budget < 0) return
    const entries = await readdir(directory, { withFileTypes: true })
    if (entries.some((entry) => /\.tex$/i.test(entry.name))) await mkdir(target, { recursive: true })
    for (const entry of entries) {
      const child = path.join(directory, entry.name)
      let real = null
      if (entry.isDirectory()) real = await realpath(child)
      else if (entry.isSymbolicLink()) {
        real = await realpath(child).catch(() => null)
        if (!real || !inside(real) || !(await stat(real).catch(() => null))?.isDirectory()) continue
      } else continue
      if (ancestors.has(real)) continue
      await walk(child, path.join(target, entry.name), new Set([...ancestors, real]))
    }
  }
  const start = await realpath(source)
  await walk(source, output, new Set([start]))
}

async function compileOnce(options, format) {
  const started = Date.now()
  const dir = path.dirname(options.root)
  const file = path.basename(options.root)
  // A file named like an option (-shell-escape.tex) is passed as a path, never as an option.
  const fileArg = file.startsWith('-') ? './' + file : file
  // A -jobname from a % !TEX options comment renames every output.
  const base = options.jobname ?? file.replace(/\.[^.]+$/, '')
  const outDir = options.outDir
  const pdfPath = path.join(outDir, `${base}.pdf`)
  const logPath = path.join(outDir, `${base}.log`)
  await mkdir(outDir, { recursive: true })

  const env = buildEnv(options, dir)
  // -recorder lists the files read (<name>.fls), which tells an unchanged build apart (inputs.mjs).
  const common = ['-interaction=nonstopmode', '-file-line-error', '-synctex=1', '-recorder']
  common.push(options.shellEscape ? '-shell-escape' : '-no-shell-escape')
  if (outDir !== dir) common.push(`-output-directory=${outDir}`)
  if (options.jobname) common.push(`-jobname=${options.jobname}`)
  const engineOptions = options.engineOptions ?? []

  const before = (await exists(pdfPath)) ? (await stat(pdfPath)).mtimeMs : 0
  const steps = []
  let toolError = null

  const engineCommand = options.tools[options.engine]
  // latexmk runs the engine too, so a missing engine stops the build either way.
  const missingEngine = engineCommand ? null : options.engine
  if (missingEngine) {
    toolError = `${options.engine} is not installed.`
  } else if (options.useLatexmk && options.tools.latexmk) {
    const flag = { pdflatex: '-pdf', xelatex: '-pdfxe', lualatex: '-pdflua' }[options.engine]
    // -g: the plugin builds only when something changed, but latexmk cannot see every change
    // (a file switching to its unsaved copy in the overlay folder looks unchanged to it).
    // From the last build's files TeX runs anyway, and BibTeX, Biber and makeindex only when due.
    const rc = latexmkRcArgs({ dir, trustProjectRc: Boolean(options.trustProjectLatexmkrc) })
    const args = [...rc, '-r', LATEXMK_GUARD, flag, ...(options.fromLast ? ['-halt-on-error'] : ['-f', '-g']), ...common.filter((arg) => !arg.startsWith('-output-directory'))]
    args.push(...engineOptions.map((option) => `-latexoption=${option}`))
    // latexmk runs this command line for pdfLaTeX, with its own options (%O) and the file (%S).
    if (format) args.push(`-pdflatex="${engineCommand}" -fmt=${format.name} %O %S`)
    if (outDir !== dir) args.push(`-outdir=${outDir}`)
    args.push(fileArg)
    const result = await run(options.tools.latexmk, args, { cwd: dir, env, signal: options.signal, timeoutMs: options.stepTimeoutMs })
    // A latexmk whose internals the guard does not know must not run unguarded.
    if (result.code !== 0 && result.output.includes('WORKSHOP-GUARD-UNSUPPORTED')) {
      return compileOnce({ ...options, useLatexmk: false }, format)
    }
    const refused = /^WORKSHOP-REFUSED-NAME (.*)$/m.exec(result.output)
    // Its second and later passes each checked the auxiliary files of the one before (reuse.mjs).
    const passes = Math.max(0, ...[...result.output.matchAll(/^Run number (\d+) of rule '(?:pdf|xe|lua)latex'/gm)].map(([, number]) => Number(number)))
    steps.push({ tool: 'latexmk', code: result.code, timedOut: result.timedOut, passes })
    if (refused) toolError = `The document uses a file name that could run a command, so the build was stopped: ${refused[1].slice(0, 200)}`
    else if (result.timedOut) toolError = `latexmk took longer than ${(options.stepTimeoutMs ?? STEP_TIMEOUT_MS) / 1000} s and was stopped.`
    else if (result.code !== 0 && !(await exists(logPath))) toolError = result.output.trim().slice(-2000)
  } else {
    if (outDir !== dir) await prepareChapterDirs(dir, outDir, options.projectRoot ?? dir)
    let runs = 0
    let bibDone = false
    for (;;) {
      if (options.signal?.aborted) {
        // The PDF so far lacks this pass, so it must not count as a finished build.
        steps.push({ tool: options.engine, code: -1 })
        break
      }
      const result = await run(engineCommand, [...common, ...engineOptions, ...(format ? [`-fmt=${format.name}`] : []), fileArg], { cwd: dir, env, signal: options.signal, timeoutMs: options.stepTimeoutMs })
      runs += 1
      steps.push({ tool: options.engine, code: result.code, timedOut: result.timedOut })
      if (result.timedOut) {
        toolError = `${options.engine} took longer than ${(options.stepTimeoutMs ?? STEP_TIMEOUT_MS) / 1000} s and was stopped.`
        break
      }
      if (result.code === -1 && !(await exists(logPath))) {
        toolError = result.output.trim().slice(-2000)
        break
      }
      const log = await readIfExists(logPath)
      if (/^! Emergency stop|Fatal error occurred/m.test(log) && !(await exists(pdfPath))) break

      if (!bibDone) {
        bibDone = true
        const bcf = path.join(outDir, `${base}.bcf`)
        const aux = await readIfExists(path.join(outDir, `${base}.aux`))
        let bibTool = null
        let bibArgs = []
        // BibTeX and Biber would read a name starting with a dash as an option.
        const bibBase = base.startsWith('-') ? './' + base : base
        if (await exists(bcf)) {
          bibTool = 'biber'
          bibArgs = ['--noconf', `--input-directory=${dir}`, `--output-directory=${outDir}`, bibBase]
        } else if (/\\bibdata\{/.test(aux)) {
          bibTool = 'bibtex'
          bibArgs = [bibBase]
        }
        // A % !BIB program comment picks the tool; % !BIB options come before Workshop's own.
        if (bibTool && options.bib?.program) {
          bibTool = options.bib.program
          bibArgs = bibTool === 'biber' ? ['--noconf', `--input-directory=${dir}`, `--output-directory=${outDir}`, bibBase] : [bibBase]
        }
        if (bibTool && options.bib?.args) bibArgs = [...options.bib.args, ...bibArgs]
        if (bibTool) {
          if (!options.tools[bibTool]) {
            steps.push({ tool: bibTool, code: -1, missing: true })
          } else {
            const bib = await run(options.tools[bibTool], bibArgs, { cwd: outDir, env, signal: options.signal, timeoutMs: options.stepTimeoutMs })
            steps.push({ tool: bibTool, code: bib.code, output: bib.output.slice(-2000) })
            if (runs < MAX_ENGINE_RUNS) continue
          }
        }
      }
      if (runs >= MAX_ENGINE_RUNS || !needsRerun(log)) break
    }
  }

  const log = await readIfExists(logPath)
  const keep = options.keepIssue
  const bibliography = await bibIssues({ outDir, base, dirs: [options.overlayDir, dir].filter(Boolean), keep })
  const issues = sortIssues([...parseLog(log, { keep }), ...bibliography]).map((issue) => {
    if (!issue.file) return issue
    let absolute = path.resolve(dir, issue.file)
    // An unsaved buffer is read from the overlay folder: report it as the project file it stands for.
    if (options.overlayDir) {
      const inOverlay = path.relative(options.overlayDir, absolute)
      if (!inOverlay.startsWith('..') && !path.isAbsolute(inOverlay)) absolute = path.join(dir, inOverlay)
    }
    const relative = path.relative(dir, absolute)
    return { ...issue, file: relative.startsWith('..') || path.isAbsolute(relative) ? absolute : relative.split(path.sep).join('/') }
  })
  for (const step of steps) {
    if (step.missing) continue // reported as a requirement below
    const isBib = /^(?:bibtex|bibtex8|bibtexu|upbibtex|pbibtex|biber)$/.test(step.tool)
    if (isBib && await bibExitIsHarmless({ outDir, base, step })) step.code = 0
    if (isBib && step.code !== 0 &&
        !bibliography.some((issue) => issue.severity === 'error')) {
      const detail = (step.output ?? '').split('\n').filter((line) => /error|ERROR|I couldn't|I found no/.test(line)).slice(0, 5).join(' ')
      issues.unshift({ severity: 'warning', file: null, line: null, message: `${step.tool} failed${detail ? `: ${detail}` : '.'}` })
    }
  }
  if (toolError && !missingEngine) issues.unshift({ severity: 'error', file: null, line: null, message: toolError })
  // What must be installed, with the command for this system; listed first among the issues too.
  const requirements = await findRequirements({ log, steps, missingEngine, tools: options.tools, tex: options.tex, engine: options.engine, shellEscape: options.shellEscape })
  for (const requirement of [...requirements].reverse()) {
    const how = requirement.key === 'shell-escape'
      ? ' ' + requirement.detail
      : requirement.install[0] ? ` To install: ${requirement.install[0]}` : ''
    issues.unshift({ severity: 'error', file: null, line: null, message: `${requirement.title}.${how}`, requirement: requirement.key })
  }

  let pdfMtime = 0
  let pdfSize = 0
  if (await exists(pdfPath)) {
    const info = await stat(pdfPath)
    pdfMtime = info.mtimeMs
    pdfSize = info.size
  }
  const produced = pdfMtime > 0 && pdfMtime >= before && pdfSize > 0
  const errors = issues.filter((issue) => issue.severity === 'error').length
  return {
    ok: produced && errors === 0,
    produced,
    pdfPath: pdfMtime > 0 ? pdfPath : null,
    pdfSize,
    pdfMtime,
    issues,
    requirements,
    steps,
    engine: options.engine,
    usedLatexmk: Boolean(options.useLatexmk && options.tools.latexmk),
    usedPreamble: Boolean(format),
    durationMs: Date.now() - started,
    logTail: log.slice(-LOG_TAIL_BYTES)
  }
}

/** Extensions whose changes should never trigger a rebuild: everything the build writes. */
export const GENERATED = new Set([
  '.aux', '.log', '.fls', '.fdb_latexmk', '.synctex', '.gz', '.bbl', '.blg', '.bcf', '.xml', '.toc',
  '.lof', '.lot', '.out', '.nav', '.snm', '.vrb', '.xdv', '.dvi', '.idx', '.ind', '.ilg', '.glo',
  '.gls', '.glg', '.ist', '.acn', '.acr', '.alg', '.loa', '.lol', '.thm', '.run', '.pyg', '.swp', '.tmp'
])
