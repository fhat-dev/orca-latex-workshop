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

const SCROLL_MODES = {
  vertical: { flow: 'continuous', layout: 'vertical' },
  horizontal: { flow: 'continuous', layout: 'horizontal' },
  wrapped: { flow: 'continuous', layout: 'grid', columns: 'auto' },
  page: { flow: 'paged', layout: 'vertical' }
}
// The stage settings a reader changes from the viewer's menus, carried across rebuilds.
const CARRIED = ['flow', 'layout', 'spread', 'columns', 'viewRotation']
const SIDEBAR = 'thumbnails'

/** The configured first view: a stage settings patch, a zoom for `zoomTo`, and the sidebar. */
export function viewDefaults({ zoom = 'default', scrollMode = 'default', spreadMode = 'default', sidebar = false } = {}) {
  const stage = { ...SCROLL_MODES[scrollMode] }
  if (['none', 'odd', 'even'].includes(spreadMode)) stage.spread = spreadMode
  const level = Number(zoom)
  return {
    stage,
    zoom: ['automatic', 'fit-width', 'fit-page'].includes(zoom) ? { mode: zoom } : level > 0 ? level / 100 : null,
    sidebar: sidebar === true
  }
}

/**
 * Keeps a PDF from choosing its own page and zoom. hyperref writes "open at page 1, fit page" into
 * every PDF; the viewer follows it shortly after opening, undoing the view set until then. By now
 * the viewer has queued it, so its jump is refused instead. Links the reader clicks still work.
 */
export function ignoreOpenAction(scope) {
  const actions = scope.get('actions')
  const { policy } = actions.getSettings()
  actions.updateSettings({ policy: { ...policy, goto: { ...policy.goto, lifecycle: 'block' } } })
}

/**
 * Sets up a newly opened document's view: the reader's choices from the document it replaces
 * (a rebuild opens a new one), or the configured defaults for the first one. Zoom and position
 * are restored by the caller's viewpoint, so only the first document takes the default zoom.
 */
export function prepareView({ previous, scope, view }) {
  try {
    const stage = scope.get('stage')
    const defaults = viewDefaults(view)
    if (previous || defaults.zoom) ignoreOpenAction(scope)
    if (previous) {
      const settings = previous.get('stage').getSettings()
      stage.updateSettings(Object.fromEntries(CARRIED.map((key) => [key, settings[key]])))
      if (previous.get('shell').isOpen(SIDEBAR)) scope.get('shell').open(SIDEBAR)
      return
    }
    if (Object.keys(defaults.stage).length) stage.updateSettings(defaults.stage)
    if (defaults.zoom) stage.zoomTo(defaults.zoom)
    if (defaults.sidebar) scope.get('shell').open(SIDEBAR)
  } catch {
    // A view preference must never stop the PDF from showing.
  }
}
