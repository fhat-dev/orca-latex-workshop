// The rest of a saved .tex file's document, for the fixes on save: a chapter's quotes and math
// can only be changed safely when its main file, macros and packages are known.
import { readFile, realpath, stat } from 'node:fs/promises'
import path from 'node:path'
import { searchPaths } from '../build-paths.mjs'
import { findDocuments } from '../discover.mjs'
import { subfileMain } from '../subfiles.mjs'
import { loadedFiles, stripComments } from './tex-fixes.mjs'

const MAX_FILES = 400
const MAX_BYTES = 8 * 1024 * 1024
const MAGIC_ROOT = /^[ \t]*%[ \t]*![ \t]*TEX[ \t]+root[ \t]*=[ \t]*([^\s][^\n]{0,4095})$/im
const INPUTS = /\\(?:(?:input|include|subfile|InputIfFileExists)\s{0,9}(?:\{([^{}]{1,999})\}|([\w./-]+))|(?:sub)?(?:import|inputfrom|includefrom)\*?\s{0,9}\{([^{}]{0,999})\}\s{0,9}\{([^{}]{1,999})\})/g

const isMain = (text) => /\\documentclass\b/.test(stripComments(text))

/**
 * The source of every document in `worktree` that `file` (absolute, being saved as `text`) is
 * part of, without that text itself. Throws when no main file leads to it, or when a file the
 * document reads cannot be worked out.
 */
export async function readProjectText({ file, text, worktree, settings = {}, signal }) {
  const own = await realpath(file)
  const cache = new Map([[own, text]])
  let bytes = 0
  const read = async (name) => {
    if (!cache.has(name)) {
      signal?.throwIfAborted()
      const info = await stat(name)
      bytes += info.size
      if (bytes > MAX_BYTES || cache.size >= MAX_FILES) throw new Error('its project is too large to check.')
      cache.set(name, await readFile(name, 'utf8'))
    }
    return cache.get(name)
  }
  const { dirs } = searchPaths(settings.buildSearchPaths, worktree)
  const find = async (name, extensions, folders) => {
    for (const folder of folders) {
      for (const extension of extensions) {
        const found = await realpath(path.resolve(folder, name + extension)).catch(() => null)
        if (found && (await stat(found)).isFile()) return found
      }
    }
    return null
  }

  /** Every project file the document `main` reads. Installed ones are not followed. */
  async function filesOf(main) {
    const files = new Set([main])
    for (const name of files) {
      const source = stripComments(await read(name))
      const folders = [path.dirname(main), path.dirname(name), ...dirs.map((dir) => dir.replace(/[/\\]+$/, ''))]
      const add = (found) => found && files.add(found)
      for (const { names } of loadedFiles(source)) {
        for (const item of names) if (item) add(await find(item, ['.sty', '.cls'], folders))
      }
      for (const [, braced, bare, folder, inFolder] of source.matchAll(INPUTS)) {
        const input = (braced ?? bare ?? path.join(folder.trim(), inFolder.trim())).trim()
        if (/[\\#]/.test(input)) throw new Error(`${path.basename(name)} reads a file whose name is set by a macro.`)
        add(await find(input, ['.tex', ''], folders))
      }
      const parent = subfileMain(source)
      if (parent) add(await find(parent, ['.tex', ''], [path.dirname(name)]))
    }
    return files
  }

  const magic = MAGIC_ROOT.exec(text)
  const root = magic && await find(magic[1].trim(), [''], [path.dirname(own)])
  let mains = root ? [root] : [own]
  if (!root && !isMain(text)) {
    mains = []
    for (const { path: name } of await findDocuments(worktree)) {
      const main = await realpath(name)
      if (isMain(await read(main))) mains.push(main)
    }
  }
  const project = new Set()
  let failure
  for (const main of mains) {
    try {
      const files = await filesOf(main)
      if (files.has(own)) for (const name of files) project.add(name)
    } catch (error) {
      failure ??= error
    }
  }
  // A document that could not be followed may be one that includes this file.
  if (failure) throw failure
  if (!project.size) throw new Error('no main document that includes it was found.')
  project.delete(own)
  return [...project].map((name) => cache.get(name)).join('\n')
}
