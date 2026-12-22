// Word count with texcount, shown in Orca's status bar for the active LaTeX document.
import { realpath, stat } from 'node:fs/promises'
import path from 'node:path'
import { isInside } from '../files.mjs'
import { indexSession } from '../index/session-index.mjs'
import { findTool, runTool } from './find-tool.mjs'

export const STATUS_ITEM = 'word-count'
const TEMPLATE = '{SUM} {1} {2} {3} {4} {5} {6} {7}'
const FIELDS = ['total', 'text', 'headers', 'captions', 'headerCount', 'floats', 'inlineMath', 'displayMath']
const TICK_MS = 2000

/**
 * texcount's arguments for files the worker chose. Never `-merge` or `-inc`: texcount opens
 * included files with Perl's two-argument open, which runs a name ending in `|` as a command, so
 * it must only open paths given here, each a `./`-prefixed .tex file inside the worktree.
 */
export function texcountArgs(files) {
  return ['-utf8', '-q', '-sum', '-total', '-template=' + TEMPLATE, ...files]
}

/** Parses the template line and texcount's `ERROR:` lines (missing inputs and the like). */
export function parseTexcount(stdout) {
  const lines = String(stdout).split(/\r?\n/)
  const errors = lines.filter((line) => /^ERROR:/.test(line)).map((line) => line.replace(/^ERROR:\s*/, '').trim())
  const counts = lines.map((line) => line.trim().match(/^(\d+)((?: \d+){7})$/)).find(Boolean)
  if (!counts) return null
  const values = [counts[1], ...counts[2].trim().split(' ')].map(Number)
  return { ...Object.fromEntries(FIELDS.map((field, index) => [field, values[index]])), errors }
}

const plural = (count, word) => `${count.toLocaleString('en-US')} ${word}${count === 1 ? '' : 's'}`

/** The command's text: totals, then the breakdown texcount gives. */
export function describeCount(count, label) {
  const lines = [
    `${label}: ${plural(count.total, 'word')}`,
    `Text ${count.text.toLocaleString('en-US')} · headers ${count.headers.toLocaleString('en-US')} · captions and other ${count.captions.toLocaleString('en-US')}`,
    `${plural(count.headerCount, 'header')}, ${plural(count.floats, 'float')}, ${plural(count.inlineMath, 'inline formula')}, ${plural(count.displayMath, 'displayed formula')}`
  ]
  if (count.errors.length) lines.push('texcount: ' + count.errors.slice(0, 3).join('; '))
  return lines.join('\n')
}

const TEX_FILE = /\.(?:tex|ltx)$/i
// Windows caps a command line at 32,767 characters; leave room for texcount's path and options.
const ARGUMENT_BUDGET = 24_000

/** A .tex or .ltx file inside the worktree, as a path relative to it, or null. */
async function texFileInside(base, relative) {
  if (typeof relative !== 'string' || !TEX_FILE.test(relative) || path.isAbsolute(relative)) return null
  const absolute = path.resolve(base, relative)
  const real = await realpath(absolute).catch(() => null)
  if (!real || !TEX_FILE.test(real) || !isInside(base, absolute) || !isInside(base, real)) return null
  if (!(await stat(real).catch(() => null))?.isFile()) return null
  return path.relative(base, real)
}

/**
 * What to count for the active document: the root and the .tex files it inputs (from the project
 * index), or only the file open in the LaTeX Review editor. Returns null when the root is gone.
 * `files` are `./`-prefixed paths relative to `cwd`, the worktree, so none reads as an option.
 */
export async function countTarget(document, scope, { index = indexSession, signal } = {}) {
  const { session, sourceFile } = document
  const base = session.workspace.path
  const asArgument = (relative) => '.' + path.sep + relative
  if (scope === 'file') {
    const file = await texFileInside(base, sourceFile)
    if (file) return { scope: 'file', relative: file, cwd: base, files: [asArgument(file)] }
  }
  const root = await texFileInside(base, session.root)
  if (!root) return null
  const files = [root]
  const indexed = await index(session).catch((error) => {
    if (signal?.aborted) throw error
    return { files: [] }
  })
  for (const entry of indexed.files ?? []) {
    if (entry.kind !== 'tex') continue
    const file = await texFileInside(base, String(entry.path).split('/').join(path.sep))
    if (file && !files.includes(file)) files.push(file)
  }
  const kept = []
  let length = 0
  for (const file of files.map(asArgument)) {
    length += file.length + 3
    if (length > ARGUMENT_BUDGET) break
    kept.push(file)
  }
  return { scope: 'project', relative: root, cwd: base, files: kept, skipped: files.length - kept.length }
}

export async function countWords(document, { scope = 'project', texBinDir = '', signal, index } = {}) {
  const target = await countTarget(document, scope, { index, signal })
  if (!target) return { error: 'The document is no longer in this worktree.' }
  const tool = await findTool('texcount', texBinDir)
  if (!tool.path) return { missing: true, target }
  try {
    const { stdout } = await runTool(tool, texcountArgs(target.files), { cwd: target.cwd, signal })
    const count = parseTexcount(stdout)
    if (count && target.skipped) count.errors.push(`${target.skipped} more input${target.skipped === 1 ? '' : 's'} not counted (too many files)`)
    return count ? { count, target } : { error: 'texcount gave no count.', target }
  } catch (error) {
    if (signal?.aborted) throw error
    return { error: error.killed ? 'texcount timed out.' : 'texcount failed: ' + (error.stdout || error.message).trim().split('\n')[0], target }
  }
}

/** A JSON-safe summary of a count for the editor's More menu. */
export function wordCountSummary(result) {
  if (result.missing) return { missing: true }
  if (result.error) return { error: result.error }
  return { ...result.count, scope: result.target.scope, file: result.target.relative }
}

const MISSING = 'texcount was not found. Install it with your TeX distribution (TeX Live: tlmgr install texcount) or set Extra TeX bin folder.'

/** Keeps the status bar item current while word count is on. */
export class WordCounter {
  shown = null
  last = null
  running = null

  constructor({ host, active, getSettings, count = countWords, now = Date.now, log = () => {} }) {
    Object.assign(this, { host, active, getSettings, count, now, log })
  }

  start() {
    this.timer = setInterval(() => void this.tick().catch((error) => this.log('Word count: ' + error.message)), TICK_MS)
    this.timer.unref?.()
    return this
  }

  dispose() {
    clearInterval(this.timer)
    this.controller?.abort()
  }

  options() {
    const settings = this.getSettings() ?? {}
    const seconds = Number.isInteger(settings.wordCountInterval) ? settings.wordCountInterval : 10
    return {
      enabled: settings.wordCountEnabled === true,
      scope: settings.wordCountScope === 'file' ? 'file' : 'project',
      intervalMs: Math.min(3600, Math.max(1, seconds)) * 1000,
      texBinDir: settings.texBinDir ?? '',
      autoCompile: settings.autoCompile !== false
    }
  }

  target(document, options) {
    return JSON.stringify([document.key, options.scope === 'file' ? document.sourceFile : null, options.scope])
  }

  signature(document, options) {
    return JSON.stringify([this.target(document, options), document.session.buildNumber, options.texBinDir])
  }

  /** Runs every two seconds; counts only when something changed and the interval has passed. */
  async tick() {
    const options = this.options()
    // With the setting off, only hide the item, and keep the last count for when it is turned on.
    if (!options.enabled) return this.show(null)
    const document = this.active.current()
    if (!document) {
      this.last = null
      return this.show(null)
    }
    if (this.running) return
    const signature = this.signature(document, options)
    const changed = signature !== this.last?.signature
    const elapsed = this.now() - (this.last?.at ?? 0)
    // Saves change the build number only while automatic builds run, so otherwise recount on the interval.
    const due = changed || !options.autoCompile || !document.session.watching
    // Never leave another document's count, or another scope's, on screen for the interval.
    const target = this.target(document, options)
    if (!due || (target === this.last?.target && elapsed < options.intervalMs)) {
      // A count made while the item was off (by the command) shows once it is turned on.
      if (!changed && this.last) await this.show(this.last.result)
      return
    }
    await this.refresh(document, options, signature)
  }

  /** Counts now. Used by the tick and by the status bar item's command. */
  async refresh(document = this.active.current(), options = this.options(), signature = document && this.signature(document, options)) {
    if (!document) return null
    if (this.running) return this.running
    this.controller = new AbortController()
    this.running = (async () => {
      const at = this.now()
      const result = await this.count(document, { scope: options.scope, texBinDir: options.texBinDir, signal: this.controller.signal })
      this.last = { key: document.key, target: this.target(document, options), signature, at, result }
      if (options.enabled) await this.show(result)
      return result
    })().finally(() => { this.running = null })
    return this.running
  }

  async show(result) {
    let item
    if (!result) item = { visible: false }
    else if (result.missing) item = { visible: true, text: 'No texcount', icon: 'file-text', tone: 'warning', tooltip: MISSING }
    else if (result.error) item = { visible: true, text: 'Words: error', icon: 'file-text', tone: 'warning', tooltip: result.error }
    else {
      const where = result.target.scope === 'project' ? `${result.target.relative} and its inputs` : result.target.relative
      item = {
        visible: true, text: plural(result.count.total, 'word'), icon: 'file-text', tone: 'neutral',
        tooltip: `${where}: ${plural(result.count.text, 'word')} of text, ${result.count.headers.toLocaleString('en-US')} in headers, ${result.count.captions.toLocaleString('en-US')} in captions. Click to recount.`
      }
    }
    const key = JSON.stringify(item)
    if (key === this.shown) return
    this.shown = key
    await this.host.call('statusBar.update', { id: STATUS_ITEM, ...item }).catch((error) => {
      this.shown = null
      this.log('Word count status: ' + error.message)
    })
  }

  /** The `wordCount.show` command: recount now and describe the result. */
  async command() {
    const document = this.active.current()
    if (!document) return 'Open a .tex file in the LaTeX Review editor to count its words.'
    if (this.running) await this.running.catch(() => {})
    const options = this.options()
    const result = await this.refresh(document, options)
    if (result.missing) return MISSING
    if (result.error) return result.error
    const label = result.target.scope === 'project' ? `${result.target.relative} and its inputs` : result.target.relative
    return describeCount(result.count, label)
  }
}
