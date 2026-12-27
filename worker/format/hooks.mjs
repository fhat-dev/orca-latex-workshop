// Format on save: Orca's editor.save.before hook rewrites the text of a file being saved from
// an Orca editor tab. Only the formats a person turned on run; anything that fails leaves the
// text as it was. Orca waits at most 2 s for the hook.
import { stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { checkoutsOf } from '../checkouts.mjs'
import { isInside } from '../files.mjs'
import { extraBinDir, findTool, runTool } from '../lint/tools.mjs'
import { isWorkspace } from '../windows.mjs'
import { bibFormatOptions, formatBibtex } from './bibtex.mjs'
import { readProjectText } from './project-text.mjs'
import { fixTex, texFixes } from './tex-fixes.mjs'

const TEX_FMT_TIMEOUT_MS = 1500
// Reading the project must leave time for tex-fmt.
const PROJECT_TIMEOUT_MS = 1200
const PROJECT_BEFORE_TEX_FMT_MS = 350
const FIXES = ['quotes', 'inline-math', 'display-math']

/** tex-fmt is a Rust program: also look where cargo installs it. */
async function findTexFmt(settings) {
  const extra = extraBinDir(settings)
  const found = await findTool('tex-fmt', extra)
  if (found.path || extra) return found
  return findTool('tex-fmt', path.join(os.homedir(), '.cargo', 'bin'))
}

/**
 * Runs `tex-fmt --stdin` on `text` in `folder` (so it finds the project's tex-fmt.toml);
 * resolves with the formatted text or throws.
 */
export async function runTexFmt(text, folder, settings, tool, { timeoutMs = TEX_FMT_TIMEOUT_MS } = {}) {
  tool ??= await findTexFmt(settings)
  if (!tool.path) throw new Error('tex-fmt is not installed. Install it or set the Extra TeX bin folder.')
  const cwd = folder && path.isAbsolute(folder) ? folder : undefined
  // Room for the whole formatted file: output past the limit fails rather than being cut off.
  const outputLimit = Math.max(4 * 1024 * 1024, 2 * Buffer.byteLength(text) + 1024 * 1024)
  const result = await runTool(tool.path, ['--stdin'], { cwd, input: text, timeoutMs, outputLimit })
  if (result.timedOut) throw new Error('tex-fmt took too long.')
  if (result.truncated) throw new Error('tex-fmt printed more than the plugin reads; the file was saved unformatted.')
  if (result.code !== 0 || (!result.stdout.trim() && text.trim())) {
    throw new Error(`tex-fmt failed: ${(result.stderr.trim().split('\n').pop() || `exit code ${result.code}`).slice(0, 300)}`)
  }
  return result.stdout
}

/** Resolves like `task(signal)`, or rejects and aborts it after `ms`. */
async function within(ms, message, task) {
  const controller = new AbortController()
  let timer
  try {
    return await Promise.race([task(controller.signal), new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error(message)), ms)
    })])
  } finally {
    clearTimeout(timer)
    controller.abort()
  }
}

/**
 * The formatted text for a save of `path`, or null to leave it unchanged. `folder` is the saved
 * file's absolute folder and `worktree` the folder of its project, when known (see
 * `fileLocation`). The quote and math fixes need the project, since its main file or packages
 * can give characters another meaning.
 */
export async function formatOnSave({ path: file, text }, settings = {}, log = () => {}, {
  texFmt = runTexFmt, projectText = readProjectText, folder, worktree
} = {}) {
  if (typeof file !== 'string' || typeof text !== 'string') return null
  let result = text
  try {
    if (/\.bib$/i.test(file) && settings.bibFormatOnSave === true) {
      result = formatBibtex(text, bibFormatOptions(settings))
    } else if (/\.tex$/i.test(file)) {
      const steps = texFixes(settings.formatTexOnSave)
      folder ??= path.isAbsolute(file) ? path.dirname(file) : undefined
      if (FIXES.some((name) => steps.has(name))) {
        result = await within(steps.has('tex-fmt') ? PROJECT_BEFORE_TEX_FMT_MS : PROJECT_TIMEOUT_MS, 'reading the project took too long.', (signal) => {
          if (!folder) throw new Error('its folder is not known.')
          return projectText({ file: path.join(folder, path.basename(file)), text, worktree: worktree ?? folder, settings, signal })
        }).then((project) => fixTex(text, steps, project), (error) => {
          log(`Did not fix quotes or math in ${file}: ${error.message}`)
          return text
        })
      }
      if (steps.has('tex-fmt')) {
        // A tex-fmt failure keeps the other fixes.
        const separator = result.includes('\r\n') ? '\r\n' : '\n'
        result = await texFmt(result, folder, settings).then(
          (formatted) => formatted.replace(/\r?\n/g, separator),
          (error) => {
            log(`Did not run tex-fmt on ${file}: ${error.message}`)
            return result
          })
      }
    }
  } catch (error) {
    log(`Did not format ${file}: ${error.message}`)
    return null
  }
  return result === text ? null : result
}

/**
 * Where the saved file is: { folder, worktree }, both absolute, or {}. Orca sends a worktree
 * file's path relative to its workspace, so a relative path is resolved against its folder.
 */
export async function fileLocation(orca, { workspaceId, path: file }) {
  if (typeof file !== 'string') return {}
  const elsewhere = path.isAbsolute(file) ? { folder: path.dirname(file) } : {}
  if (!workspaceId) return elsewhere
  const { workspaces } = await orca.host.call('workspace.list')
  const row = workspaces.find((item) => isWorkspace(item, workspaceId))
  if (!row?.path || row.hostId !== undefined && row.hostId !== 'local') return elsewhere
  const companions = (await checkoutsOf(row).catch(() => [])).slice(1)
  if (!companions.length) {
    const absolute = path.resolve(row.path, file)
    return isInside(row.path, absolute) ? { folder: path.dirname(absolute), worktree: row.path } : elsewhere
  }
  // In a task folder the path can be relative to that folder or to the main checkout. When both
  // name a file, the place is unknown.
  const main = companions[0].anchor
  const places = new Map()
  for (const base of [main, path.dirname(main)]) {
    const absolute = path.resolve(base, file)
    const checkout = [main, ...companions.map((item) => item.path)].find((item) => isInside(item, absolute))
    if (checkout && await stat(absolute).then((info) => info.isFile(), () => false)) places.set(absolute, checkout)
  }
  if (places.size !== 1) return elsewhere
  const [[absolute, worktree]] = places
  return { folder: path.dirname(absolute), worktree }
}

export function registerFormatHooks(orca, getSettings) {
  return orca.hooks.on('editor.save.before', async (event, next) => {
    const settings = getSettings() ?? {}
    // Only .tex formats need the location; skip the workspace lookup otherwise.
    const location = /\.tex$/i.test(event?.path ?? '') && texFixes(settings.formatTexOnSave).size
      ? await fileLocation(orca, event).catch(() => ({}))
      : {}
    const text = await formatOnSave(event, settings, (message) => orca.log(message), location)
    return text === null ? next() : next({ ...event, text })
  })
}
