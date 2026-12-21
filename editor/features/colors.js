// Colour swatches before xcolor arguments in the LaTeX Review editor (Section 6, setting
// `hoverColorSwatches`, off by default).
import { Compartment, Decoration, EditorView, ViewPlugin, WidgetType } from '../vendor/codemirror.mjs'
import { colorSwatches, definedColors } from './latex-scan.js'

class Swatch extends WidgetType {
  constructor(css) {
    super()
    this.css = css
  }

  eq(other) { return other.css === this.css }

  toDOM() {
    const swatch = document.createElement('span')
    swatch.className = 'cm-latex-swatch'
    swatch.style.backgroundColor = this.css
    swatch.setAttribute('aria-hidden', 'true')
    return swatch
  }

  ignoreEvent() { return false }
}

const css = (color) => `rgb(${color.map((value) => Math.round(value * 255)).join(' ')})`

function decorations(view, named) {
  const widgets = []
  for (const { from, to } of view.visibleRanges) {
    for (let position = from; position <= to;) {
      const line = view.state.doc.lineAt(position)
      if (line.text.includes('color')) {
        for (const { at, color } of colorSwatches(line.text, named)) {
          widgets.push(Decoration.widget({ widget: new Swatch(css(color)), side: -1 }).range(line.from + at))
        }
      }
      position = line.to + 1
    }
  }
  return Decoration.set(widgets, true)
}

const plugin = ViewPlugin.fromClass(class {
  constructor(view) {
    this.named = definedColors(view.state.doc.toString())
    this.decorations = decorations(view, this.named)
  }

  update(update) {
    if (update.docChanged) this.named = definedColors(update.state.doc.toString())
    if (update.docChanged || update.viewportChanged) this.decorations = decorations(update.view, this.named)
  }
}, { decorations: (value) => value.decorations })

const theme = EditorView.baseTheme({
  '.cm-latex-swatch': {
    display: 'inline-block', width: '0.75em', height: '0.75em', margin: '0 2px', verticalAlign: '-0.05em',
    border: '1px solid var(--orca-border, #8888)', borderRadius: '2px'
  }
})

const slot = new Compartment()

// Follows the setting: swatches appear and disappear without reopening the editor.
const setting = ViewPlugin.define((view) => {
  const settings = globalThis.orca?.settings
  let shown = false
  let disposed = false
  const apply = async () => {
    const show = (await settings.get('hoverColorSwatches').catch(() => false)) === true
    if (disposed || show === shown) return
    shown = show
    view.dispatch({ effects: slot.reconfigure(show ? [plugin, theme] : []) })
  }
  const subscription = settings?.onDidChange(() => void apply())
  if (settings) void apply()
  return {
    destroy() {
      disposed = true
      subscription?.dispose()
    }
  }
})

export const colorSwatchExtension = [slot.of([]), setting]
