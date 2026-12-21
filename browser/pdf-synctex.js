// SyncTeX in the browser review: a modified click (or double-click) on the PDF opens its source
// in Orca. The worker does the SyncTeX lookup; this file only turns a click into a page point.

/** The stage's viewport element on the event's path: the one the size the stage reports. */
function viewportOf(event, stage) {
  const { width, height } = stage.getViewportSize()
  for (const node of event.composedPath()) {
    if (!(node instanceof Element)) continue
    const rect = node.getBoundingClientRect()
    if (Math.abs(rect.width - width) < 1.5 && Math.abs(rect.height - height) < 1.5) return rect
  }
  return null
}

/** The 1-based page and its point (PDF points from the top-left) under a mouse event. */
export function pagePointAt(event, { viewer, current }) {
  const stage = current.scope.get('stage')
  const viewport = viewportOf(event, stage)
  if (!viewport) return null
  const hit = stage.getPageAt({ x: event.clientX - viewport.left, y: event.clientY - viewport.top })
  if (!hit) return null
  return { page: viewer.documents.getPageIndex(hit.ref, current.id) + 1, x: hit.point.x, y: hit.point.y }
}

const wantsSync = (event, trigger) => event.button === 0 && (
  trigger === 'modClick' ? event.type === 'click' && (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey
    : trigger === 'doubleClick' && event.type === 'dblclick')

/**
 * Listens on the element that holds the viewer. `context()` returns `{ viewer, current, trigger,
 * busy }` at click time; `run` queues the request like the page's other actions.
 */
export function installInverseSync(target, { context, request, run, feedback }) {
  function onClick(event) {
    const { viewer, current, trigger, busy } = context()
    if (!viewer || !current || busy || !wantsSync(event, trigger)) return
    const point = pagePointAt(event, { viewer, current })
    if (!point) return
    event.preventDefault()
    void run(async () => {
      const result = await (await request('synctex-inverse', { revision: current.revision, ...point })).json()
      const { file, line } = result.source
      feedback(result.approximate
        ? `Opened ${file} near line ${line}. The file changed since this PDF was built.`
        : `Opened ${file}:${line}`)
    })
  }
  target.addEventListener('click', onClick)
  target.addEventListener('dblclick', onClick)
}
