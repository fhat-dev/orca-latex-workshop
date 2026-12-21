// PDF view settings in the browser review: colour filters for reading in the dark.
// EmbedPDF draws pages as bitmaps inside its shadow root, so the filters go into a <style> there,
// on the page images only; comment highlights keep their colours.

const STYLE_ID = 'latex-workshop-pdf-view'

/** The CSS for `pdfView` from the state: nothing, a dark-mode rule, or an unconditional rule. */
export function pdfViewCss({ invertMode, filter } = {}) {
  if (!filter || !['auto', 'always'].includes(invertMode)) return ''
  const rule = `img[draggable="false"][src^="blob:"] { filter: ${filter}; }`
  return invertMode === 'always' ? rule : `@media (prefers-color-scheme: dark) { ${rule} }`
}

/** Brings the viewer's style element in line with `view`; cheap enough for every state poll. */
export function applyPdfView(container, view) {
  const root = container.querySelector('embedpdf-viewer')?.shadowRoot
  if (!root) return
  const css = pdfViewCss(view)
  let style = root.getElementById(STYLE_ID)
  if (!css) {
    style?.remove()
    return
  }
  if (!style) {
    style = document.createElement('style')
    style.id = STYLE_ID
    root.append(style)
  }
  if (style.textContent !== css) style.textContent = css
}
