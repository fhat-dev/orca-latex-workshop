// Live rebuilds start from the auxiliary files of the last good build, so TeX needs one pass instead
// of several. The result is kept only when every auxiliary file that the last pass read still has the
// same content after it: a clean build stops at that same point. Everything unclear is built from scratch.
import { createHash } from 'node:crypto'
import { copyFile, mkdir, readFile, readdir, readlink, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { isInside } from './files.mjs'

// What BibTeX, Biber and makeindex make, and from which of TeX's files.
const MADE_FROM = { '.bbl': ['.bcf', '.aux'], '.ind': ['.idx'], '.gls': ['.glo'], '.acr': ['.acn'] }
// These and everything else that they read or make.
const TOOL_FILES = /\.(?:bbl|bcf|bib|bst|run\.xml|ind|idx|gls|glo|acr|acn|ist)$/
// Results and records, which are not taken along.
const RECORDS = /\.(?:pdf|xdv|log|fls|fdb_latexmk|synctex\.gz|blg|ilg|glg|alg)$/
const GRAPHICS = /\.(?:pdf|png|jpe?g|eps|svg|gif)$/i
const MAX_ROUNDS = 3
const MAX_INPUT_BYTES = 64 * 1024 * 1024

const digest = (data) => createHash('sha256').update(data).digest('hex')

async function listFiles(root, folder = '', found = []) {
  for (const entry of await readdir(path.join(root, folder), { withFileTypes: true })) {
    const relative = path.join(folder, entry.name)
    if (entry.isDirectory()) await listFiles(root, relative, found)
    else found.push({ relative, link: entry.isSymbolicLink() })
  }
  return found
}

/**
 * What must stay the same for a bibliography or index to stay valid: every project file except
 * .tex files, whose changes show in the auxiliary files, and images, which every pass reads again.
 * Null when the sources write files of their own, which an earlier copy could hide.
 */
async function inputDigest(source) {
  const hash = createHash('sha256')
  let size = 0
  for (const { relative, link } of (await listFiles(source)).sort((a, b) => a.relative < b.relative ? -1 : 1)) {
    if (GRAPHICS.test(relative)) continue
    const file = path.join(source, relative)
    const data = link ? Buffer.from(await readlink(file)) : await readFile(file)
    size += data.length
    if (size > MAX_INPUT_BYTES || data.includes('filecontents')) return null
    if (link || !/\.tex$/i.test(relative)) hash.update(JSON.stringify([relative, link, digest(data)]))
  }
  return hash.digest('hex')
}

/**
 * The auxiliary files in `output` by content, and whether the last pass read them before it wrote
 * them. Null when a clean build could lack one that matters. Files that nothing uses are left out.
 */
async function auxiliaryFiles(output, { name, engine }) {
  const recorder = await readFile(path.join(output, name + '.fls'), 'utf8').catch(() => null)
  if (recorder === null) return null
  const cwd = /^PWD (.*)$/m.exec(recorder)?.[1] ?? output
  const read = new Set()
  const written = new Set()
  // LuaLaTeX does not record every file it asks for, so there each one may have been read.
  const mayRead = (file) => engine === 'lualatex' || read.has(file)
  for (const [, kind, file] of recorder.matchAll(/^(INPUT|OUTPUT) (.*)$/gm)) {
    const absolute = path.resolve(cwd, file)
    if (!isInside(output, absolute)) continue
    const relative = path.relative(output, absolute)
    if (kind === 'OUTPUT') written.add(relative)
    else if (!written.has(relative)) read.add(relative)
  }
  /** Whether a tool makes this file in a clean build too: the last pass wrote what it is made from. */
  async function isMade(file) {
    const extension = path.extname(file)
    for (const from of MADE_FROM[extension] ?? []) {
      const origin = file.slice(0, -extension.length) + from
      if (!written.has(origin)) continue
      if (from === '.aux') return (await readFile(path.join(output, origin), 'utf8')).includes('\\bibdata{')
      // latexmk 4.77 keeps the old index when its last entry is removed.
      const [made, entries] = await Promise.all([file, origin].map(async (each) => (await stat(path.join(output, each))).size))
      return entries > 0 || made === 0
    }
    return false
  }
  const files = new Map()
  for (const { relative, link } of await listFiles(output)) {
    if (link || (RECORDS.test(relative) && read.has(relative))) return null
    if (RECORDS.test(relative)) continue
    if (written.has(relative) || await isMade(relative)) {
      files.set(relative, { read: mayRead(relative), digest: digest(await readFile(path.join(output, relative))) })
    } else if (mayRead(relative) || TOOL_FILES.test(relative)) {
      // Left over from an earlier version. TeX may have printed what it found there, for example with
      // \includeonly. A tool may have read it too, or latexmk would go on running that tool.
      return null
    }
  }
  return files
}

/** Whether another pass could give something else: the last one changed a file it had read, or added one. */
const isUnsettled = (before, after) => [...after].some(([file, { read, digest }]) => !before.has(file) || (read && before.get(file).digest !== digest))

/** Describes this build, so that the next one can tell whether it may start from this one's files. */
export async function describeBuild({ base, source, snapshot, output, root, engine, tools, settings }) {
  const { useLatexmk = true, buildExternalCommand = '', buildMagicOptions = false, buildSearchPaths = '' } = settings
  // Only latexmk tells when a bibliography, an index or another pass is due. The other settings
  // bring in commands or folders that are not covered here.
  if (!useLatexmk || !tools.latexmk || buildExternalCommand.trim() || buildMagicOptions || buildSearchPaths.trim()) return null
  const inputs = await inputDigest(source).catch(() => null)
  return inputs && { base, source, snapshot, output, engine, name: path.basename(root, path.extname(root)), key: JSON.stringify([root, engine, tools, settings, inputs]) }
}

/**
 * Builds from the last good build's files in `last`. Without a result a clean build is needed:
 * undefined when nothing was tried, null when something was and may have left files behind. Only a
 * build that was stopped is not worth starting again.
 * @param {object} options
 * @param {(options: object) => Promise<object>} options.compile  one latexmk run into `build.output`
 */
export async function compileFromLast({ last, build, compile, signal }) {
  if (!last || !build || last.key !== build.key) return undefined
  try {
    return await attempt({ last, build, compile, signal })
  } catch (error) {
    if (signal?.aborted) throw error
    return null
  }
}

async function attempt({ last, build, compile, signal }) {
  const { source, snapshot, output, name } = build
  const files = await auxiliaryFiles(last.output, last)
  // latexmk's own record of what each step read, and the messages of BibTeX or Biber, which may not
  // be due again. Only the build's folder differs between the two.
  const [database, messages] = await Promise.all(['.fdb_latexmk', '.blg'].map((extension) =>
    readFile(path.join(last.output, name + extension), 'utf8').then((text) => text.replaceAll(last.base, build.base), () => null)))
  if (!files?.size || database === null) return undefined
  for (const file of files.keys()) {
    await mkdir(path.dirname(path.join(output, file)), { recursive: true })
    await copyFile(path.join(last.output, file), path.join(output, file))
  }
  await mkdir(output, { recursive: true })
  await writeFile(path.join(output, name + '.fdb_latexmk'), database)
  if (messages !== null && files.has(name + '.bbl')) await writeFile(path.join(output, name + '.blg'), messages)
  let before = files
  for (let round = 0; round < MAX_ROUNDS; round += 1) {
    // Without a PDF latexmk has to run TeX, but it repeats BibTeX, Biber and makeindex only when they
    // are due. One error is enough to build from scratch, so TeX need not go on after it.
    await Promise.all(['.pdf', '.xdv'].map((extension) => rm(path.join(output, name + extension), { force: true })))
    const run = await compile({ fromLast: true })
    if (!run.ok || run.steps.some((step) => step.code !== 0)) return signal?.aborted ? run : null
    const after = await auxiliaryFiles(output, build)
    // Lua code can also write beside the sources, where the last build's files are not looked for.
    if (!after || (await listFiles(snapshot)).length !== (await listFiles(source)).length) return null
    // latexmk cannot know what stood in these files before its first pass, so that one is checked
    // here. After a second pass it has compared them itself, as in a clean build.
    if (run.steps[0].passes > 1 || !isUnsettled(before, after)) return run
    before = after
  }
  return null
}
