// Finds and runs the optional lint tools (chktex, lacheck, checkcites). They are looked up in
// the same folders as the TeX tools, and a missing or failing tool never breaks a build.
import { spawn } from 'node:child_process'
import { access, constants } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { searchDirs } from '../tools.mjs'

const isWindows = process.platform === 'win32'
const SUFFIXES = isWindows ? ['.exe', '.bat', '.cmd'] : ['']
const OUTPUT_LIMIT = 4 * 1024 * 1024
export const TOOL_TIMEOUT_MS = 30_000

/** The folder from the "Extra TeX bin folder" setting, or '' when unset or invalid. */
export function extraBinDir(settings = {}) {
  const folder = String(settings.texBinDir ?? '').trim()
  const resolved = folder.startsWith('~/') ? path.resolve(os.homedir(), folder.slice(2)) : folder
  return resolved && path.isAbsolute(resolved) ? resolved : ''
}

const cache = new Map()

/**
 * { path, dirs }: the absolute path of `name`, or null. A found tool is remembered per search
 * folder; a missing one is searched for again next time, so installing it needs no reload.
 */
export async function findTool(name, extraDir = '', { fresh = false } = {}) {
  const key = `${extraDir}\0${name}`
  if (fresh || !cache.has(key)) {
    cache.set(key, (async () => {
      const dirs = await searchDirs(extraDir)
      for (const dir of dirs) {
        for (const suffix of SUFFIXES) {
          const candidate = path.join(dir, name + suffix)
          try {
            await access(candidate, isWindows ? constants.F_OK : constants.X_OK)
            return { path: candidate, dirs }
          } catch {
            // Not here.
          }
        }
      }
      cache.delete(key)
      return { path: null, dirs }
    })())
  }
  return cache.get(key)
}

/**
 * Runs a tool without a shell. Resolves with { code, stdout, stderr, timedOut, truncated };
 * never rejects for a non-zero exit, since lint tools use exit codes to say they found something.
 * Output is decoded once at the end, so a character split across pipe chunks stays whole;
 * `truncated` is true when a stream passed `outputLimit` bytes and its end was dropped.
 */
export function runTool(command, args, { cwd, env, signal, input, timeoutMs = TOOL_TIMEOUT_MS, outputLimit = OUTPUT_LIMIT } = {}) {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve({ code: -1, stdout: '', stderr: 'Stopped.', timedOut: false, truncated: false })
      return
    }
    let timedOut = false
    let truncated = false
    let child
    try {
      child = spawn(command, args, { cwd, env, stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'] })
    } catch (error) {
      resolve({ code: -1, stdout: '', stderr: error.message, timedOut, truncated })
      return
    }
    const collector = () => {
      const chunks = []
      let size = 0
      return {
        add(chunk) {
          if (size >= outputLimit) {
            truncated = true
            return
          }
          const room = outputLimit - size
          if (chunk.length > room) truncated = true
          chunks.push(chunk.length > room ? chunk.subarray(0, room) : chunk)
          size += Math.min(chunk.length, room)
        },
        text: () => Buffer.concat(chunks).toString('utf8')
      }
    }
    const stdout = collector()
    const stderr = collector()
    child.stdout.on('data', (chunk) => stdout.add(chunk))
    child.stderr.on('data', (chunk) => stderr.add(chunk))
    let killed = false
    const kill = () => {
      killed = true
      child.kill('SIGKILL')
    }
    const timer = setTimeout(() => {
      timedOut = true
      kill()
    }, timeoutMs)
    signal?.addEventListener('abort', kill, { once: true })
    let finished = false
    const done = (code, extra = '') => {
      if (finished) return
      finished = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', kill)
      resolve({ code, stdout: stdout.text(), stderr: stderr.text() + extra, timedOut, truncated })
    }
    child.on('error', (error) => done(-1, error.message))
    child.on('close', (code) => done(code ?? -1))
    // A grandchild can keep the pipes open after a kill: settle when the child itself exits.
    child.on('exit', (code) => {
      if (!killed) return
      child.stdout.destroy()
      child.stderr.destroy()
      done(code ?? -1)
    })
    if (input !== undefined) {
      child.stdin.on('error', () => {})
      child.stdin.end(input)
    }
  })
}

/** Worktree-relative path with `/`, or the absolute path when the file is outside the worktree. */
export function projectPath(workspace, cwd, file) {
  const absolute = path.resolve(cwd, file)
  const relative = path.relative(workspace, absolute)
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) return absolute
  return relative.split(path.sep).join('/')
}

/** JavaScript (UTF-16) column for a 1-based byte column on a line of UTF-8 text. */
export function charColumn(lineText, byteColumn) {
  if (!Number.isSafeInteger(byteColumn) || byteColumn < 1 || typeof lineText !== 'string') return byteColumn
  const bytes = Buffer.from(lineText, 'utf8')
  return bytes.subarray(0, Math.min(byteColumn - 1, bytes.length)).toString('utf8').length + 1
}
