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

/** Runs `tex-fmt --stdin` on `text`; resolves with the formatted text or throws. */
export async function runTexFmt(text, file, settings, tool) {
  tool ??= await findTexFmt(settings)
  if (!tool.path) throw new Error('tex-fmt is not installed. Install it or set the Extra TeX bin folder.')
  const cwd = path.isAbsolute(file) ? path.dirname(file) : undefined
  const result = await runTool(tool.path, ['--stdin'], { cwd, input: text, timeoutMs: TEX_FMT_TIMEOUT_MS })
  if (result.timedOut) throw new Error('tex-fmt took too long.')
  if (result.code !== 0 || (!result.stdout.trim() && text.trim())) {
    throw new Error(`tex-fmt failed: ${(result.stderr.trim().split('\n').pop() || `exit code ${result.code}`).slice(0, 300)}`)
  }
  return result.stdout
}

/** The formatted text for a save of `path`, or null to leave it unchanged. */
export async function formatOnSave({ path: file, text }, settings = {}, log = () => {}, { texFmt = runTexFmt } = {}) {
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
        result = await texFmt(result, file, settings).then(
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

export function registerFormatHooks(orca, getSettings) {
  return orca.hooks.on('editor.save.before', async (event, next) => {
    const text = await formatOnSave(event, getSettings() ?? {}, (message) => orca.log(message))
    return text === null ? next() : next({ ...event, text })
  })
}
