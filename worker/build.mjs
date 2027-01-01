import { createHash, randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { retryClean } from './clean.mjs'
import { compileDocument, isSafeRoot } from './compile.mjs'
import { chooseEngine } from './discover.mjs'
import { checkBuildFiles, runExternalBuild } from './external-build.mjs'
import { magicCompileOptions, readMagic } from './magic.mjs'
import { searchPaths } from './build-paths.mjs'
import { copySources, isInside } from './files.mjs'
import { issueFilter } from './log/filter.mjs'
import { sortIssues } from './logparse.mjs'
import { compileFromLast, describeBuild } from './reuse.mjs'
import { detectTools } from './tools.mjs'

export async function buildSnapshot(directory, source, relativeRoot, signal, settings = {}, { diffBase, prepare, live = false, last = null } = {}) {
  const {
    engine: engineSetting = 'auto', useLatexmk = true, texBinDir = '', buildExternalCommand = '', buildOutDir = '',
    buildMagicOptions = false, buildSearchPaths = ''
  } = settings
  const folder = texBinDir.trim()
  const extraDir = folder.startsWith('~/') ? path.resolve(os.homedir(), folder.slice(2)) : folder
  if (extraDir && !path.isAbsolute(extraDir)) throw new Error('Extra TeX bin folder must be an absolute path.')
  if (!isSafeRoot(relativeRoot)) {
    throw new Error('Rename the main document: its name contains a character that TeX tools can run as a command or read as an option.')
  }
  const id = randomUUID()
  const base = path.join(directory, id)
  const snapshot = path.join(base, 'source')
  const pristine = path.join(base, 'pristine')
  const output = path.join(base, 'output')
  const root = path.join(snapshot, relativeRoot)
  try {
    await mkdir(base, { recursive: true, mode: 0o700 })
    await copySources(source, snapshot)
    if (prepare) await prepare(snapshot)
    // Looked up for every build (a few milliseconds), so newly installed tools are used at once.
    const { tools, dirs, tex } = await detectTools(extraDir)
    const engine = await chooseEngine(root, engineSetting)
    if (diffBase) {
      if (!tools.latexdiff) throw new Error('Install latexdiff or configure the TeX bin folder to use Inline diff.')
      // For files declared as ASCII, latexdiff opens included names in a way that can run them as
      // commands. ASCII is also UTF-8, which it opens safely.
      const ascii = (await Promise.all([diffBase, root].map((file) => readFile(file, 'latin1'))))
        .some((text) => /\[ascii\]\s*\{inputenc\}/i.test(text))
      const { stdout } = await promisify(execFile)(tools.latexdiff, [...(ascii ? ['--encoding=utf8'] : []), '--flatten', diffBase, root], {
        cwd: path.dirname(root), env: { ...process.env, PATH: dirs.join(path.delimiter) },
        encoding: 'buffer', maxBuffer: 32 * 1024 * 1024, timeout: 60000, signal
      }).catch((error) => {
        throw new Error(error.killed ? 'latexdiff timed out.' : 'latexdiff could not compare these sources.', { cause: error })
      })
      await writeFile(root, stdout)
    }
    // The build and Clean and retry work in `snapshot` and may write there. Proposals are compared
    // with, and copied from, a source nothing has touched, so this copy takes its place afterwards.
    await copySources(snapshot, pristine)
    const extra = searchPaths(buildSearchPaths, snapshot)
    const logFilter = issueFilter(settings)
    const magic = buildMagicOptions && !buildExternalCommand.trim() ? await readMagic(root) : null
    const compile = (options) => buildExternalCommand.trim()
      ? runExternalBuild({
        command: buildExternalCommand, outDirSetting: buildOutDir, root, projectRoot: snapshot, outDir: output, base, searchDirs: dirs, searchPaths: extra.dirs, signal, keepIssue: logFilter.keep
      })
      : compileDocument({
        root, projectRoot: snapshot, engine, tools, tex, searchDirs: dirs, outDir: output,
        // As in LaTeX Workshop, % !BIB comments bypass latexmk, which picks its own tool.
        useLatexmk: useLatexmk && !magic?.hasBib,
        shellEscape: false, trustProjectLatexmkrc: false, signal, searchPaths: extra.dirs, keepIssue: logFilter.keep,
        ...magicCompileOptions(magic), ...options
      })
    const started = Date.now()
    // Only the live preview: a proposal and the check before accepting it are always built from scratch.
    const build = live ? await describeBuild({ base, source: pristine, snapshot, output, root: relativeRoot, engine, tools, settings }) : null
    const quick = await compileFromLast({ last, build, compile, signal })
    if (quick === null) {
      await Promise.all([snapshot, output].map((folder) => rm(folder, { recursive: true, force: true })))
      await copySources(pristine, snapshot)
    }
    const run = quick ?? await retryClean(await compile(), { pristine, snapshot, root: relativeRoot, output, settings, signal, compile })
    for (const message of [...extra.warnings, ...(magic?.warnings ?? [])].reverse()) run.issues.unshift({ severity: 'warning', file: null, line: null, message })
    const issues = sortIssues([...logFilter.problems, ...run.issues]).slice(0, 100).map((issue) => {
      if (!issue.file) return issue
      const absolute = path.resolve(path.dirname(root), issue.file)
      return isInside(snapshot, absolute)
        ? { ...issue, file: path.relative(snapshot, absolute) }
        : issue
    })
    const { logTail } = run
    const durationMs = Date.now() - started
    if (!run.ok || run.steps.some((step) => !step.missing && step.code !== 0)) {
      await rm(base, { recursive: true, force: true })
      return { issues, durationMs, logTail, missedReuse: quick === null, error: issues.find((issue) => issue.severity === 'error')?.message ?? 'TeX exited with an error.' }
    }
    // SyncTeX names files under `snapshot`, so the untouched copy moves to that path. The outputs of
    // an external command that writes beside the document stay together in the folder it built in.
    const built = path.join(base, 'built')
    const moved = (file) => isInside(snapshot, file) ? path.join(built, path.relative(snapshot, file)) : file
    if (isInside(snapshot, run.pdfPath)) await rename(snapshot, built)
    else await rm(snapshot, { recursive: true, force: true })
    await rename(pristine, snapshot)
    const pdfPath = moved(run.pdfPath)
    const pdf = await readFile(pdfPath)
    const checksum = createHash('sha256').update(pdf).digest('hex')
    const synctex = run.synctexPath ? moved(run.synctexPath) : path.join(output, (magic?.jobname ?? path.basename(relativeRoot, path.extname(relativeRoot))) + '.synctex.gz')
    return { issues, durationMs, logTail, reused: Boolean(quick), missedReuse: quick === null, build, revision: { id, snapshot, root, pdf: pdfPath, checksum, synctex } }
  } catch (error) {
    await rm(base, { recursive: true, force: true })
    throw error
  }
}

const previews = new WeakMap()

export function inlinePreview(session, proposal, capture) {
  if (!previews.has(capture)) {
    const build = buildPreview(session, proposal, capture).catch((error) => {
      previews.delete(capture)
      throw error
    })
    previews.set(capture, build)
  }
  return previews.get(capture)
}

async function buildPreview(session, proposal, capture) {
  const baseline = await session.revision(proposal.revision)
  const directory = path.dirname(capture.snapshot)
  const { revision, error } = await buildSnapshot(
    directory, capture.snapshot, session.root, session.signal, session.settings,
    { diffBase: baseline.root, prepare: (snapshot) => checkBuildFiles(session.settings, proposal, baseline.snapshot, snapshot) }
  )
  if (!revision) throw new Error('Could not compile the latexdiff preview. ' + error)
  const pdf = path.join(directory, 'inline.pdf')
  try {
    await rename(revision.pdf, pdf)
    return pdf
  } finally {
    await rm(path.dirname(revision.snapshot), { recursive: true, force: true })
  }
}
