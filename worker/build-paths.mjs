// Section 1 (build): which .tex files may be main documents (buildRootFilter) and extra folders
// TeX and BibTeX search (buildSearchPaths).
import os from 'node:os'
import path from 'node:path'
import { isInside } from './files.mjs'

const list = (setting) => typeof setting === 'string' ? setting.split(',').map((item) => item.trim()).filter(Boolean) : []

/** A glob over `/`-separated paths: `**` spans folders, `*` and `?` stay within one. */
export function pathGlob(glob) {
  let body = ''
  for (let i = 0; i < glob.length; i += 1) {
    const char = glob[i]
    if (char === '*' && glob[i + 1] === '*') {
      i += 1
      if (glob[i + 1] === '/') {
        i += 1
        body += '(?:.*/)?'
      } else body += '.*'
    } else if (char === '*') body += '[^/]*'
    else if (char === '?') body += '[^/]'
    else body += char.replace(/[.+^${}()|[\]\\]/g, '\\$&')
  }
  return new RegExp(`^${body}$`)
}

/** A test for a `/`-separated path; a glob without `/` matches the file name in any folder. */
function fileGlob(glob) {
  const pattern = pathGlob(glob.replace(/^\.\//, ''))
  return glob.includes('/') ? (file) => pattern.test(file) : (file) => pattern.test(file.split('/').pop())
}

/**
 * A test for worktree-relative paths from comma-separated globs: plain globs include, globs
 * starting with `!` exclude. With no plain glob every file is included. A glob without a `/`
 * matches the file name in any folder.
 */
export function rootFilter(setting) {
  const items = list(setting)
  const compile = fileGlob
  const include = items.filter((item) => !item.startsWith('!')).map(compile)
  const exclude = items.filter((item) => item.startsWith('!')).map((item) => compile(item.slice(1).trim()))
  return (relative) => {
    const file = relative.split(path.sep).join('/')
    return (!include.length || include.some((test) => test(file))) && !exclude.some((test) => test(file))
  }
}

/**
 * Extra TeX and BibTeX search folders. A relative folder names one in the worktree, so it is
 * taken from the build snapshot; `~/` and absolute folders are used as they are. A trailing `//`
 * keeps its kpathsea meaning (search subfolders too).
 */
export function searchPaths(setting, snapshot) {
  const dirs = []
  const warnings = []
  for (const item of list(setting)) {
    const recursive = /[/\\]{2}$/.test(item)
    const folder = item.replace(/[/\\]+$/, '') || item
    let absolute
    if (folder.startsWith('~/')) absolute = path.join(os.homedir(), folder.slice(2))
    else if (path.isAbsolute(folder)) absolute = folder
    else {
      absolute = path.resolve(snapshot, folder)
      if (!isInside(snapshot, absolute) && absolute !== snapshot) {
        warnings.push(`Ignored the search folder ${item}: a relative folder must be inside the worktree.`)
        continue
      }
    }
    dirs.push(recursive ? absolute + path.sep + path.sep : absolute)
  }
  return { dirs, warnings }
}

let ignoreCache = { setting: null, test: () => false }

/**
 * Whether a change to `file` (relative to the worktree) should not start an automatic build:
 * it matches one of the buildIgnore setting's comma-separated globs.
 */
export function ignoredChange(setting, file) {
  if (!setting || !file) return false
  if (ignoreCache.setting !== setting) {
    const tests = list(setting).map(fileGlob)
    ignoreCache = { setting, test: (name) => tests.some((test) => test(name)) }
  }
  return ignoreCache.test(file.split(path.sep).join('/'))
}
