// Format on save: Orca's editor.save.before hook rewrites the text of a file being saved from
// an Orca editor tab. Only the formats a person turned on run; anything that fails leaves the
// text as it was. Orca waits at most 2 s for the hook.
import os from 'node:os'
import path from 'node:path'
import { extraBinDir, findTool, runTool } from '../lint/tools.mjs'
import { bibFormatOptions, formatBibtex } from './bibtex.mjs'
import { fixTex, texFixes } from './tex-fixes.mjs'

const TEX_FMT_TIMEOUT_MS = 1500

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
export async function runTexFmt(text, folder, settings, tool) {
  tool ??= await findTexFmt(settings)
  if (!tool.path) throw new Error('tex-fmt is not installed. Install it or set the Extra TeX bin folder.')
  const cwd = folder && path.isAbsolute(folder) ? folder : undefined
  // Room for the whole formatted file: output past the limit fails rather than being cut off.
  const outputLimit = Math.max(4 * 1024 * 1024, 2 * Buffer.byteLength(text) + 1024 * 1024)
  const result = await runTool(tool.path, ['--stdin'], { cwd, input: text, timeoutMs: TEX_FMT_TIMEOUT_MS, outputLimit })
  if (result.timedOut) throw new Error('tex-fmt took too long.')
  if (result.truncated) throw new Error('tex-fmt printed more than the plugin reads; the file was saved unformatted.')
  if (result.code !== 0 || (!result.stdout.trim() && text.trim())) {
    throw new Error(`tex-fmt failed: ${(result.stderr.trim().split('\n').pop() || `exit code ${result.code}`).slice(0, 300)}`)
  }
  return result.stdout
}

/** The formatted text for a save of `path`, or null to leave it unchanged. */
/** `folder` is the saved file's absolute folder, when known (see `fileFolder`). */
export async function formatOnSave({ path: file, text }, settings = {}, log = () => {}, { texFmt = runTexFmt, folder } = {}) {
  if (typeof file !== 'string' || typeof text !== 'string') return null
  let result = text
  try {
    if (/\.bib$/i.test(file) && settings.bibFormatOnSave === true) {
      result = formatBibtex(text, bibFormatOptions(settings))
    } else if (/\.tex$/i.test(file)) {
      const steps = texFixes(settings.formatTexOnSave)
      result = fixTex(result, steps)
      if (steps.has('tex-fmt')) {
        // A tex-fmt failure keeps the other fixes.
        const separator = result.includes('\r\n') ? '\r\n' : '\n'
        folder ??= path.isAbsolute(file) ? path.dirname(file) : undefined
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
 * The saved file's absolute folder. Orca sends a worktree file's path relative to its
 * workspace, so a relative path is resolved against the workspace's folder.
 */
export async function fileFolder(orca, { workspaceId, path: file }) {
  if (typeof file !== 'string') return undefined
  if (path.isAbsolute(file)) return path.dirname(file)
  if (!workspaceId) return undefined
  const { workspaces } = await orca.host.call('workspace.list')
  const row = workspaces.find((item) => item.id === workspaceId)
  if (!row?.path || row.hostId !== undefined && row.hostId !== 'local') return undefined
  const absolute = path.resolve(row.path, file)
  const relative = path.relative(row.path, absolute)
  return relative.startsWith('..') || path.isAbsolute(relative) ? undefined : path.dirname(absolute)
}

export function registerFormatHooks(orca, getSettings) {
  return orca.hooks.on('editor.save.before', async (event, next) => {
    const settings = getSettings() ?? {}
    // Only tex-fmt needs the folder; skip the workspace lookup otherwise.
    const folder = /\.tex$/i.test(event?.path ?? '') && /tex-fmt/i.test(String(settings.formatTexOnSave ?? ''))
      ? await fileFolder(orca, event).catch(() => undefined)
      : undefined
    const text = await formatOnSave(event, settings, (message) => orca.log(message), { folder })
    return text === null ? next() : next({ ...event, text })
  })
}
