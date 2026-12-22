// The project index: labels, citations, macros, packages, structure and files of a LaTeX
// project, read from saved files starting at the root document. Shared by completion (Section 5)
// and by lint, hover, outline and navigation in other sections. See the interface in
// proposals §3; fields beyond it are additive.
import { execFile } from 'node:child_process'
import { readdir, readFile, realpath, stat } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { readAux } from './index/aux-file.mjs'
import { parseBib } from './index/bib.mjs'
import {
  cleanTex, commaList, lineAt, lineStarts, normalizeTitle, readCommandName, readGroup, readOptional, scanGroups, squash
} from './index/tex.mjs'
import { isInside } from './files.mjs'
import { resolveSubfileMain } from './subfiles.mjs'

const exec = promisify(execFile)
const MAX_FILES = 1000
const MAX_TOTAL_BYTES = 32 * 1024 * 1024
const KPSEWHICH_MS = 5 * 60_000
// A name kpsewhich may look up: a .bib file, no option-like leading `-`, no folders.
const BARE_NAME = /^[\p{L}\p{N}_][\p{L}\p{N}_.+-]*\.bib$/iu
const MAX_LOOKUPS = 10
const MAX_SEARCH_FOLDERS = 1000
// Names, titles and lists are shorter than this; a longer argument is an unbalanced brace.
const MAX_ARGUMENT = 8192
const kpsewhichAnswers = new Map()
const MAX_TEX_BYTES = 4 * 1024 * 1024
const DEFAULT_BIB_BYTES = 2048 * 1024
const GRAPHIC_EXTENSIONS = ['', '.pdf', '.png', '.jpg', '.jpeg', '.eps', '.svg']
const SECTION_LEVELS = { part: 0, chapter: 1, section: 2, subsection: 3, subsubsection: 4, paragraph: 5, subparagraph: 6 }
const FLOATS = { figure: 'figure', 'figure*': 'figure', table: 'table', 'table*': 'table' }
const SUBFLOATS = new Set(['subfigure', 'subfigure*', 'subtable', 'subtable*'])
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
 * The folders of build-paths.mjs's `searchPaths` as [{ folder, base }]; a trailing `//` adds every
 * subfolder. Files are read only inside `base`: the worktree, or a folder the user's setting names
 * outside it.
 */
async function searchFolders(worktree, dirs) {
  const result = []
  for (const dir of dirs) {
    const top = await realpath(dir).catch(() => null)
    if (!top) continue
    const base = isInside(worktree, top) ? worktree : top
    const queue = [top]
    for (let folder; (folder = queue.shift()) && result.length < MAX_SEARCH_FOLDERS;) {
      result.push({ folder, base })
      if (!/[/\\]{2}$/.test(dir)) break
      const entries = await readdir(folder, { withFileTypes: true }).catch(() => [])
      const names = entries.filter((entry) => entry.isDirectory() && !entry.name.startsWith('.')).map(({ name }) => name).sort()
      queue.push(...names.map((name) => path.join(folder, name)))
    }
  }
  return result
}

/** A path argument without the subfiles package's \subfix{…}. */
const pathArgument = (value) => value.replace(/\\subfix\s*\{([^{}]*)\}/g, '$1').trim()

/**
 * Indexes the project whose main document is `rootFile` (relative to the worktree `root`).
 * Optional: `auxFile` (absolute path of the last build's .aux; defaults to one beside the root),
 * `kpsewhich` (absolute path, to find .bib files outside the worktree), `bibMaxBytes`,
 * `searchDirs` (the buildSearchPaths folders, from build-paths.mjs), `bibCache` (a Map kept between
 * calls, so an unchanged .bib file is parsed once), and `overrides` ({ [worktree-relative path]:
 * text }, e.g. an editor's unsaved buffer, used instead of the saved file; the file must still
 * exist).
 *
 * Paths are relative to the worktree with `/` separators, except files found outside it by
 * kpsewhich (.bib) or in a search folder: those are absolute. The main document of a subfile is
 * read only up to \begin{document} and listed with the kind `preamble`.
 */
export async function indexProject({
  root, rootFile, signal, auxFile, kpsewhich, bibMaxBytes = DEFAULT_BIB_BYTES, searchDirs = [], bibCache, overrides = {}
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
  const relative = (file) => isInside(worktree, file) ? path.relative(worktree, file).split(path.sep).join('/') : file
  const check = () => {
    if (signal?.aborted) throw signal.reason ?? new Error('Indexing was cancelled.')
  }

  let folders
  async function findSearched(names) {
    if (!searchDirs.length) return null
    folders ??= searchFolders(worktree, searchDirs)
    for (const { folder, base } of await folders) {
      for (const name of names) {
        const found = await insideFile(base, path.resolve(folder, name))
        if (found) return found
      }
    }
    return null
  }

  async function resolveTex(name, directories, searchPrefix = '') {
    // TeX tries `name.tex` before `name` unless the name already has an extension.
    const candidates = path.extname(name) ? [name, name + '.tex'] : [name + '.tex', name]
    for (const directory of directories) {
      for (const candidate of candidates) {
        const found = await insideFile(worktree, path.resolve(directory, candidate))
        if (found) return found
      }
    }
    return findSearched(candidates.map((candidate) => path.join(searchPrefix, candidate)))
  }

  let totalBytes = 0
  // Counts headings and floats in document order, across files.
  let order = 0

  async function visit(file, baseDir, from, preamble = false) {
    check()
    if (visited.has(file)) return
    if (visited.size >= MAX_FILES) {
      index.missing.push({ path: relative(file), ...from, reason: 'file limit' })
      return
    }
    visited.add(file)
    index.files.push({ path: relative(file), kind: preamble ? 'preamble' : kindOf(file) })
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
    // The last heading, while nothing but its own \label may follow.
    let heading = null
    const readShort = (pos) => {
      const group = readGroup(groups, pos)
      return group && group.value.length <= MAX_ARGUMENT ? group : null
    }
    const command = /\\([a-zA-Z@]+)(\*?)/g
    // The begin and end code of an environment definition is a template, like a macro's body.
    const skipBodies = (pos) => {
      const begin = readGroup(groups, pos)
      const end = begin && readGroup(groups, begin.end)
      if (begin) command.lastIndex = (end ?? begin).end
    }
    let match
    while ((match = command.exec(text))) {
      const name = match[1]
      const star = match[2]
      const after = match.index + match[0].length
      const line = lineAt(starts, match.index)
      const at = { file: fileRel, line }
      if (heading && name !== 'label' && match.index > heading.end) heading = null

      if (name === 'label') {
        const group = readShort(after)
        if (!group) continue
        const label = group.value.trim()
        if (!label || label.includes('#')) continue
        index.labels.push({ name: label, ...at, context: squash(lines[line - 1], 120) })
        if (heading) {
          if (match.index < heading.end || !text.slice(heading.end, match.index).trim()) heading.section.label = label
          heading = null
        }
        // A float's number belongs to the label after its caption, not to a subfigure's.
        const open = floatStack.at(-1)
        if (open && !open.inner && (!open.float.label || (open.captioned && !open.labelled))) {
          open.float.label = label
          open.labelled = open.captioned
        }
      } else if (Object.hasOwn(SECTION_LEVELS, name)) {
        const short = readOptional(groups, after)
        const title = readGroup(groups, short ? short.end : after)
        if (!title) continue
        const section = {
          level: SECTION_LEVELS[name], title: squash(title.value), ...at,
          starred: Boolean(star), ...(short ? { short: squash(short.value) } : {}), order: order++
        }
        index.sections.push(section)
        heading = { section, end: title.end }
      } else if (name === 'begin' || name === 'end') {
        const group = readShort(after)
        if (!group) continue
        const env = group.value.trim()
        if (preamble && name === 'begin' && env === 'document') break
        const open = floatStack.at(-1)
        if (open && SUBFLOATS.has(env)) open.inner = Math.max(0, open.inner + (name === 'begin' ? 1 : -1))
        if (!Object.hasOwn(FLOATS, env)) continue
        if (name === 'begin') {
          floatStack.push({ float: { kind: FLOATS[env], caption: '', ...at, order: order++ }, inner: 0, captioned: false, labelled: false })
        } else if (open) index.floats.push(floatStack.pop().float)
      } else if (name === 'caption') {
        const short = readOptional(groups, after)
        const caption = readGroup(groups, short ? short.end : after)
        const open = floatStack.at(-1)
        // Lists of figures show the short caption, so `caption` is the short one and `long` the
        // full text.
        if (caption && open && !open.inner) {
          const { float } = open
          open.captioned = true
          open.labelled = false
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
        const spec = macro && readShort(macro.end)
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
        const env = readShort(after)
        if (!env) continue
        const count = readOptional(groups, env.end)
        const fallback = count && readOptional(groups, count.end)
        const args = count ? Number.parseInt(count.value, 10) || 0 : 0
        index.environments.push({
          name: env.value.trim(), args, mandatory: Math.max(0, args - (fallback ? 1 : 0)),
          ...(fallback ? { optional: true } : {}), ...at
        })
        skipBodies((fallback ?? count ?? env).end)
      } else if (DOCUMENT_ENV_DEFINERS.has(name)) {
        const env = readShort(after)
        const spec = env && readShort(env.end)
        if (!spec) continue
        index.environments.push({ name: env.value.trim(), ...documentArgs(spec.value), ...at })
        skipBodies(spec.end)
      } else if (name === 'newtheorem') {
        const env = readShort(after)
        if (env) index.environments.push({ name: env.value.trim(), args: 0, mandatory: 0, theorem: true, ...at })
      } else if (name === 'usepackage' || name === 'RequirePackage') {
        const options = readOptional(groups, after)
        const names = readShort(options ? options.end : after)
        if (!names) continue
        for (const pkg of commaList(names.value)) {
          index.packages.push({ name: pkg, options: options ? squash(options.value) : '', ...at })
        }
      } else if (name === 'documentclass' && !index.documentClass) {
        const options = readOptional(groups, after)
        const cls = readShort(options ? options.end : after)
        // A subfile takes its preamble, and so its class, macros and packages, from its main file.
        if (cls?.value.trim() === 'subfiles' && (preamble || file === rootPath)) {
          const main = await resolveSubfileMain(worktree, file, raw)
          if (main) await visit(path.join(worktree, main), path.dirname(path.join(worktree, main)), at, true)
        }
        if (cls && !index.documentClass) index.documentClass = { name: cls.value.trim(), options: options ? squash(options.value) : '', ...at }
      } else if (name === 'includegraphics') {
        const options = readOptional(groups, after)
        const group = readShort(options ? options.end : after)
        if (!group) continue
        const graphic = { path: pathArgument(group.value), ...at }
        const found = await resolveGraphic(graphic.path, fileDir)
        if (found) graphic.resolved = relative(found)
        index.graphics.push(graphic)
      } else if (name === 'graphicspath') {
        const group = readShort(after)
        if (!group) continue
        for (const [, item] of group.value.matchAll(/\{([^{}]*)\}/g)) {
          const folder = item.trim()
          if (!folder) continue
          index.graphicsPaths.push(folder)
          // From a subfile's main document it is relative to that document, not to the root.
          if (baseDir !== rootDir) {
            index.graphicsPaths.push((path.relative(rootDir, path.resolve(baseDir, folder)).split(path.sep).join('/') || '.') + '/')
          }
        }
      } else if (name === 'bibliography' || name === 'addbibresource' || name === 'addglobalbib') {
        const options = readOptional(groups, after)
        const group = readShort(options ? options.end : after)
        if (!group) continue
        for (const item of commaList(pathArgument(group.value))) {
          bibRequests.push({ name: name === 'bibliography' && !/\.bib$/i.test(item) ? item + '.bib' : item, fileDir, ...at })
        }
      } else if (GLOSSARY_COMMANDS.has(name)) {
        const options = readOptional(groups, after)
        const label = readShort(options ? options.end : after)
        if (!label) continue
        if (name === 'newglossaryentry' || name === 'longnewglossaryentry') {
          const body = readGroup(groups, label.end)
          const fields = body ? keyValues(body.value) : {}
          const long = name === 'longnewglossaryentry' && body ? readGroup(groups, body.end) : null
          index.glossary.push({
            name: label.value.trim(), text: fields.name ?? label.value.trim(),
            description: long ? squash(long.value) : fields.description ?? '', ...at
          })
          if (body) command.lastIndex = (long ?? body).end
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
        let searchPrefix = ''
        if (name === 'import' || name === 'subimport' || name.endsWith('from')) {
          const dir = readShort(after)
          const file = dir && readShort(dir.end)
          if (!file) continue
          const from = name.startsWith('sub') ? fileDir : rootDir
          nextBase = path.resolve(from, dir.value.trim())
          target = file.value.trim()
          directories = [nextBase]
          searchPrefix = path.relative(rootDir, nextBase)
        } else {
          const group = readShort(after)
          if (group) target = pathArgument(group.value)
          else if (name === 'input') {
            // Plain TeX syntax: \input chapter
            const bare = /^[ \t]+([^\s{}\\%]+)/.exec(text.slice(after, after + 300))
            if (bare) target = bare[1]
          }
          if (!target) continue
          directories = name === 'subfile' ? [fileDir, baseDir] : [baseDir, fileDir]
        }
        const found = await resolveTex(target, directories, searchPrefix)
        if (found && !visited.has(found)) {
          index.includes.push({ ...at, name: target, target: relative(found) })
          await visit(found, nextBase, at)
        } else if (!found) index.missing.push({ path: target, ...at })
      }
    }
    for (const { float } of floatStack) index.floats.push(float)
  }

  async function resolveGraphic(name, fileDir) {
    const directories = [rootDir, ...index.graphicsPaths.map((item) => path.resolve(rootDir, item)), fileDir]
    for (const directory of directories) {
      for (const extension of GRAPHIC_EXTENSIONS) {
        const found = await insideFile(worktree, path.resolve(directory, name + extension))
        if (found) return found
      }
    }
    return findSearched(GRAPHIC_EXTENSIONS.map((extension) => name + extension))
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
    found ??= await findSearched([request.name])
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
    const name = relative(found)
    const override = replaced.get(name)
    const version = `${info.size}:${info.mtimeMs}`
    let entries = override === undefined && bibCache?.get(found)?.version === version ? bibCache.get(found).entries : null
    if (!entries) {
      const text = override ?? await readFile(found, 'utf8').catch(() => null)
      if (text === null) continue
      entries = parseBib(text, name)
      // A file written just now may change again within the same timestamp.
      if (override === undefined && Date.now() - info.mtimeMs > 2000) bibCache?.set(found, { version, entries })
    }
    index.bibFiles.push(name)
    index.files.push({ path: name, kind: 'bib' })
    // A large .bib can hold more entries than a spread call accepts as arguments.
    for (const entry of entries) index.bib.push(entry)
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

/** Whether the words of `title` outside its commands appear in order in the normalised `entry`. */
function fitsTitle(title, entry) {
  let from = 0
  for (const words of title.split(/\\[a-zA-Z@]+/).map(normalizeTitle)) {
    const at = entry.indexOf(words, from)
    if (at < 0) return false
    from = at + words.length
  }
  return true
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
  const labelNumbers = new Map(index.labels.map(({ name, number }) => [name, number]))
  const byList = (list, type) => contents.filter((item) => item.list === list && item.type === type)
  const match = (items, entries, titleOf) => {
    const titles = items.map((item) => normalizeTitle(titleOf(item)))
    const numbers = items.map((item) => labelNumbers.get(item.label))
    // Where each title and each label's number occurs last: an entry named by a later item is not
    // available to an earlier one that is not in the build yet.
    const lastTitle = new Map(titles.map((title, i) => [title, i]))
    const lastNumber = new Map(numbers.map((number, i) => [number, i]))
    const claimed = entries.map(({ title, number }) => ({ title: normalizeTitle(title), number }))
    const ours = (entry, i) => !(lastNumber.get(entry.number) > i)
    let next = 0
    items.forEach((item, i) => {
      let found = numbers[i] ? claimed.findIndex(({ number }, at) => at >= next && number === numbers[i]) : -1
      if (found < 0) found = claimed.findIndex((entry, at) => at >= next && entry.title === titles[i] && ours(entry, i))
      // Titles built from macros cannot be compared; trust the order when the plain words fit.
      if (found < 0 && next < entries.length && titleOf(item).includes('\\') && ours(claimed[next], i) &&
          !(lastTitle.get(claimed[next].title) > i) && fitsTitle(titleOf(item), claimed[next].title)) found = next
      if (found < 0) return
      item.number = entries[found].number
      next = found + 1
    })
  }
  for (const [name, level] of Object.entries(SECTION_LEVELS)) {
    const items = index.sections.filter((section) => section.level === level && !section.starred)
    match(items, byList('toc', name), (section) => section.short ?? section.title)
  }
  for (const kind of ['figure', 'table']) {
    const items = index.floats.filter((float) => float.kind === kind)
    match(items, byList(kind === 'figure' ? 'lof' : 'lot', kind), (float) => float.caption)
    for (const float of items) {
      const number = labelNumbers.get(float.label)
      if (number) float.number = number
    }
  }
}
