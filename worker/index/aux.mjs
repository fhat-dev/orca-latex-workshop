// Reads label and table-of-contents numbers from a build's .aux files.
import { readFile, realpath, stat } from 'node:fs/promises'
import path from 'node:path'
import { isInside } from '../files.mjs'
import { readGroup, scanGroups } from './tex.mjs'

const MAX_AUX_FILES = 200
const MAX_AUX_BYTES = 8 * 1024 * 1024

function plain(value) {
  return value.replace(/\\(?:relax|protect|ignorespaces)\b\s*/g, '').replace(/[{}]/g, '').trim()
}

/**
 * Parses one .aux file's text. Returns `labels` (name → { number, page, type }), `contents`
 * ({ list: 'toc'|'lof'|'lot', type, number, title }), `inputs` (\@input file names) and
 * `sequence` (both, in file order).
 */
export function parseAux(text) {
  const labels = new Map()
  const contents = []
  const inputs = []
  // Contents entries and \@input lines in file order, so chapter entries land in place.
  const sequence = []
  const groups = scanGroups(text)
  const command = /\\(newlabel|@writefile|@input)\b/g
  let match
  while ((match = command.exec(text))) {
    const start = match.index + match[0].length
    if (match[1] === '@input') {
      const file = readGroup(groups, start)
      if (file) {
        inputs.push(file.value.trim())
        sequence.push({ input: file.value.trim() })
      }
      continue
    }
    if (match[1] === 'newlabel') {
      const name = readGroup(groups, start)
      const body = name && readGroup(groups, name.end)
      if (!body) continue
      command.lastIndex = body.end
      const label = name.value.trim()
      if (label.endsWith('@cref')) continue
      const number = readGroup(body.value, 0)
      const page = number && readGroup(body.value, number.end)
      const title = page && readGroup(body.value, page.end)
      const anchor = title && readGroup(body.value, title.end)
      const type = anchor ? /^([a-zA-Z]+)[.*]/.exec(anchor.value.trim())?.[1] : undefined
      labels.set(label, {
        number: number ? plain(number.value) : '',
        page: page ? plain(page.value) : '',
        ...(type ? { type } : {})
      })
      continue
    }
    const list = readGroup(groups, start)
    const entry = list && readGroup(groups, list.end)
    if (!entry) continue
    command.lastIndex = entry.end
    if (!['toc', 'lof', 'lot'].includes(list.value)) continue
    const line = /\\contentsline\s*/.exec(entry.value)
    if (!line) continue
    const type = readGroup(entry.value, line.index + line[0].length)
    const content = type && readGroup(entry.value, type.end)
    if (!content) continue
    const numbered = /^\s*\\numberline\s*/.exec(content.value)
    if (!numbered) continue
    const number = readGroup(content.value, numbered[0].length)
    if (!number) continue
    const item = {
      list: list.value,
      type: type.value.trim(),
      number: plain(number.value),
      title: content.value.slice(number.end)
    }
    contents.push(item)
    sequence.push({ contents: item })
  }
  return { labels, contents, inputs, sequence }
}

/**
 * Reads `file` and every .aux it pulls in with \@input. Missing files give empty results. A
 * document can write any \@input line into its .aux, so only regular files inside the main .aux's
 * folder are read, within a total size budget.
 */
export async function readAux(file, signal) {
  const labels = new Map()
  const contents = []
  const seen = new Set()
  let bytes = 0
  const folder = await realpath(path.dirname(file)).catch(() => null)
  if (!folder) return { labels, contents }
  async function visit(current) {
    if (seen.has(current) || seen.size >= MAX_AUX_FILES || signal?.aborted) return
    seen.add(current)
    const target = await realpath(current).catch(() => null)
    if (!target || !isInside(folder, target)) return
    const info = await stat(target).catch(() => null)
    if (!info?.isFile() || bytes + info.size > MAX_AUX_BYTES) return
    bytes += info.size
    let text
    try {
      text = await readFile(target, 'utf8')
    } catch {
      return
    }
    const parsed = parseAux(text)
    for (const [name, value] of parsed.labels) labels.set(name, value)
    for (const item of parsed.sequence) {
      if (item.contents) contents.push(item.contents)
      // Chapter .aux files sit relative to the output folder of the main .aux.
      else await visit(path.resolve(path.dirname(file), item.input))
    }
  }
  await visit(file)
  return { labels, contents }
}
