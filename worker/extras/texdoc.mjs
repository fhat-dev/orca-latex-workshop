// Package documentation with texdoc: list what texdoc knows for a name, then open the best match
// in the system's viewer with `texdoc --just-view`, so texdoc never waits for a menu choice.
import { findTool, runTool } from './find-tool.mjs'

const NAME = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/

export function validPackageName(name) {
  return typeof name === 'string' && NAME.test(name.trim())
}

/** Parses `texdoc -l -M`: name, score, path, language, description, tab-separated. */
export function parseTexdocList(stdout) {
  return String(stdout).split(/\r?\n/).map((line) => line.split('\t')).filter((cols) => cols.length >= 3 && cols[2])
    .map(([name, score, file, language = '', description = '']) => ({ name, score: Number(score), path: file, language, description }))
}

const MISSING = 'texdoc was not found. It comes with TeX Live and MiKTeX; set Extra TeX bin folder if it is installed elsewhere.'

export async function openDocumentation(name, { texBinDir = '', signal, run = runTool, find = findTool } = {}) {
  if (!validPackageName(name)) throw new Error('Enter a package name, such as amsmath.')
  name = name.trim()
  const tool = await find('texdoc', texBinDir)
  if (!tool.path) return { opened: false, message: MISSING }
  let entries
  try {
    entries = parseTexdocList((await run(tool, ['-l', '-M', name], { signal, timeout: 20_000 })).stdout)
  } catch (error) {
    if (signal?.aborted) throw error
    // texdoc exits with 3 when it has no documentation for the name.
    if (error.code !== 3) return { opened: false, message: 'texdoc failed: ' + (error.killed ? 'it timed out.' : error.message.split('\n')[0]) }
    entries = []
  }
  const best = entries[0]
  if (!best) return { opened: false, message: `No local documentation found for ${name}.` }
  try {
    await run(tool, ['--just-view', best.path], { signal, timeout: 20_000 })
  } catch (error) {
    if (signal?.aborted) throw error
    return { opened: false, message: 'texdoc could not open the documentation: ' + (error.killed ? 'it timed out.' : error.message.split('\n')[0]) }
  }
  return { opened: true, message: `Opened ${best.description || best.path.split(/[/\\]/).pop()} for ${name}.` }
}
