// The project index: labels, citations, macros, packages, structure and files of a LaTeX
// project, read from saved files starting at the root document. Shared by completion (Section 5)
// and by lint, hover, outline and navigation in other sections. See the interface in
// proposals §3; fields beyond it are additive.
import { execFile } from 'node:child_process'
import { readFile, realpath, stat } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { readAux } from './index/aux.mjs'
import { parseBib } from './index/bib.mjs'
import {
  cleanTex, commaList, lineAt, lineStarts, normalizeTitle, readCommandName, readGroup, readOptional, scanGroups, squash
} from './index/tex.mjs'
import { isInside } from './files.mjs'

const exec = promisify(execFile)
const MAX_FILES = 1000
const MAX_TOTAL_BYTES = 32 * 1024 * 1024
const KPSEWHICH_MS = 5 * 60_000
// A name kpsewhich may look up: a .bib file, no option-like leading `-`, no folders.
const BARE_NAME = /^[\p{L}\p{N}_][\p{L}\p{N}_.+-]*\.bib$/iu
const MAX_LOOKUPS = 10
const kpsewhichAnswers = new Map()
const MAX_TEX_BYTES = 4 * 1024 * 1024
const DEFAULT_BIB_BYTES = 2048 * 1024
const GRAPHIC_EXTENSIONS = ['', '.pdf', '.png', '.jpg', '.jpeg', '.eps', '.svg']
const SECTION_LEVELS = { part: 0, chapter: 1, section: 2, subsection: 3, subsubsection: 4, paragraph: 5, subparagraph: 6 }
const FLOATS = { figure: 'figure', 'figure*': 'figure', table: 'table', 'table*': 'table' }
const MACRO_DEFINERS = new Set(['newcommand', 'renewcommand', 'providecommand', 'DeclareRobustCommand'])
const DOCUMENT_DEFINERS = new Set(['NewDocumentCommand', 'RenewDocumentCommand', 'ProvideDocumentCommand', 'DeclareDocumentCommand'])
const ENV_DEFINERS = new Set(['newenvironment', 'renewenvironment'])
const DOCUMENT_ENV_DEFINERS = new Set(['NewDocumentEnvironment', 'RenewDocumentEnvironment', 'ProvideDocumentEnvironment', 'DeclareDocumentEnvironment'])
const INCLUDES = new Set(['input', 'include', 'subfile', 'InputIfFileExists', 'import', 'subimport',
  'inputfrom', 'subinputfrom', 'includefrom', 'subincludefrom'])
const GLOSSARY_COMMANDS = new Set(['newglossaryentry', 'newacronym', 'newabbreviation', 'longnewglossaryentry'])

function kindOf(file) {
  const extension = path.extname(file).toLowerCase()
  if (extension === '.tex' || extension === '.ltx') return 'tex'
  if (extension === '.bib') return 'bib'
  if (extension === '.cls') return 'cls'
  if (extension === '.sty') return 'sty'
  return 'other'
}

/** Counts arguments in an xparse spec such as `s m O{x} m`. */
export function documentArgs(spec) {
  const stripped = spec.replace(/\{[^{}]*\}/g, '').replace(/[rRdDeE]\S\S/g, 'o').replace(/[tT]\S/g, 'o')
  const mandatory = (stripped.match(/[mvb]/g) ?? []).length
  const optional = (stripped.match(/[oOsgG]/g) ?? []).length
  return { args: mandatory + optional, mandatory, ...(optional ? { optional: true } : {}) }
}

function keyValues(text) {
  const values = {}
  let depth = 0
  let current = ''
  const items = []
  for (const char of text) {
    if (char === '{') depth += 1
    else if (char === '}') depth -= 1
    if (char === ',' && depth === 0) {
      items.push(current)
      current = ''
    } else current += char
  }
  items.push(current)
  for (const item of items) {
    const at = item.indexOf('=')
    if (at < 0) continue
    values[item.slice(0, at).trim().toLowerCase()] = squash(item.slice(at + 1).trim().replace(/^\{([\s\S]*)\}$/, '$1'))
  }
  return values
}

async function insideFile(worktree, candidate) {
  if (!isInside(worktree, candidate)) return null
  const target = await realpath(candidate).catch(() => null)
  if (!target || !isInside(worktree, target)) return null
  const info = await stat(target).catch(() => null)
  return info?.isFile() ? target : null
}

/**
 * Indexes the project whose main document is `rootFile` (relative to the worktree `root`).
 * Optional: `auxFile` (absolute path of the last build's .aux; defaults to one beside the root),
 * `kpsewhich` (absolute path, to find .bib files outside the worktree), `bibMaxBytes`, and
 * `overrides` ({ [worktree-relative path]: text }, e.g. an editor's unsaved buffer, used instead of
 * the saved file; the file must still exist).
 *
 * Paths are relative to the worktree with `/` separators, except a .bib file that only kpsewhich
 * found outside the worktree: its `files`, `bibFiles` and `bib[].file` entries are absolute.
 */
export async function indexProject({
  root, rootFile, signal, auxFile, kpsewhich, bibMaxBytes = DEFAULT_BIB_BYTES, overrides = {}
}) {
  const worktree = await realpath(root)
  const rootPath = await insideFile(worktree, path.resolve(worktree, rootFile))
  if (!rootPath) throw new Error('The LaTeX root document is not a file inside this worktree.')
  const rootDir = path.dirname(rootPath)
  const index = {
    files: [], labels: [], bib: [], macros: [], packages: [], sections: [], floats: [], graphics: [],
    glossary: [], environments: [], graphicsPaths: [], documentClass: null, bibFiles: [], missing: [],
    includes: []
  }
  const replaced = new Map(Object.entries(overrides ?? {})
    .filter(([, text]) => typeof text === 'string')
    .map(([name, text]) => [name.split(path.sep).join('/').replace(/^\.\//, ''), text]))
  const visited = new Set()
  const bibRequests = []
  const relative = (file) => path.relative(worktree, file).split(path.sep).join('/')
  const check = () => {
    if (signal?.aborted) throw signal.reason ?? new Error('Indexing was cancelled.')
  }

  async function resolveTex(name, directories) {
    // TeX tries `name.tex` before `name` unless the name already has an extension.
    const candidates = path.extname(name) ? [name, name + '.tex'] : [name + '.tex', name]
    for (const directory of directories) {
      for (const candidate of candidates) {
        const found = await insideFile(worktree, path.resolve(directory, candidate))
        if (found) return found
      }
    }
    return null
  }

  let totalBytes = 0

  async function visit(file, baseDir, from) {
    check()
    if (visited.has(file)) return
    if (visited.size >= MAX_FILES) {
      index.missing.push({ path: relative(file), ...from, reason: 'file limit' })
      return
    }
    visited.add(file)
    index.files.push({ path: relative(file), kind: kindOf(file) })
    const override = replaced.get(relative(file))
    const info = override === undefined ? await stat(file).catch(() => null) : { size: override.length }
    if (!info) return
    if (info.size > MAX_TEX_BYTES || totalBytes + info.size > MAX_TOTAL_BYTES) {
      index.missing.push({ path: relative(file), ...from, reason: 'too large' })
      return
    }
    totalBytes += info.size
    const raw = override ?? await readFile(file, 'utf8').catch(() => null)
    if (raw === null) return
    const text = cleanTex(raw)
    // One table per file: a child file parsed during an await gets its own.
    const groups = scanGroups(text)
    const starts = lineStarts(text)
    const fileRel = relative(file)
    const fileDir = path.dirname(file)
    const lines = text.split('\n')
    const floatStack = []
    const command = /\\([a-zA-Z@]+)(\*?)/g
    let match
    while ((match = command.exec(text))) {
      const name = match[1]
      const star = match[2]
      const after = match.index + match[0].length
      const line = lineAt(starts, match.index)
      const at = { file: fileRel, line }

      if (name === 'label') {
        const group = readGroup(groups, after)
        if (!group) continue
        const label = group.value.trim()
        if (!label || label.includes('#')) continue
        index.labels.push({ name: label, ...at, context: squash(lines[line - 1], 120) })
        const float = floatStack.at(-1)
        if (float && !float.label) float.label = label
      } else if (Object.hasOwn(SECTION_LEVELS, name)) {
        const short = readOptional(groups, after)
        const title = readGroup(groups, short ? short.end : after)
        if (!title) continue
        index.sections.push({
          level: SECTION_LEVELS[name], title: squash(title.value), ...at,
          starred: Boolean(star), ...(short ? { short: squash(short.value) } : {})
        })
      } else if (name === 'begin' || name === 'end') {
        const group = readGroup(groups, after)
        if (!group) continue
        const env = group.value.trim()
        if (!Object.hasOwn(FLOATS, env)) continue
        if (name === 'begin') floatStack.push({ kind: FLOATS[env], caption: '', ...at })
        else {
          const float = floatStack.pop()
          if (float) index.floats.push(float)
        }
      } else if (name === 'caption') {
        const short = readOptional(groups, after)
        const caption = readGroup(groups, short ? short.end : after)
        const float = floatStack.at(-1)
        // With subfigures the main caption usually comes last, so the last one wins. Lists of
        // figures show the short caption, so `caption` is the short one and `long` the full text.
        if (caption && float) {
          float.caption = squash(short ? short.value : caption.value)
          if (short) float.long = squash(caption.value)
          else delete float.long
        }
      } else if (MACRO_DEFINERS.has(name)) {
        const macro = readCommandName(groups, after)
        if (!macro) continue
        const count = readOptional(groups, macro.end)
        const fallback = count && readOptional(groups, count.end)
        const body = readGroup(groups, (fallback ?? count ?? macro).end)
        const args = count ? Number.parseInt(count.value, 10) || 0 : 0
        index.macros.push({
          name: macro.value.slice(1), args, mandatory: Math.max(0, args - (fallback ? 1 : 0)),
          ...(fallback ? { optional: true } : {}), definition: body ? squash(body.value, 200) : '', ...at
        })
        // Labels and sections inside a definition are templates, not document content.
        if (body) command.lastIndex = body.end
      } else if (DOCUMENT_DEFINERS.has(name)) {
        const macro = readCommandName(groups, after)
        const spec = macro && readGroup(groups, macro.end)
        if (!spec) continue
        const body = readGroup(groups, spec.end)
        index.macros.push({
          name: macro.value.slice(1), ...documentArgs(spec.value), definition: body ? squash(body.value, 200) : '', ...at
        })
        if (body) command.lastIndex = body.end
      } else if (name === 'DeclareMathOperator') {
        const macro = readCommandName(groups, after)
        const body = macro && readGroup(groups, macro.end)
        if (macro) index.macros.push({ name: macro.value.slice(1), args: 0, mandatory: 0, definition: body ? squash(body.value, 200) : '', ...at })
      } else if (name === 'def' || name === 'gdef' || name === 'edef' || name === 'xdef') {
        const token = /^\s*\\([a-zA-Z@]+)([^{]*)\{/.exec(text.slice(after, after + 300))
        if (!token) continue
        const body = readGroup(groups, after + token[0].length - 1)
        const args = (token[2].match(/#\d/g) ?? []).length
        index.macros.push({ name: token[1], args, mandatory: args, definition: body ? squash(body.value, 200) : '', ...at })
        if (body) command.lastIndex = body.end
      } else if (ENV_DEFINERS.has(name)) {
        const env = readGroup(groups, after)
        if (!env) continue
        const count = readOptional(groups, env.end)
        const fallback = count && readOptional(groups, count.end)
        const args = count ? Number.parseInt(count.value, 10) || 0 : 0
        index.environments.push({
          name: env.value.trim(), args, mandatory: Math.max(0, args - (fallback ? 1 : 0)),
          ...(fallback ? { optional: true } : {}), ...at
        })
      } else if (DOCUMENT_ENV_DEFINERS.has(name)) {
        const env = readGroup(groups, after)
        const spec = env && readGroup(groups, env.end)
        if (spec) index.environments.push({ name: env.value.trim(), ...documentArgs(spec.value), ...at })
      } else if (name === 'newtheorem') {
        const env = readGroup(groups, after)
        if (env) index.environments.push({ name: env.value.trim(), args: 0, mandatory: 0, theorem: true, ...at })
      } else if (name === 'usepackage' || name === 'RequirePackage') {
        const options = readOptional(groups, after)
        const names = readGroup(groups, options ? options.end : after)
        if (!names) continue
        for (const pkg of commaList(names.value)) {
          index.packages.push({ name: pkg, options: options ? squash(options.value) : '', ...at })
        }
      } else if (name === 'documentclass' && !index.documentClass) {
        const options = readOptional(groups, after)
        const cls = readGroup(groups, options ? options.end : after)
        if (cls) index.documentClass = { name: cls.value.trim(), options: options ? squash(options.value) : '', ...at }
      } else if (name === 'includegraphics') {
        const options = readOptional(groups, after)
        const group = readGroup(groups, options ? options.end : after)
        if (!group) continue
        const graphic = { path: group.value.trim(), ...at }
        const found = await resolveGraphic(graphic.path, fileDir)
        if (found) graphic.resolved = relative(found)
        index.graphics.push(graphic)
      } else if (name === 'graphicspath') {
        const group = readGroup(groups, after)
        if (!group) continue
        for (const item of group.value.matchAll(/\{([^{}]*)\}/g)) {
          if (item[1].trim()) index.graphicsPaths.push(item[1].trim())
        }
      } else if (name === 'bibliography' || name === 'addbibresource' || name === 'addglobalbib') {
        const options = readOptional(groups, after)
        const group = readGroup(groups, options ? options.end : after)
        if (!group) continue
        for (const item of commaList(group.value)) {
          bibRequests.push({ name: name === 'bibliography' && !/\.bib$/i.test(item) ? item + '.bib' : item, fileDir, ...at })
        }
      } else if (GLOSSARY_COMMANDS.has(name)) {
        const options = readOptional(groups, after)
        const label = readGroup(groups, options ? options.end : after)
        if (!label) continue
        if (name === 'newglossaryentry' || name === 'longnewglossaryentry') {
          const body = readGroup(groups, label.end)
          const fields = body ? keyValues(body.value) : {}
          const long = name === 'longnewglossaryentry' && body ? readGroup(groups, body.end) : null
          index.glossary.push({
            name: label.value.trim(), text: fields.name ?? label.value.trim(),
            description: long ? squash(long.value) : fields.description ?? '', ...at
          })
        } else {
          const short = readGroup(groups, label.end)
          const long = short && readGroup(groups, short.end)
          index.glossary.push({
            name: label.value.trim(), text: short ? squash(short.value) : label.value.trim(),
            description: long ? squash(long.value) : '', acronym: true, ...at
          })
        }
      } else if (INCLUDES.has(name)) {
        let target
        let directories
        let nextBase = baseDir
        if (name === 'import' || name === 'subimport' || name.endsWith('from')) {
          const dir = readGroup(groups, after)
          const file = dir && readGroup(groups, dir.end)
          if (!file) continue
          const from = name.startsWith('sub') ? fileDir : rootDir
          nextBase = path.resolve(from, dir.value.trim())
          target = file.value.trim()
          directories = [nextBase]
        } else {
          const group = readGroup(groups, after)
          if (group) target = group.value.trim()
          else if (name === 'input') {
            // Plain TeX syntax: \input chapter
            const bare = /^[ \t]+([^\s{}\\%]+)/.exec(text.slice(after, after + 300))
            if (bare) target = bare[1]
          }
          if (!target) continue
          directories = name === 'subfile' ? [fileDir, baseDir] : [baseDir, fileDir]
        }
        const found = await resolveTex(target, directories)
        if (found && !visited.has(found)) {
          index.includes.push({ ...at, target: relative(found) })
          await visit(found, nextBase, at)
        } else if (!found) index.missing.push({ path: target, ...at })
      }
    }
    for (const float of floatStack) index.floats.push(float)
  }

  async function resolveGraphic(name, fileDir) {
    const directories = [...index.graphicsPaths.map((item) => path.resolve(rootDir, item)), rootDir, fileDir]
    for (const directory of directories) {
      for (const extension of GRAPHIC_EXTENSIONS) {
        const found = await insideFile(worktree, path.resolve(directory, name + extension))
        if (found) return found
      }
    }
    return null
  }

  await visit(rootPath, rootDir)

  const bibSeen = new Set()
  let lookups = 0
  for (const request of bibRequests) {
    check()
    let found = null
    for (const directory of [rootDir, request.fileDir]) {
      found = await insideFile(worktree, path.resolve(directory, request.name))
      if (found) break
    }
    let limited = false
    if (!found && kpsewhich && BARE_NAME.test(request.name)) {
      const cached = cachedLookUp(kpsewhich, request.name)
      if (cached !== undefined) found = cached
      else if (lookups < MAX_LOOKUPS) {
        lookups += 1
        found = await lookUp(kpsewhich, request.name)
      } else limited = true
    }
    const at = { file: request.file, line: request.line }
    if (!found) {
      index.missing.push({ path: request.name, ...at, ...(limited ? { reason: 'lookup limit' } : {}) })
      continue
    }
    if (bibSeen.has(found)) continue
    bibSeen.add(found)
    const info = await stat(found).catch(() => null)
    if (!info?.isFile()) {
      index.missing.push({ path: request.name, ...at })
      continue
    }
    if (info.size > bibMaxBytes) {
      index.missing.push({ path: request.name, ...at, reason: 'too large' })
      continue
    }
    const name = isInside(worktree, found) ? relative(found) : found
    const text = replaced.get(name) ?? await readFile(found, 'utf8').catch(() => null)
    if (text === null) continue
    index.bibFiles.push(name)
    index.files.push({ path: name, kind: 'bib' })
    // A large .bib can hold more entries than a spread call accepts as arguments.
    for (const entry of parseBib(text, name)) index.bib.push(entry)
  }

  /** A recent kpsewhich answer (a path or null), or undefined when there is none. */
  function cachedLookUp(program, name) {
    const cached = kpsewhichAnswers.get([program, rootDir, name].join('\0'))
    return cached && Date.now() - cached.time < KPSEWHICH_MS ? cached.result : undefined
  }

  async function lookUp(program, name) {
    const key = [program, rootDir, name].join('\0')
    const result = await exec(program, [name], { cwd: rootDir, timeout: 5000, signal })
      .then(({ stdout }) => stdout.trim().split('\n')[0] || null, () => null)
    // kpsewhich may answer relative to its working folder.
    const absolute = result ? path.resolve(rootDir, result) : null
    if (!signal?.aborted) {
      const now = Date.now()
      for (const [name, answer] of kpsewhichAnswers) if (now - answer.time >= KPSEWHICH_MS) kpsewhichAnswers.delete(name)
      kpsewhichAnswers.set(key, { time: now, result: absolute })
    }
    return absolute
  }

  check()
  const aux = auxFile ?? path.join(rootDir, path.basename(rootPath, path.extname(rootPath)) + '.aux')
  addNumbers(index, await readAux(aux, signal))
  return index
}

/** Copies numbers from parsed .aux data onto labels, sections and floats. */
export function addNumbers(index, { labels, contents }) {
  if (!labels.size && !contents.length) return
  for (const label of index.labels) {
    const entry = labels.get(label.name)
    if (!entry) continue
    if (entry.number) label.number = entry.number
    if (entry.page) label.page = entry.page
    if (entry.type) label.type = entry.type
  }
  const levelNames = Object.entries(SECTION_LEVELS)
  const byList = (list, type) => contents.filter((item) => item.list === list && item.type === type)
  const match = (items, entries, titleOf) => {
    let next = 0
    for (const item of items) {
      const title = titleOf(item)
      const wanted = normalizeTitle(title)
      let found = -1
      for (let i = next; i < entries.length; i += 1) {
        if (normalizeTitle(entries[i].title) === wanted) {
          found = i
          break
        }
      }
      // Titles built from macros cannot be compared; trust the order then.
      if (found < 0 && title.includes('\\') && next < entries.length) found = next
      if (found < 0) continue
      item.number = entries[found].number
      next = found + 1
    }
  }
  for (const [name, level] of levelNames) {
    const items = index.sections.filter((section) => section.level === level && !section.starred)
    match(items, byList('toc', name), (section) => section.short ?? section.title)
  }
  const labelled = new Map(index.labels.map((label) => [label.name, label]))
  for (const kind of ['figure', 'table']) {
    const items = index.floats.filter((float) => float.kind === kind)
    match(items, byList(kind === 'figure' ? 'lof' : 'lot', kind), (float) => float.caption)
    for (const float of items) {
      const number = float.label && labelled.get(float.label)?.number
      if (number) float.number = number
    }
  }
}
