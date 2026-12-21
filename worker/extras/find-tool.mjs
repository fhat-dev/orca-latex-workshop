// Finds optional TeX helpers (texcount, texdoc) in the same folders as the build tools, without
// adding them to the shared list in ../tools.mjs.
import { execFile } from 'node:child_process'
import { access, constants } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { searchDirs } from '../tools.mjs'

const isWindows = process.platform === 'win32'
const MISSING_TTL_MS = 30_000
const cache = new Map()

/** The "Extra TeX bin folder" setting as an absolute folder, or '' when unset or relative. */
export function extraBinDir(setting = '') {
  const folder = String(setting ?? '').trim()
  const resolved = folder.startsWith('~/') ? path.resolve(os.homedir(), folder.slice(2)) : folder
  return resolved && path.isAbsolute(resolved) ? resolved : ''
}

async function isExecutable(file) {
  try {
    await access(file, isWindows ? constants.F_OK : constants.X_OK)
    return true
  } catch {
    return false
  }
}

async function lookup(name, extraDir) {
  const dirs = await searchDirs(extraDir)
  for (const dir of dirs) {
    for (const suffix of isWindows ? ['.exe', '.bat', '.cmd'] : ['']) {
      const candidate = path.join(dir, name + suffix)
      if (await isExecutable(candidate)) return { path: candidate, dirs }
    }
  }
  return { path: null, dirs }
}

/**
 * `{ path, dirs }` for a tool: its absolute path (null when missing) and the search folders, to
 * use as PATH so scripts such as texcount (Perl) and texdoc (texlua) find their interpreter.
 * A missing tool is looked up again after 30 seconds, so installing it needs no reload.
 */
export async function findTool(name, texBinDir = '') {
  const extraDir = extraBinDir(texBinDir)
  const key = extraDir + '\0' + name
  const cached = cache.get(key)
  if (cached && (cached.found || Date.now() - cached.at < MISSING_TTL_MS)) return cached.result
  const result = lookup(name, extraDir)
  const entry = { at: Date.now(), result, found: false }
  cache.set(key, entry)
  result.then((value) => { entry.found = Boolean(value.path) }, () => cache.delete(key))
  return result
}

/** Runs a found tool without a shell. Resolves with stdout and stderr; rejects like execFile. */
export function runTool(tool, args, { cwd, signal, timeout = 15_000, maxBuffer = 1024 * 1024 } = {}) {
  return new Promise((resolve, reject) => {
    execFile(tool.path, args, {
      cwd, signal, timeout, maxBuffer, windowsHide: true, encoding: 'utf8',
      env: { ...process.env, PATH: tool.dirs.join(path.delimiter) }
    }, (error, stdout, stderr) => {
      if (error) {
        error.stdout = stdout
        error.stderr = stderr
        reject(error)
      } else {
        resolve({ stdout, stderr })
      }
    })
  })
}
