import { createViewer } from './viewer.js'

const $ = (id) => document.getElementById(id)
const scroller = $('pdf')
const viewer = createViewer({
  scroller, pageInput: $('page'), pageCount: $('count'), zoomLabel: $('zoom-fit')
})
const selected = new Set()
let state
let detailsKey
let display = 'live'
let displayed
let displayQueue = Promise.resolve()
let anchor
let drag
let busy = false

function element(tag, text) {
  const node = document.createElement(tag)
  if (text !== undefined) node.textContent = text
  return node
}

function button(text, action) {
  const node = element('button', text)
  node.type = 'button'
  node.addEventListener('click', action)
  return node
}

async function fetchResponse(route, options) {
  const response = await fetch(route, options)
  if (!response.ok) throw new Error((await response.json()).error ?? response.statusText)
  return response
}

function showPdf(comment) {
  const wanted = display === 'live' ? state?.latest && 'pdf/' + state.latest : display
  if (!wanted) return Promise.resolve()
  const displayMode = display
  const job = async () => {
    if (displayMode !== display) return
    if (displayed !== wanted) {
      const response = await fetchResponse(wanted)
      if (displayMode !== display) return
      await viewer.show(new Uint8Array(await response.arrayBuffer()))
      displayed = wanted
    }
    if (comment && displayMode === display) {
      mark(comment.page, comment.rect)
      viewer.reveal(comment.page, [comment.rect])
    }
  }
  const next = displayQueue.then(job)
  displayQueue = next.catch((error) => { $('feedback').textContent = error.message })
  return next
}

function pdfMode(mode, label, comment) {
  display = mode
  $('historical').hidden = mode === 'live'
  $('revision-label').textContent = label
  void showPdf(comment).catch(() => {})
}

function renderDetails() {
  const comments = state.comments.map((comment) => {
    const item = element('li')
    const choose = element('input')
    choose.type = 'checkbox'
    choose.checked = selected.has(comment.id)
    choose.setAttribute('aria-label', 'Select comment: ' + comment.body)
    choose.addEventListener('change', () => {
      if (choose.checked) selected.add(comment.id)
      else selected.delete(comment.id)
      $('send-button').disabled = selected.size === 0 || busy
    })
    item.append(choose, button('Page ' + comment.page, () =>
      pdfMode('pdf/' + comment.revision, 'PDF revision for this comment', comment)))
    if (comment.text) item.append(element('blockquote', comment.text))
    item.append(element('p', comment.body))
    if (comment.source) item.append(element('small', `${comment.source.file}:${comment.source.line}`))
    return item
  })
  $('comments').replaceChildren(...comments)

  const proposals = state.proposals.map((proposal) => {
    const node = element('article')
    const status = { waiting: 'Waiting for agent', ready: 'Ready for review', replied: 'Agent replied', accepted: 'Accepted',
      discarded: 'Discarded', error: 'Agent launch incomplete', preparing: 'Preparing review' }
    node.append(element('p', status[proposal.status] ?? proposal.status))
    if (proposal.error) node.append(element('p', proposal.error))
    if (proposal.cleanup?.reason) node.append(element('p', proposal.cleanup.reason))
    for (const reply of proposal.replies ?? []) node.append(element('p', reply.text))
    if (proposal.acceptanceUncertain) {
      node.append(button('Recheck acceptance', () => action('recheck-acceptance', { id: proposal.id }, 'Checking saved files…')))
    } else if (['waiting', 'ready', 'error', 'replied'].includes(proposal.status)) {
      node.append(button('Build proposal', () => action('collect', { id: proposal.id }, 'Building proposal…')))
      node.append(button('Discard', () => action('discard', { id: proposal.id }, 'Closing proposal…')))
    }
    if (proposal.discuss) node.append(button('Discuss in Orca', () => action('discuss', { id: proposal.id }, 'Opening Orca…')))
    if (proposal.cleanup?.state === 'retained') {
      node.append(button('Retry cleanup', () => action('cleanup', { id: proposal.id }, 'Checking the review worktree…')))
    }
    if (proposal.cleanup?.confirmAbsent) node.append(button('Confirm creation stopped', () =>
      action('cleanup', { id: proposal.id, confirmAbsent: true }, 'Checking for a review child…')))
    if (proposal.capture) {
      node.append(button('View proposed PDF', () =>
        pdfMode(`proposal-pdf/${proposal.id}/${proposal.capture}`, 'Proposed PDF')))
      node.append(element('pre', proposal.diff))
      if (proposal.diffTruncated) {
        const download = element('a', 'Download the full patch')
        download.href = `proposal-patch/${proposal.id}/${proposal.capture}`
        node.append(download)
      }
    }
    if (proposal.status === 'ready') {
      const label = element('label')
      const saved = element('input')
      saved.type = 'checkbox'
      label.append(saved, ' I saved my edits in Orca')
      const accept = button('Accept proposal', () => {
        if (saved.checked) void action('accept', { id: proposal.id, capture: proposal.capture }, 'Applying proposal…')
      })
      accept.disabled = true
      saved.addEventListener('change', () => { accept.disabled = !saved.checked })
      const controls = element('p')
      controls.append(label, document.createElement('br'), accept)
      node.append(controls)
    }
    return node
  })
  $('proposals').replaceChildren(...proposals)
}

async function refresh() {
  state = await (await fetchResponse('state')).json()
  $('document').textContent = state.workspace + ' / ' + state.root
  $('status').textContent = state.watchError ?? ({
    idle: state.latest ? 'Showing the last compiled PDF' : 'Click Rebuild to compile the PDF',
    building: 'Building PDF…',
    ready: state.autoCompile ? 'Live preview · watching saved files' : 'Preview ready · manual builds',
    failed: (state.latest ? 'Build failed · showing the last good PDF' : 'Build failed') + (state.error ? ' · ' + state.error : '')
  }[state.status] ?? state.status)
  const key = JSON.stringify([state.comments, state.proposals, state.issues])
  if (key !== detailsKey) {
    detailsKey = key
    renderDetails()
    $('issues').replaceChildren(...state.issues.map((issue) =>
      element('li', [issue.severity, issue.file && `${issue.file}:${issue.line ?? ''}`, issue.message].filter(Boolean).join(' · '))))
    $('diagnostics').hidden = !state.issues.length
    if (state.status === 'failed') $('diagnostics').open = true
  }
  const proposed = state.proposals.find(({ id }) => display.startsWith(`proposal-pdf/${id}/`))
  if (proposed?.capture) {
    display = `proposal-pdf/${proposed.id}/${proposed.capture}`
    await showPdf()
  }
  if (display === 'live') await showPdf()
}

async function action(route, input = {}, pending = '') {
  if (busy) return false
  busy = true
  $('feedback').textContent = pending
  $('send-button').disabled = true
  try {
    await fetchResponse(route, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) })
    $('feedback').textContent = route === 'accept' ? 'Proposal applied to the worktree.' : ''
    await refresh()
    return true
  } catch (error) {
    $('feedback').textContent = error.message
    return false
  } finally {
    busy = false
    $('send-button').disabled = selected.size === 0
  }
}

function pdfRect(page, bounds) {
  const area = page.getBoundingClientRect()
  const scale = parseFloat(page.style.getPropertyValue('--scale-factor'))
  const clamp = (value, max) => Math.min(max, Math.max(0, value)) / scale
  const x = clamp(bounds.left - area.left, area.width)
  const y = clamp(bounds.top - area.top, area.height)
  return { x, y, w: clamp(bounds.right - area.left, area.width) - x, h: clamp(bounds.bottom - area.top, area.height) - y }
}

function mark(pageNumber, rect) {
  scroller.querySelector('.anchor-mark')?.remove()
  const page = scroller.querySelector(`.page[data-index="${pageNumber - 1}"]`)
  if (!page) return
  const highlight = element('div')
  highlight.className = 'anchor-mark'
  for (const [property, value] of Object.entries({ left: rect.x, top: rect.y, width: rect.w, height: rect.h })) {
    highlight.style[property] = `calc(var(--scale-factor) * ${value}px)`
  }
  page.append(highlight)
}

function chooseAnchor(page, bounds, text, revision = displayed) {
  if (!page || !revision?.startsWith('pdf/')) {
    $('feedback').textContent = 'Open an original PDF revision to add a comment.'
    return
  }
  const pageNumber = Number(page.dataset.index) + 1
  const rect = pdfRect(page, bounds)
  anchor = { revision: revision.slice(4), page: pageNumber, rect, text }
  $('anchor').textContent = text ? `Page ${pageNumber} · ${text}` : `Marked area on page ${pageNumber}`
  $('comment').hidden = false
  mark(pageNumber, rect)
  $('body').focus()
}

$('select-text').addEventListener('mousedown', (event) => event.preventDefault())
$('select-text').addEventListener('click', () => {
  const selection = window.getSelection()
  if (!selection?.rangeCount || selection.isCollapsed) {
    $('feedback').textContent = 'Select text on a PDF page first.'
    return
  }
  const range = selection.getRangeAt(0)
  const pageFor = (node) => (node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement)?.closest('.page')
  const page = pageFor(range.startContainer)
  if (!page || page !== pageFor(range.endContainer)) {
    $('feedback').textContent = 'Select text within one page.'
    return
  }
  chooseAnchor(page, range.getBoundingClientRect(), selection.toString())
})

function toggleMarking(on) {
  scroller.classList.toggle('marking', on)
  $('select-area').setAttribute('aria-pressed', String(on))
}

$('select-area').addEventListener('click', () => toggleMarking(!scroller.classList.contains('marking')))
scroller.addEventListener('pointerdown', (event) => {
  const page = event.target.closest('.page')
  if (!page || !scroller.classList.contains('marking')) return
  event.preventDefault()
  scroller.setPointerCapture(event.pointerId)
  drag = { page, x: event.clientX, y: event.clientY, revision: displayed }
})
const boundsFor = (event) => ({
  left: Math.min(drag.x, event.clientX), right: Math.max(drag.x, event.clientX),
  top: Math.min(drag.y, event.clientY), bottom: Math.max(drag.y, event.clientY)
})
scroller.addEventListener('pointermove', (event) => {
  if (drag?.page.isConnected) mark(Number(drag.page.dataset.index) + 1, pdfRect(drag.page, boundsFor(event)))
})
scroller.addEventListener('pointerup', (event) => {
  if (drag?.page.isConnected) chooseAnchor(drag.page, boundsFor(event), '', drag.revision)
  drag = null
  toggleMarking(false)
})
scroller.addEventListener('pointercancel', () => { drag = null; toggleMarking(false) })

$('comment').addEventListener('submit', async (event) => {
  event.preventDefault()
  if (anchor && await action('comment', { ...anchor, body: $('body').value }, 'Saving comment…')) {
    $('comment').reset()
    $('comment').hidden = true
    anchor = null
  }
})
$('send').addEventListener('submit', async (event) => {
  event.preventDefault()
  if (await action('send', { ids: [...selected], agent: $('agent').value }, 'Launching dedicated review agent…')) {
    selected.clear()
    renderDetails()
    $('send-button').disabled = true
  }
})
$('latest').addEventListener('click', () => pdfMode('live', ''))
$('rebuild').addEventListener('click', () => action('rebuild'))
$('zoom-out').addEventListener('click', () => viewer.stepZoom(-1))
$('zoom-fit').addEventListener('click', () => viewer.setZoom('fit'))
$('zoom-in').addEventListener('click', () => viewer.stepZoom(1))

async function poll() {
  try {
    if (!busy) await refresh()
  } catch (error) {
    $('status').textContent = 'Review connection unavailable · ' + error.message
  } finally {
    setTimeout(poll, 1000)
  }
}
void poll()
