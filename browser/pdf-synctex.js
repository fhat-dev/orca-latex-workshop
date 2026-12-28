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

const DRAG_PX = 4

/**
 * Listens on the element that holds the viewer. `context()` returns `{ viewer, current, trigger,
 * busy }` at click time; `run` queues the request like the page's other actions.
 */
export function installInverseSync(target, { context, request, run, feedback }) {
  let pressed = null
  function onClick(event) {
    // The click that ends a drag selects text; it does not ask for the source.
    if (pressed && Math.hypot(event.clientX - pressed.x, event.clientY - pressed.y) > DRAG_PX) return
    const { viewer, current, trigger, busy } = context()
    if (!viewer || !current || busy || !wantsSync(event, trigger)) return
    const point = pagePointAt(event, { viewer, current })
    if (!point) return
    event.preventDefault()
    void run(async () => {
      const result = await (await request('synctex-inverse', { revision: current.revision, ...point })).json()
      const { file, line } = result.source
      // A double-click selects a word, and a selection holds back the next live PDF.
      if (event.type === 'dblclick') current.scope.get('selection').clear()
      feedback(result.approximate
        ? `Opened ${file} near line ${line}. The file changed since this PDF was built.`
        : `Opened ${file}:${line}`)
    })
  }
  target.addEventListener('pointerdown', (event) => { pressed = { x: event.clientX, y: event.clientY } }, { capture: true })
  target.addEventListener('click', onClick)
  target.addEventListener('dblclick', onClick)
}

const STALE_MS = 10_000
const SEARCH_MS = 2000
const INDICATOR_MS = 2500
let seenTarget
let waitingTarget
let heldMessage = null
let indicator = null

/** Forgets what was followed; for tests. */
export function resetForwardSync() {
  seenTarget = undefined
  waitingTarget = undefined
  heldMessage = null
  indicator = null
}

/** The smallest rect holding every box, in EmbedPDF's `{ x, y, width, height }`. */
export function unionRect(boxes) {
  const x = Math.min(...boxes.map((box) => box.x))
  const y = Math.min(...boxes.map((box) => box.y))
  const right = Math.max(...boxes.map((box) => box.x + box.w))
  const bottom = Math.max(...boxes.map((box) => box.y + box.h))
  return { x, y, width: right - x, height: bottom - y }
}

/** Keeps a rect inside its page: SyncTeX boxes of headings and displays can be wider. */
export function clampToPage(rect, pageBox) {
  if (!pageBox?.contentScale) return rect
  const turned = pageBox.rotation === 1 || pageBox.rotation === 3 || pageBox.rotation === 90 || pageBox.rotation === 270
  const width = (turned ? pageBox.height : pageBox.width) / pageBox.contentScale
  const x = Math.max(0, Math.min(rect.x, width))
  return { ...rect, x, width: Math.max(0, Math.min(rect.x + rect.width, width) - x) }
}

async function clearIndicator() {
  if (!indicator) return
  const { annotations, ref, timer } = indicator
  indicator = null
  clearTimeout(timer)
  await annotations.delete(ref).catch(() => {})
}

/** Whether the target is history: it was old already when the page loaded. */
const isPast = (target) => seenTarget === undefined && waitingTarget !== target.id && Date.now() - target.at > STALE_MS

/**
 * Whether the reader pressed Show in PDF and the page has not followed it yet. A press counts more
 * than a selection or an older version on the page; the target after a build does not.
 */
export function isAsked(target) {
  return Boolean(target) && !target.auto && target.id !== seenTarget && !isPast(target)
}

/**
 * The page and rect of a target. When SyncTeX only knew the block around the line, the words of
 * the line are looked up in the PDF's text: inside the block, or else on the page after it.
 */
export async function placeOnPage(current, target) {
  const block = { page: target.page, rect: unionRect(target.boxes) }
  if (!target.words?.length || !target.areas?.length) return block
  const search = current.scope.get('search')
  const last = target.areas.at(-1).page
  const inBlock = ({ pageIndex, bounds }) => target.areas.some(({ page, top, bottom }) =>
    page === pageIndex + 1 && bounds.y + bounds.height > top - 2 && bounds.y < bottom + 2)
  const signal = AbortSignal.timeout(SEARCH_MS)
  try {
    for (const text of target.words) {
      const hits = (await search.findAll({ text, ignoreWhitespace: true }, { snippets: false, signal })).filter(({ bounds }) => bounds)
      const inside = hits.filter(inBlock)
      const found = inside.length ? inside : hits.filter(({ pageIndex }) => pageIndex === last)
      if (found.length === 1) return { page: found[0].pageIndex + 1, rect: found[0].bounds }
    }
  } catch {
    // Too slow, or a PDF without text: the block is still right.
  }
  return block
}

/**
 * Follows the editor's Show in PDF: scrolls the live PDF to the last forward-search target and
 * marks it briefly. Called on each state poll, after the live revision is shown. `settled` takes
 * back the message that asked for something first.
 */
export async function followForwardSync({ state, current, pinned, busy, feedback, settled }) {
  const sync = state.pdfSync
  const target = sync?.target
  if (!target || target.id === seenTarget) return
  const stale = Date.now() - target.at > STALE_MS
  if (isPast(target)) {
    seenTarget = target.id
    return
  }
  if (pinned || busy) {
    if (waitingTarget !== target.id) {
      waitingTarget = target.id
      heldMessage = busy ? 'Finish or cancel the comment to follow Show in PDF.' : 'Back to live PDF to follow Show in PDF.'
      feedback(heldMessage)
    }
    return
  }
  // Wait for the live revision to load, unless the target is too old to matter.
  // The one after it is as good: its text is at most a little further.
  if (!current || (current.revision !== target.revision && current.revision !== state.latest)) {
    if (stale) {
      seenTarget = target.id
      if (waitingTarget === target.id) feedback('Show in PDF timed out. Press it again.')
    }
    // The page does not load a new PDF while text is selected: say so once.
    else if (waitingTarget !== target.id && current?.scope.get('selection').hasSelection()) {
      waitingTarget = target.id
      heldMessage = 'Clear the PDF selection to follow Show in PDF.'
      feedback(heldMessage)
    }
    return
  }
  seenTarget = target.id
  if (heldMessage) settled?.(heldMessage)
  heldMessage = null
  const stage = current.scope.get('stage')
  const place = await placeOnPage(current, target)
  const index = place.page - 1
  const rect = clampToPage(place.rect, stage.getPageBox(index))
  stage.reveal(index, { rect, behavior: 'smooth', align: { x: 'keep', y: 0.4 } })
  await clearIndicator()
  if (sync.indicator === false) return
  const annotations = current.scope.get('annotation')
  const pad = 2
  const { annotation } = await annotations.create(index, {
    subtype: 'square', color: '#7465d4', interiorColor: '#aa9ced', opacity: 0.3,
    box: { x: rect.x - pad, y: rect.y - pad, width: rect.width + 2 * pad, height: rect.height + 2 * pad }
  })
  const mark = { annotations, ref: annotation.ref }
  mark.timer = setTimeout(() => { if (indicator === mark) void clearIndicator() }, INDICATOR_MS)
  indicator = mark
}
