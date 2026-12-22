// Section 1 (build): an external build command (a Makefile target or a script) that replaces
// latexmk and the engine. It runs on the same snapshot as every build, without a shell.
// Placeholder names follow LaTeX Workshop's (MIT, James-Yu/LaTeX-Workshop, src/utils/utils.ts).
import { createHash } from 'node:crypto'
import { mkdir, readFile, readdir, rm, stat } from 'node:fs/promises'
import path from 'node:path'
import { buildEnv, run } from './compile.mjs'
import { fingerprint, isInside } from './files.mjs'
import { bibIssues } from './log/biblog.mjs'
import { parseLog, sortIssues } from './logparse.mjs'

const LOG_TAIL_BYTES = 12 * 1024

/**
 * Splits a command line into arguments the way a POSIX shell would for plain words, single and
 * double quotes and backslashes, without expanding anything else.
 */
export function splitCommand(text) {
  const args = []
  let current = ''
  let started = false
  let quote = null
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i]
    if (quote === "'") {
      if (char === "'") quote = null
      else current += char
    } else if (quote === '"') {
      if (char === '"') quote = null
      else if (char === '\\' && i + 1 < text.length && '"\\$`'.includes(text[i + 1])) current += text[++i]
      else current += char
    } else if (char === "'" || char === '"') {
      quote = char
      started = true
    } else if (char === '\\' && i + 1 < text.length) {
      current += text[++i]
      started = true
    } else if (/\s/.test(char)) {
      if (started) args.push(current)
      current = ''
      started = false
    } else {
      current += char
      started = true
    }
  }
  if (quote) throw new Error('The command has an unclosed quote.')
  if (started) args.push(current)
  return args
}

const slash = (file) => file.split(path.sep).join('/')

/** LaTeX Workshop's placeholders, for a root file in a snapshot. */
export function placeholders({ root, projectRoot, outDir, tmpDir }) {
  const dir = path.dirname(root)
  const docfile = path.basename(root, path.extname(root))
  const doc = path.join(dir, docfile)
  // A relative value such as -shell-escape (from -shell-escape.tex) must not read as an option.
  const relative = (value) => value.startsWith('-') ? './' + value : value
  return {
    '%DOC%': slash(doc),
    '%DOC_EXT%': slash(root),
    '%DOCFILE%': relative(docfile),
    '%DOCFILE_EXT%': relative(path.basename(root)),
    '%DIR%': slash(dir),
    '%OUTDIR%': slash(outDir),
    '%TMPDIR%': slash(tmpDir),
    '%WORKSPACE_FOLDER%': slash(projectRoot),
    '%RELATIVE_DIR%': relative(slash(path.relative(projectRoot, dir)) || '.'),
    '%RELATIVE_DOC%': relative(slash(path.relative(projectRoot, doc)))
  }
}

export function expandPlaceholders(text, values) {
  return text.replace(/%[A-Z_]+%/g, (name) => values[name] ?? name)
}

/**
 * Where the external command writes its PDF: `setting` (placeholders, relative to the root's
 * folder) when given, otherwise Workshop's own output folder. It must stay inside `base`.
 */
export function resolveOutDir({ setting, root, projectRoot, outDir, base }) {
  const text = (setting ?? '').trim()
  if (!text) return outDir
  const values = placeholders({ root, projectRoot, outDir, tmpDir: outDir })
  const resolved = path.resolve(path.dirname(root), expandPlaceholders(text, values))
  if (!isInside(base, resolved)) throw new Error('The build output folder must be inside the worktree.')
  return resolved
}

async function fileInfo(file) {
  return stat(file).then((info) => (info.isFile() ? info : null), () => null)
}

/**
 * Runs `command` for `root` and collects the PDF, SyncTeX file and log it wrote, with the same
 * result shape as compileDocument.
 */
export async function runExternalBuild({ command, outDirSetting = '', root, projectRoot, outDir, base, searchDirs, searchPaths, signal, jobname, keepIssue }) {
  const started = Date.now()
  const tmpDir = path.join(base, 'tmp')
  await Promise.all([mkdir(outDir, { recursive: true }), mkdir(tmpDir, { recursive: true })])
  const target = resolveOutDir({ setting: outDirSetting, root, projectRoot, outDir, base })
  await mkdir(target, { recursive: true })
  const values = placeholders({ root, projectRoot, outDir: target, tmpDir })
  const argv = splitCommand(command).map((arg) => expandPlaceholders(arg, values))
  if (!argv.length) throw new Error('The external build command is empty.')
  const name = jobname ?? path.basename(root, path.extname(root))
  const folders = [...new Set([target, outDir, path.dirname(root)])]
  // Outputs copied in from the worktree must not pass for this build's.
  await Promise.all(folders.flatMap((folder) => ['.pdf', '.synctex.gz', '.log', '.blg']
    .map((extension) => rm(path.join(folder, name + extension), { force: true }))))

  let program = argv[0]
  // A path such as ./build.sh is the project's own script, from the snapshot root.
  if (program.includes('/') || program.includes(path.sep)) program = path.resolve(projectRoot, program)
  const env = buildEnv({ searchDirs, searchPaths, outDir: target }, path.dirname(root))
  const result = await run(program, argv.slice(1), { cwd: projectRoot, env, signal })
  const steps = [{ tool: 'external', code: result.code, timedOut: result.timedOut }]

  const folderWith = async (extension, candidates) => {
    for (const folder of candidates) if (await fileInfo(path.join(folder, name + extension))) return folder
    return null
  }
  const pdfFolder = await folderWith('.pdf', folders)
  const pdfPath = pdfFolder && path.join(pdfFolder, name + '.pdf')
  const outputFolder = pdfFolder ?? target
  // A failed command may leave its log beside the document instead of in the output folder.
  const logFolders = [outputFolder, ...folders]
  const logFolder = await folderWith('.log', logFolders)
  const log = logFolder ? await readFile(path.join(logFolder, name + '.log'), 'utf8') : ''
  const dir = path.dirname(root)
  const blgFolder = await folderWith('.blg', logFolders)
  const bibliography = blgFolder ? await bibIssues({ outDir: blgFolder, base: name, dirs: [dir, projectRoot], keep: keepIssue }) : []
  // keepIssue: the log filter compileDocument also gets (badbox and exclusion settings).
  const issues = sortIssues([...parseLog(log, { keep: keepIssue }), ...bibliography]).map((issue) => {
    if (!issue.file) return issue
    const relative = path.relative(dir, path.resolve(dir, issue.file))
    return { ...issue, file: relative.startsWith('..') || path.isAbsolute(relative) ? issue.file : slash(relative) }
  })
  const output = result.output.trim()
  if (result.code !== 0) {
    const missing = /\bENOENT\b/.test(output) && result.code === -1
    const reason = missing ? `${argv[0]} was not found. Check the external build command and the TeX bin folder.`
      : result.timedOut ? 'The external build command took too long and was stopped.'
        : `The external build command exited with code ${result.code}.`
    issues.unshift({ severity: 'error', file: null, line: null, message: reason })
  } else if (!pdfPath) {
    issues.unshift({
      severity: 'error', file: null, line: null,
      message: `The external build command finished without writing ${name}.pdf to ${values['%OUTDIR%']} or the document's folder.`
    })
  }
  const info = pdfPath && await fileInfo(pdfPath)
  const produced = Boolean(info?.size)
  const errors = issues.filter((issue) => issue.severity === 'error').length
  const synctexPath = path.join(outputFolder, name + '.synctex.gz')
  return {
    ok: produced && errors === 0,
    produced,
    pdfPath,
    synctexPath,
    pdfSize: info?.size ?? 0,
    issues,
    requirements: [],
    steps,
    usedLatexmk: false,
    durationMs: Date.now() - started,
    logTail: (log || output).slice(-LOG_TAIL_BYTES)
  }
}

// Files TeX and BibTeX read, images and data. CMakeLists.txt is a build script despite its name.
const DOCUMENT_SOURCE = /\.(?:tex|ltx|bib|sty|cls|bst|bbx|cbx|def|cfg|clo|tikz|pgf|pdf|png|jpe?g|eps|ps|svg|gif|tiff?|bmp|webp|csv|tsv|dat|txt)$/i
const isDocumentSource = (name) => DOCUMENT_SOURCE.test(name) && !/^cmakelists\.txt$/i.test(name)

/** Every link and every file that is not a document source below `root`, relative to it. */
async function buildFiles(root, folder = '', found = new Set()) {
  for (const entry of await readdir(path.join(root, folder), { withFileTypes: true })) {
    const relative = path.join(folder, entry.name)
    if (entry.isDirectory()) await buildFiles(root, relative, found)
    else if (entry.isSymbolicLink() || !isDocumentSource(entry.name)) found.add(relative)
  }
  return found
}

/** A proposal changed files the external build command may run, and nobody has confirmed them. */
export class BuildFilesChanged extends Error {
  constructor(files, digest) {
    super(`The agent changed files that your external build command may run: ${files.slice(0, 8).join(', ')}${files.length > 8 ? ` and ${files.length - 8} more` : ''}.`)
    this.digest = digest
  }
}

/**
 * Refuses to build `snapshot`, a copy of a proposal's draft, with the external command when files
 * other than document sources differ from `baseline`. `confirmed` is the digest of the changes the
 * person was shown and chose to build; it is remembered in proposal.buildFilesApproved.
 */
export async function checkBuildFiles(settings, proposal, baseline, snapshot, confirmed) {
  const command = settings?.buildExternalCommand?.trim()
  if (!command) return
  const changes = []
  for (const file of [...await buildFiles(snapshot, '', await buildFiles(baseline))].sort()) {
    // A path that cannot be read safely, such as one now below a link, always counts as changed.
    const [before, after] = await Promise.all([[baseline, 'before'], [snapshot, 'after']]
      .map(([root, side]) => fingerprint(root, file).catch(() => side)))
    if (before !== after) changes.push([file, after])
  }
  if (!changes.length) return
  const digest = createHash('sha256').update(JSON.stringify([command, changes])).digest('hex')
  if (proposal.buildFilesApproved?.includes(digest)) return
  if (digest !== confirmed) throw new BuildFilesChanged(changes.map(([file]) => file), digest)
  proposal.buildFilesApproved = [...(proposal.buildFilesApproved ?? []), digest]
}
