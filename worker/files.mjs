import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { cp, lstat, mkdir, readdir, readFile, readlink, realpath, rename, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'

const exec = promisify(execFile)

export function isInside(root, file) {
  const relative = path.relative(root, file)
  return relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative)
}

export async function gitBytes(cwd, ...args) {
  const env = { ...process.env }
  for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_PREFIX']) delete env[key]
  const { stdout } = await exec('git', ['-c', 'core.hooksPath=/dev/null', ...args], {
    cwd, env, encoding: 'buffer', timeout: 30_000, maxBuffer: 24 * 1024 * 1024
  })
  return stdout
}

export async function git(cwd, ...args) {
  return (await gitBytes(cwd, ...args)).toString('utf8')
}

export async function snapshotSource(canonical, file) {
  if (path.basename(file) === '.git') return false
  const info = await lstat(file)
  if (info.isSymbolicLink()) {
    const target = await readlink(file)
    const resolved = await realpath(file).catch(() => null)
    if (path.isAbsolute(target) || !isInside(canonical, path.resolve(path.dirname(file), target)) ||
        !resolved || !isInside(canonical, resolved)) {
      // The snapshot must not reference live files or paths outside the worktree.
      return false
    }
  }
  return info.isDirectory() || info.isFile() || info.isSymbolicLink()
}

export async function copySources(source, destination) {
  const canonical = await realpath(source)
  await cp(canonical, destination, {
    recursive: true,
    force: false,
    errorOnExist: true,
    mode: constants.COPYFILE_FICLONE,
    verbatimSymlinks: true,
    // make and similar tools compare modification times to find what is out of date.
    preserveTimestamps: true,
    filter: (file) => snapshotSource(canonical, file)
  })
}

/**
 * Whether `copySources` would make the same copy of `source` again. Files with the same size and
 * time count as the same, as they do for make; the others are read.
 */
export async function sameSources(source, copy) {
  const canonical = await realpath(source)
  const list = async (folder, wanted) => {
    const names = (await readdir(folder)).sort()
    const keep = await Promise.all(names.map((name) => wanted(path.join(folder, name))))
    return names.filter((_, index) => keep[index])
  }
  async function same(ours, theirs) {
    const [a, b] = await Promise.all([lstat(ours), lstat(theirs)])
    if ((a.mode & 0o170111) !== (b.mode & 0o170111)) return false
    if (a.isSymbolicLink()) return await readlink(ours) === await readlink(theirs)
    if (a.isFile()) {
      return a.size === b.size && (Math.floor(a.mtimeMs) === Math.floor(b.mtimeMs) ||
        (await readFile(ours)).equals(await readFile(theirs)))
    }
    const [names, others] = await Promise.all([list(ours, (file) => snapshotSource(canonical, file)), list(theirs, () => true)])
    if (names.length !== others.length || names.some((name, index) => name !== others[index])) return false
    for (const name of names) if (!await same(path.join(ours, name), path.join(theirs, name))) return false
    return true
  }
  return same(canonical, copy)
}

export async function writeJson(file, value) {
  const temporary = file + '.' + randomUUID()
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
  await writeFile(temporary, JSON.stringify(value), { mode: 0o600 })
  await rename(temporary, file)
}

export async function readJson(file, fallback) {
  try {
    return JSON.parse(await readFile(file, 'utf8'))
  } catch (error) {
    if (error.code === 'ENOENT') return fallback
    throw error
  }
}

// Reject paths through symlinked parent directories, including a new file below one.
export async function fingerprint(root, relative) {
  const absolute = path.resolve(root, relative)
  if (!isInside(root, absolute) || absolute === root) throw new Error('Invalid proposal path.')
  let current = root
  const parts = path.relative(root, absolute).split(path.sep)
  for (const [index, part] of parts.entries()) {
    if (part.toLowerCase() === '.git') throw new Error('Invalid proposal path.')
    current = path.join(current, part)
    const info = await lstat(current).catch((error) => {
      if (error.code === 'ENOENT') return null
      throw error
    })
    if (!info) return null
    if (index < parts.length - 1) {
      if (!info.isDirectory()) throw new Error(`Source path changed: ${relative}`)
      continue
    }
    if (info.isSymbolicLink()) return 'link:' + await readlink(current)
    if (!info.isFile()) throw new Error(`Source path changed: ${relative}`)
    const digest = createHash('sha256').update(await readFile(current)).digest('hex')
    return `${info.mode & 0o111}:${digest}`
  }
}
