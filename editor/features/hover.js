// Hover previews in the LaTeX Review editor (Section 6): \ref, \cite and \includegraphics, plus
// colour swatches (editor/features/colors.js).
// The worker answers `hover.*` panel requests (worker/hover/index.mjs) and returns null when a
// hover setting is off, so no tooltip appears.
import { EditorView, hoverTooltip } from '../vendor/codemirror.mjs'
import { colorSwatchExtension } from './colors.js'
import { argumentAt, CITATION_COMMANDS, cleanTeX, GRAPHICS_COMMANDS, REFERENCE_COMMANDS } from './latex-scan.js'
import { withText } from './request-text.js'

const MAX_ITEMS = 4

function element(tag, className, text) {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text !== undefined) node.textContent = text
  return node
}

function size(bytes) {
  return bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${Math.round(bytes / 1024)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

function locationButton(view, options, file, line) {
  const label = `${file}:${line}`
  // Only TeX files in the worktree open; a search folder may be outside it.
  if (!/\.tex$/i.test(file) || /^(?:[/\\]|[A-Za-z]:)/.test(file)) return element('code', 'cm-latex-hover-location', label)
  const button = element('button', 'cm-latex-hover-location', label)
  button.type = 'button'
  button.title = `Go to ${file}, line ${line}`
  button.addEventListener('click', () => {
    if (file === (options.file() ?? '').split('\\').join('/')) {
      const position = view.state.doc.line(Math.min(line, view.state.doc.lines)).from
      view.dispatch({ selection: { anchor: position }, effects: EditorView.scrollIntoView(position, { y: 'center' }) })
      view.focus()
      return
    }
    void orca.plugin.request('review.openSource', { key: options.key(), file, line }).catch(() => {})
  })
  return button
}

const SAVED_ONLY = 'This file is too large to look in unsaved changes, so its saved text was used.'

function referenceSection(view, options, result, saved) {
  const section = element('section', 'cm-latex-hover-section')
  const heading = element('div', 'cm-latex-hover-heading')
  heading.append(element('strong', '', result.label))
  if (!result.found) {
    section.append(heading, element('div', 'cm-latex-hover-muted', `No \\label{${result.label}} found in this document.`))
    if (saved) section.append(element('div', 'cm-latex-hover-muted', SAVED_ONLY))
    return section
  }
  if (result.number) heading.append(element('span', 'cm-latex-hover-number', result.number))
  heading.append(locationButton(view, options, result.file, result.line))
  section.append(heading)
  if (!result.number) section.append(element('div', 'cm-latex-hover-muted', 'Build the document to see its number.'))
  if (result.lines?.length) {
    const pre = element('pre', 'cm-latex-hover-source')
    pre.textContent = result.lines.map(({ text }) => text).join('\n')
    section.append(pre)
  }
  return section
}

function citationSection(entry) {
  const section = element('section', 'cm-latex-hover-section')
  const heading = element('div', 'cm-latex-hover-heading')
  heading.append(element('strong', '', entry.key))
  if (!entry.found) {
    section.append(heading, element('div', 'cm-latex-hover-muted', 'No bibliography entry with this key.'))
    return section
  }
  heading.append(element('span', 'cm-latex-hover-muted', '@' + entry.type), element('code', 'cm-latex-hover-location', `${entry.file}:${entry.line}`))
  section.append(heading)
  const fields = Object.fromEntries(entry.fields)
  if (fields.title) section.append(element('div', 'cm-latex-hover-title', cleanTeX(fields.title)))
  const people = fields.author ?? fields.editor
  if (people) {
    const names = cleanTeX(people).split(/\s+and\s+/)
    section.append(element('div', '', names.length > 4 ? `${names.slice(0, 3).join('; ')}; et al.` : names.join('; ')))
  }
  const venue = [fields.journal ?? fields.journaltitle ?? fields.booktitle, fields.volume && `vol. ${fields.volume}`,
    fields.number && `no. ${fields.number}`, fields.pages && `pp. ${fields.pages}`, fields.publisher ?? fields.school ?? fields.institution,
    fields.year ?? fields.date].filter(Boolean).map(cleanTeX).join(', ')
  if (venue) section.append(element('div', 'cm-latex-hover-muted', venue))
  const link = fields.doi ? `doi:${fields.doi}` : fields.url ?? (fields.eprint ? `arXiv:${fields.eprint}` : '')
  if (link) section.append(element('div', 'cm-latex-hover-muted', link))
  return section
}

function graphicsSection(result, saved) {
  const section = element('section', 'cm-latex-hover-section')
  if (!result.found) {
    section.append(element('div', 'cm-latex-hover-muted', `No graphics file found for “${result.name}”.`))
    if (saved) section.append(element('div', 'cm-latex-hover-muted', SAVED_ONLY))
    return section
  }
  if (result.url) {
    const image = element('img', 'cm-latex-hover-image')
    image.src = result.url
    image.alt = result.file
    section.append(image)
  }
  const details = [result.file, size(result.size)]
  if (result.page) details.push(`${result.page.width} × ${result.page.height} pt`)
  section.append(element('div', 'cm-latex-hover-muted', details.join(' · ')))
  if (result.message) section.append(element('div', 'cm-latex-hover-muted', result.message))
  return section
}

async function request(name, input) {
  try {
    return await orca.plugin.request(name, input, { timeoutMs: 10_000 })
  } catch {
    return null
  }
}

// What the pointer is on: { kind, from, to, values }.
export function hoverTarget(lineText, offset) {
  const argument = argumentAt(lineText, offset)
  if (!argument) return null
  // \nocite{*} names every entry, not one called `*`.
  const values = (argument.item ? [argument.item] : argument.items.slice(0, MAX_ITEMS)).filter(({ text }) => text !== '*')
  if (!values.length) return null
  const range = argument.item ?? argument
  const target = { from: range.from, to: range.to, values: values.map(({ text }) => text) }
  if (REFERENCE_COMMANDS.test(argument.command)) return { kind: 'ref', ...target }
  if (CITATION_COMMANDS.test(argument.command)) return { kind: 'cite', ...target }
  if (GRAPHICS_COMMANDS.test(argument.command)) {
    return { kind: 'graphics', from: argument.from, to: argument.to, values: [argument.argument.trim()] }
  }
  return null
}

async function content(view, options, target) {
  const key = options.key()
  if (!key) return null
  const sourceFile = options.file() ?? null
  const text = view.state.doc.toString()
  if (target.kind === 'ref') {
    const sections = await Promise.all(target.values.map(async (label) => {
      const input = withText({ key, label, sourceFile }, text)
      const result = await request('hover.ref', input)
      return result && referenceSection(view, options, result, input.text === null)
    }))
    return sections.filter(Boolean)
  }
  if (target.kind === 'cite') {
    const result = await request('hover.cite', { key, keys: target.values })
    return result ? result.entries.map(citationSection) : null
  }
  const input = withText({ key, path: target.values[0], sourceFile }, text)
  const result = await request('hover.graphics', input)
  return result ? [graphicsSection(result, input.text === null)] : null
}

const theme = EditorView.baseTheme({
  '.cm-tooltip:has(> .cm-latex-hover)': { border: 'none', backgroundColor: 'transparent' },
  '.cm-latex-hover': {
    maxWidth: 'min(560px, 90vw)', maxHeight: '360px', overflow: 'auto', padding: '6px 8px',
    fontFamily: 'system-ui, sans-serif', fontSize: '12px', lineHeight: '1.45',
    color: 'var(--orca-popover-foreground, var(--orca-foreground))',
    backgroundColor: 'var(--orca-popover, var(--orca-background))',
    border: '1px solid var(--orca-border, #8884)', borderRadius: '6px'
  },
  '.cm-latex-hover-section + .cm-latex-hover-section': { marginTop: '6px', paddingTop: '6px', borderTop: '1px solid var(--orca-border, #8884)' },
  '.cm-latex-hover-heading': { display: 'flex', gap: '8px', alignItems: 'baseline', flexWrap: 'wrap' },
  '.cm-latex-hover-number': { fontWeight: '600' },
  '.cm-latex-hover-title': { fontStyle: 'italic' },
  '.cm-latex-hover-muted': { color: 'var(--orca-muted-foreground, #888)' },
  '.cm-latex-hover-location': {
    font: 'inherit', fontFamily: 'var(--orca-font-mono, ui-monospace, monospace)', fontSize: '11px',
    color: 'var(--orca-muted-foreground, #888)', background: 'none', border: '0', padding: '0', marginLeft: 'auto'
  },
  'button.cm-latex-hover-location': { cursor: 'pointer', textDecoration: 'underline' },
  '.cm-latex-hover-source': { margin: '4px 0 0', whiteSpace: 'pre-wrap', fontSize: '11px' },
  '.cm-latex-hover-image': { display: 'block', maxWidth: '100%', maxHeight: '260px', margin: '2px 0 4px', background: '#fff' }
})

// options: { key: () => review session key or undefined, file: () => worktree-relative path or undefined }
export function hoverFeatures(options) {
  return [
    theme,
    colorSwatchExtension,
    hoverTooltip(async (view, pos) => {
      const line = view.state.doc.lineAt(pos)
      const target = hoverTarget(line.text, pos - line.from)
      if (!target) return null
      const sections = await content(view, options, target)
      if (!sections?.length) return null
      return {
        pos: line.from + target.from,
        end: line.from + target.to,
        above: true,
        create() {
          const dom = element('div', 'cm-latex-hover')
          dom.append(...sections)
          return { dom }
        }
      }
    }, { hoverTime: 350 })
  ]
}
