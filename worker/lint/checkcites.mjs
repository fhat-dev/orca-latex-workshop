// checkcites: after a successful build, lists references in the bibliography that are never
// cited, and citations missing from it. Their places come from the project index.
import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { lineLocator, stripTex } from '../project-index.mjs'
import { findTool, runTool } from './tools.mjs'

/** Keys from checkcites' report: { unused: [], undefined: [] }. */
export function parseCheckcites(stdout) {
  const result = { unused: [], undefined: [] }
  let section = null
  for (const line of stdout.split(/\r?\n/)) {
    if (/^Report of unused references/i.test(line)) section = 'unused'
    else if (/^Report of undefined references/i.test(line)) section = 'undefined'
    const match = /^=>\s*([^\s,]+)/.exec(line)
    if (match && section && !result[section].includes(match[1])) result[section].push(match[1])
  }
  return result
}

const CITE = /\\[A-Za-z]*(?:cite|bibentry)[A-Za-z]*\*?\s*(?:\[[^\]]*\]\s*){0,2}\{([^}]*)\}/g

/** First place each key in `keys` is cited, from the index's TeX files: Map key → { file, line }. */
export async function findCitations(workspace, index, keys) {
  const wanted = new Set(keys)
  const found = new Map()
  for (const { path: file, kind } of index.files) {
    if (kind !== 'tex' || found.size === wanted.size) continue
    const text = stripTex(await readFile(path.join(workspace, file), 'utf8').catch(() => ''))
    const lineAt = lineLocator(text)
    for (const match of text.matchAll(CITE)) {
      for (const key of match[1].split(',').map((item) => item.trim())) {
        if (wanted.has(key) && !found.has(key)) found.set(key, { file, line: lineAt(match.index) })
      }
    }
  }
  return found
}

const exists = (file) => stat(file).then((info) => info.isFile(), () => false)

/** Runs checkcites on a successful build's output. `revision` is the build's revision record. */
export async function runCheckcites({ workspace, revision, index, extraDir, signal }) {
  if (!revision?.pdf || !revision.root) return { issues: [], notes: [] }
  const output = path.dirname(revision.pdf)
  const base = path.basename(revision.root).replace(/\.[^.]+$/, '')
  const bcf = path.join(output, base + '.bcf')
  const aux = path.join(output, base + '.aux')
  const biber = await exists(bcf)
  if (!biber) {
    const text = await readFile(aux, 'utf8').catch(() => '')
    if (!/\\(?:citation|bibdata)\{/.test(text)) return { issues: [], notes: [] }
  }
  const tool = await findTool('checkcites', extraDir)
  if (!tool.path) return { issues: [], notes: ['checkcites is not installed. It comes with TeX Live; check the Extra TeX bin folder setting.'] }
  const cwd = path.dirname(revision.root)
  const args = biber ? ['--backend', 'biber', bcf] : [aux]
  const result = await runTool(tool.path, args, {
    cwd, signal, env: { ...process.env, PATH: [...tool.dirs, process.env.PATH ?? ''].join(path.delimiter) }
  })
  if (signal?.aborted) return { issues: [], notes: [] }
  if (result.timedOut) return { issues: [], notes: ['checkcites took too long and was stopped.'] }
  const keys = parseCheckcites(result.stdout)
  if (!keys.unused.length && !keys.undefined.length && result.code !== 0) {
    const detail = (result.stderr || result.stdout).trim().split('\n').pop() || `exit code ${result.code}`
    return { issues: [], notes: [`checkcites failed: ${detail.slice(0, 300)}`] }
  }
  const cited = await findCitations(workspace, index, keys.undefined)
  const entries = new Map(index.bib.map((entry) => [entry.key, entry]))
  const issue = (key, place, message) => ({
    source: 'checkcites', severity: 'warning', file: place?.file ?? null, line: place?.line ?? null,
    column: null, length: null, code: null, message
  })
  return {
    issues: [
      ...keys.undefined.map((key) => issue(key, cited.get(key), `Citation "${key}" is not in the bibliography.`)),
      ...keys.unused.map((key) => issue(key, entries.get(key), `Reference "${key}" is in the bibliography but never cited.`))
    ],
    notes: []
  }
}
