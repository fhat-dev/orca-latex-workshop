// PDF ↔ source navigation with SyncTeX: inverse search from a click in the browser review,
// forward search from the LaTeX Review editor, and the PDF view settings the browser applies.
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { copyFile, mkdir, readFile, realpath, stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { isInside } from './files.mjs'

const PREVIEW_TTL_MS = 90_000
const FRESH_MS = 10_000
const MAX_PHRASES = 6
const PHRASE_WORDS = 6
const PHRASE_CHARACTERS = 48
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/

async function readLines(file) {
  return (await readFile(file, 'utf8')).split(/\r?\n/)
}

/**
 * Maps a line of a file in a build snapshot to the same file in the worktree: the same line
 * when the files match, else the one line with the same text, else the same number (approximate).
 */
export async function mapSnapshotLine(snapshotFile, worktreeFile, line) {
  const [before, after] = await Promise.all([readLines(snapshotFile), readLines(worktreeFile)])
  if (before.length === after.length && before.every((text, index) => text === after[index])) {
    return { line, approximate: false }
  }
  const text = before[line - 1]?.trim()
  if (text) {
    const matches = []
    after.forEach((candidate, index) => { if (candidate.trim() === text) matches.push(index + 1) })
    if (matches.length === 1) return { line: matches[0], approximate: false }
    if (matches.includes(line)) return { line, approximate: false }
  }
  return { line: Math.min(line, Math.max(after.length, 1)), approximate: true }
}

/** The worktree source under a point of a PDF revision, opened in Orca through `openSource`. */
export async function inverseSync(session, input, openSource) {
  const { revision: id, page, x, y } = input ?? {}
  if (!UUID.test(id) || !Number.isSafeInteger(page) || page < 1 || !Number.isFinite(x) || !Number.isFinite(y)) {
    throw new Error('Click a page of the PDF to find its source.')
  }
  const revision = await session.revision(id)
  const point = await session.syncFor(revision).inverse(page, x, y)
  if (!point?.file) throw new Error('SyncTeX found no source for this spot. Rebuild and try again.')
  const snapshotFile = isInside(revision.snapshot, point.file) && await realpath(point.file).catch(() => null)
  if (!snapshotFile || !isInside(revision.snapshot, snapshotFile)) {
    throw new Error('This part of the PDF comes from a file outside the project.')
  }
  const file = path.relative(revision.snapshot, snapshotFile)
  if (!/\.tex$/i.test(file)) throw new Error(`This part of the PDF comes from ${file}, which is not a .tex file.`)
  const worktreeFile = path.join(session.workspace.path, file)
  if (!(await stat(worktreeFile).catch(() => null))?.isFile()) {
    throw new Error(`${file} is no longer in this worktree.`)
  }
  const { line, approximate } = await mapSnapshotLine(snapshotFile, worktreeFile, point.line)
  const source = { file, line }
  return { ...await openSource(session.workspace, source), source, approximate }
}

const validTab = (tab) => typeof tab === 'string' && /^[\w-]{1,64}$/.test(tab)

/** Whether `file` names a .tex file inside the worktree, relative to it. */
const relativeTex = (file) => typeof file === 'string' && /\.tex$/i.test(file) && !path.isAbsolute(file) &&
  !/^[A-Za-z]:/.test(file) && !file.split(/[/\\]/).includes('..')

/** Splits a command line into arguments like a shell would for quotes, without running one. */
export function splitCommandLine(text) {
  const args = []
  let current = null
  let quote = null
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]
    if (quote) {
      if (char === quote) quote = null
      else if (char === '\\' && quote === '"' && text[index + 1] === '"') current += text[++index]
      else current += char
    } else if (char === '"' || char === "'") {
      quote = char
      current ??= ''
    } else if (/\s/.test(char)) {
      if (current !== null) args.push(current)
      current = null
    } else {
      current = (current ?? '') + char
    }
  }
  if (quote) throw new Error('The external PDF viewer command has an unclosed quote.')
  if (current !== null) args.push(current)
  return args
}

function launch(program, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(program, args, { detached: true, stdio: 'ignore', windowsHide: true })
    child.once('error', reject)
    child.once('spawn', () => {
      child.unref()
      resolve()
    })
  })
}

/**
 * Runs the external PDF viewer command, if one is set, on a stable copy of the latest PDF and its
 * SyncTeX file, so a viewer that reloads on change keeps one window. No shell is involved.
 */
export async function openExternalViewer(session, revision, { file, line, page }, run = launch) {
  const command = String(session.settings?.pdfExternalViewer ?? '').trim()
  if (!command) return null
  let [program, ...args] = splitCommandLine(command)
  if (program?.startsWith('~/')) program = path.join(os.homedir(), program.slice(2))
  if (!program || !path.isAbsolute(program)) throw new Error('Set the external PDF viewer to an absolute program path.')
  if (!(await stat(program).catch(() => null))?.isFile()) throw new Error(`The external PDF viewer ${program} was not found.`)
  const folder = path.join(session.directory, 'external')
  await mkdir(folder, { recursive: true, mode: 0o700 })
  const name = path.basename(revision.root, path.extname(revision.root))
  const pdf = path.join(folder, name + '.pdf')
  await copyFile(revision.pdf, pdf)
  await copyFile(revision.synctex, path.join(folder, name + '.synctex.gz')).catch(() => {})
  const values = { '%PDF%': pdf, '%TEX%': file, '%LINE%': String(line), '%PAGE%': String(page) }
  await run(program, args.map((arg) => arg.replace(/%(?:PDF|TEX|LINE|PAGE)%/g, (token) => values[token])))
  return { opened: true }
}

/** Runs of plain words of a source line, in order, as a reader would find them in the PDF. */
export function phrasesOf(line) {
  const phrases = []
  const text = line.replace(/\\[^]|%.*/g, (match) => match[0] === '%' ? '' : match)
    .replace(/\\(?:begin|end|ref|label|cite\w*|input|include\w*)\s*(?:\[[^\]]*\])?\{[^{}]*\}/g, '\n')
    .replace(/\\([#$%&_{}])/g, '\n').replace(/\\[a-zA-Z@]+\*?|\\./g, '\n')
  for (const run of text.split(/[^\p{L}\p{M}\p{N} \t.,;:()/]+|--+/u)) {
    let phrase = []
    const words = run.trim().split(/\s+/)
    words.forEach((word, index) => {
      phrase.push(word)
      const joined = phrase.join(' ')
      if (phrase.length < PHRASE_WORDS && joined.length < PHRASE_CHARACTERS && index < words.length - 1) return
      if (/[\p{L}\p{N}]{2}/u.test(joined)) phrases.push(joined.slice(0, PHRASE_CHARACTERS))
      phrase = []
    })
  }
  // A longer run is more likely to be there only once.
  const long = phrases.filter((phrase) => phrase.length >= 12)
  return (long.length ? long : phrases).slice(0, MAX_PHRASES)
}

/**
 * Where a source line landed in the latest PDF. Stores it as the browser's next target and
 * reports how many browser previews are open to show it. With `auto` (after a build) it only
 * runs when the after-build setting is on.
 *
 * SyncTeX gives every line of a long argument or a table the place where TeX had read all of it.
 * The target then also has the `words` of the line and the `areas` of that block, and the page
 * looks the words up there.
 */
export async function forwardSync(session, { file, line, auto = false, tab } = {}, run = launch) {
  if (auto && session.settings?.synctexAfterBuild !== true) return { skipped: true }
  // After a build, only the LaTeX Review tab the user worked in last moves the PDF.
  if (auto && session.synctexFocusTab && tab !== session.synctexFocusTab) return { skipped: true }
  if (!auto && validTab(tab)) session.synctexFocusTab = tab
  if (!relativeTex(file) || !Number.isSafeInteger(line) || line < 1) {
    throw new Error('Open a .tex file of this worktree to find it in the PDF.')
  }
  const revision = session.latest
  if (!revision) throw new Error('Compile the document first.')
  const snapshotFile = path.join(revision.snapshot, file)
  const worktreeFile = path.join(session.workspace.path, file)
  if (!(await stat(snapshotFile).catch(() => null))?.isFile()) throw new Error(`${file} is not part of the latest build.`)
  // The editor counts lines in the saved worktree file; SyncTeX counts them in the snapshot.
  const mapped = await stat(worktreeFile).then((info) => info.isFile(), () => false)
    ? (await mapSnapshotLine(worktreeFile, snapshotFile, line)).line : line
  const point = await session.syncFor(revision).forward(snapshotFile, mapped)
  if (!point?.boxes.length) throw new Error(`SyncTeX did not find ${file} in the latest PDF.`)
  const { page, boxes, areas } = point
  const words = point.line === mapped ? [] : phrasesOf((await readLines(snapshotFile))[mapped - 1] ?? '')
  session.synctexTarget = { id: randomUUID(), revision: revision.id, page, boxes, auto, at: Date.now(), ...words.length && { words, areas } }
  const now = Date.now()
  // A browser review polls about every second (slower while a PDF loads or the tab is in the
  // background), and its entry expires 90 s after the last poll.
  const viewers = [...(session.previews?.values() ?? [])].filter((preview) => preview.expires > now + PREVIEW_TTL_MS - FRESH_MS).length
  const result = { page, viewers }
  if (words.length && areas.at(-1).page > page) result.lastPage = areas.at(-1).page
  // Only on request: an external viewer usually takes the focus.
  if (!auto) {
    const external = await openExternalViewer(session, revision, { file: snapshotFile, line: point.line, page: point.page }, run)
      .catch((error) => ({ error: error.message }))
    if (external) result.external = external
  }
  return result
}

const choice = (value, allowed, fallback) => allowed.includes(value) ? value : fallback

// pdfFilter names, with LaTeX Workshop's defaults and limits: [CSS function, default, max, unit].
const FILTERS = {
  invert: ['invert', 100, 100, '%'],
  brightness: ['brightness', 100, 200, '%'],
  grayscale: ['grayscale', 0, 100, '%'],
  hue: ['hue-rotate', 0, 360, 'deg'],
  sepia: ['sepia', 0, 100, '%']
}
const FILTER_ALIASES = { 'hue-rotate': 'hue', huerotate: 'hue', greyscale: 'grayscale', gray: 'grayscale' }

/**
 * Parses `pdfFilter` ("invert=90 brightness=110 sepia=20") into a CSS filter. Unknown names and
 * values are ignored; missing ones keep LaTeX Workshop's defaults (a full inversion).
 */
export function pdfFilterCss(text = '') {
  const values = Object.fromEntries(Object.entries(FILTERS).map(([name, [, fallback]]) => [name, fallback]))
  for (const [, rawName, rawValue] of String(text).toLowerCase().matchAll(/([a-z-]+)\s*[=:]\s*(-?\d+(?:\.\d+)?)/g)) {
    const name = FILTER_ALIASES[rawName] ?? rawName
    if (!FILTERS[name]) continue
    values[name] = Math.min(Math.max(Number(rawValue), 0), FILTERS[name][2])
  }
  return Object.entries(FILTERS)
    .filter(([name, [, fallback]]) => name === 'invert' || values[name] !== fallback)
    .map(([name, [css, , , unit]]) => `${css}(${values[name]}${unit})`).join(' ')
}

/** What the browser review needs from the settings and the last forward search. */
export function pdfState(session) {
  const settings = session.settings ?? {}
  return {
    pdfSync: {
      inverseTrigger: choice(settings.synctexInverseTrigger, ['modClick', 'doubleClick', 'off'], 'modClick'),
      indicator: settings.synctexIndicator !== false,
      target: session.synctexTarget ?? null
    },
    pdfView: {
      invertMode: choice(settings.pdfInvertMode, ['never', 'auto', 'always'], 'never'),
      filter: pdfFilterCss(settings.pdfFilter),
      zoom: choice(settings.pdfZoom, ['default', 'automatic', 'fit-width', 'fit-page', '50', '75', '100', '125', '150', '200'], 'default'),
      scrollMode: choice(settings.pdfScrollMode, ['default', 'vertical', 'horizontal', 'wrapped', 'page'], 'default'),
      spreadMode: choice(settings.pdfSpreadMode, ['default', 'none', 'odd', 'even'], 'default'),
      sidebar: settings.pdfSidebar === true
    }
  }
}

/** Panel requests for the LaTeX Review editor. `sessions` maps a review key to `Promise<{ session }>`. */
export function registerPdfSynctex(orca, { sessions }) {
  orca.panels.handle('synctex.forward', async ({ key, file, line, auto, tab } = {}) => {
    const entry = await sessions.get(key)
    if (!entry) throw new Error('The review session expired. Compile again.')
    entry.session.touch()
    return forwardSync(entry.session, { file, line, auto: auto === true, tab })
  })
  // Each LaTeX Review tab reports when it takes the focus; the newest one follows builds.
  orca.panels.handle('synctex.focus', async ({ key, tab } = {}) => {
    const entry = await sessions.get(key)
    if (!entry || !validTab(tab)) return { ok: false }
    entry.session.synctexFocusTab = tab
    return { ok: true }
  })
}
