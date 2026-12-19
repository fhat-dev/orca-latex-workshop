const $ = (id) => document.getElementById(id)
let viewer
let state
let current
let pinned = false
let marking = false
let draft
const drawn = new Map()
let queue = Promise.resolve()

async function request(route, input) {
  const response = await fetch(route, input === undefined ? undefined : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input)
  })
  if (!response.ok) throw new Error((await response.json()).error)
  return response
}

function run(callback) {
  queue = queue.then(callback).catch((error) => {
    $('feedback').textContent = error.message
  })
  return queue
}

function control(label, callback) {
  const button = document.createElement('button')
  button.type = 'button'
  button.textContent = label
  button.addEventListener('click', () => void run(callback))
  return button
}

const embedRect = ({ x, y, w, h }) => ({ x, y, width: w, height: h })
const reviewRect = ({ x, y, width, height }) => ({ x, y, w: width, h: height })

function updateControls() {
  const selection = current?.scope.get('selection')
  $('use-text').disabled = Boolean(draft || marking) || !selection?.hasSelection()
  $('mark-area').disabled = !current || Boolean(draft)
  $('mark-area').textContent = marking ? 'Cancel area' : 'Mark area'
  $('latest').hidden = !pinned
}

function compose(input, annotation) {
  draft = { input, annotation }
  $('draft-anchor').textContent = input.text || `Area on page ${input.page}`
  $('comment').hidden = false
  $('body').focus()
  updateControls()
}

function closeDraft() {
  draft = null
  $('comment').reset()
  $('comment').hidden = true
  updateControls()
}

async function drawComments() {
  const annotations = current.scope.get('annotation')
  for (const comment of state.comments) {
    if (comment.revision !== current.revision || drawn.has(comment.id)) continue
    const markup = comment.quads?.length
    const { annotation } = await annotations.create(comment.page - 1, {
      ...(markup ? { subtype: 'highlight', quadPoints: comment.quads } :
        { subtype: 'square', box: embedRect(comment.rect) }),
      contents: comment.body
    })
    drawn.set(comment.id, annotation.ref)
  }
}

async function show(revision) {
  if (revision === current?.revision) return
  const previous = current
  const stage = previous?.scope.get('stage')
  const viewpoint = stage?.getViewpoint()
  const pageIndex = stage?.getCurrentPageIndex()
  const bytes = new Uint8Array(await (await request('pdf/' + revision)).arrayBuffer())
  const { document } = await viewer.documents.open({ kind: 'bytes', bytes }, { name: state.root })
  const scope = viewer.forDocument(document.id)
  current = { revision, id: document.id, scope }
  scope.get('selection').onChanged(updateControls)
  scope.get('annotation').onCreated(({ annotation }) => {
    if (!marking || current?.id !== document.id || annotation.subtype !== 'square') return
    marking = false
    const page = viewer.documents.getPageIndex(annotation.page, document.id) + 1
    compose({ revision, page, rect: reviewRect(annotation.rect) }, annotation.ref)
  })
  if (viewpoint) scope.get('stage').goToPage(pageIndex, { viewpoint, behavior: 'instant' })
  if (previous) await viewer.documents.close(previous.id)
  drawn.clear()
  updateControls()
}

function reveal(page, rect) {
  current.scope.get('stage').reveal(page - 1, { rect: embedRect(rect), behavior: 'instant' })
}

function renderComments() {
  $('comments').replaceChildren(...state.comments.map((comment) => {
    const item = document.createElement('li')
    const text = document.createElement('p')
    text.textContent = comment.body
    const context = document.createElement('p')
    context.textContent = comment.text || `Area on page ${comment.page}`
    const controls = document.createElement('div')
    controls.className = 'tools'
    controls.append(control('Original PDF', async () => {
      if (draft || marking) throw new Error('Finish or cancel the current annotation first.')
      pinned = true
      await show(comment.revision)
      await drawComments()
      reveal(comment.page, comment.rect)
      updateControls()
    }))
    if (comment.source) {
      controls.append(control('Locate in latest PDF', async () => {
        if (draft || marking) throw new Error('Finish or cancel the current annotation first.')
        const location = await (await request('comment-location', { id: comment.id })).json()
        pinned = false
        await show(location.revision)
        await drawComments()
        reveal(location.page, location.boxes[0])
        $('feedback').textContent = `Page ${location.page} · ${location.source.file}:${location.source.line}`
        updateControls()
      }), control('Open source', async () => {
        const { source } = await (await request('comment-source', { id: comment.id })).json()
        $('feedback').textContent = `Opened ${source.file}:${source.line} in Orca`
      }))
    }
    item.append(text, context, controls)
    return item
  }))
}

let commentsKey
async function refresh() {
  state = await (await request('state')).json()
  $('document').textContent = state.root
  $('status').textContent = state.status === 'failed' ? state.error :
    state.status === 'building' ? 'Compiling…' :
      pinned ? 'Original PDF revision' : state.latest ? 'Live preview' : 'Waiting for the first PDF'
  if (state.latest && !pinned && !marking && !draft && !current?.scope.get('selection').hasSelection()) {
    await show(state.latest)
  }
  if (current) await drawComments()
  const key = JSON.stringify(state.comments)
  if (key !== commentsKey) {
    renderComments()
    commentsKey = key
  }
}

$('use-text').addEventListener('click', () => void run(async () => {
  const selection = current.scope.get('selection')
  const { pages } = selection.getSnapshot()
  if (pages.length !== 1) throw new Error('Select text on a single page.')
  const [{ page, segments }] = pages
  const text = await selection.readText()
  if (!text || !segments.length) throw new Error('Select some PDF text first.')
  compose({
    revision: current.revision,
    page: viewer.documents.getPageIndex(page, current.id) + 1,
    rect: reviewRect(selection.getAnchor().bounds),
    quads: segments.map(({ quad }) => quad),
    text
  })
}))

$('mark-area').addEventListener('click', () => void run(async () => {
  if (marking) {
    marking = false
    await viewer.commands.execute('tool:pointer')
    $('feedback').textContent = ''
    updateControls()
    return
  }
  marking = true
  $('feedback').textContent = 'Drag a rectangle on the PDF.'
  updateControls()
  try {
    await viewer.commands.execute('tool:square')
  } catch (error) {
    marking = false
    updateControls()
    throw error
  }
}))

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && marking) {
    marking = false
    updateControls()
  }
})

$('cancel').addEventListener('click', () => void run(async () => {
  if (draft.annotation) await current.scope.get('annotation').delete(draft.annotation)
  closeDraft()
  await refresh()
}))

$('comment').addEventListener('submit', (event) => {
  event.preventDefault()
  void run(async () => {
    if (!draft) return
    const body = $('body').value.trim()
    const annotation = draft.annotation
    const { comment } = await (await request('comment', { ...draft.input, body })).json()
    current.scope.get('selection').clear()
    closeDraft()
    if (annotation) {
      drawn.set(comment.id, annotation)
      await current.scope.get('annotation').update(annotation, { contents: body })
    }
    $('feedback').textContent = comment.source ? `Saved · ${comment.source.file}:${comment.source.line}` : 'Comment saved'
    await refresh()
  })
})

$('latest').addEventListener('click', () => void run(async () => {
  if (draft || marking) throw new Error('Finish or cancel the current annotation first.')
  pinned = false
  updateControls()
  await refresh()
}))

$('rebuild').addEventListener('click', () => void run(async () => {
  await request('rebuild', {})
  await refresh()
}))

async function poll() {
  await run(refresh)
  setTimeout(poll, 750)
}

try {
  const { default: EmbedPDF } = await import('./embedpdf-sdk/embedpdf.js')
  EmbedPDF.init({
    target: $('embedpdf'),
    locale: 'en',
    onReady(instance) {
      viewer = instance
      void poll()
    }
  })
} catch (error) {
  $('status').textContent = 'EmbedPDF could not load. Run npm ci in the plugin folder.'
  $('feedback').textContent = error.message
}
