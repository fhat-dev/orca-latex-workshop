const $ = (id) => document.getElementById(id)
let viewer
let state
let current
let pinned = false
let marking = false
let draft
let activeComment
let commentsOpen = true
const selected = new Set()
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
    feedback(error.message, 'error')
  })
  return queue
}

function feedback(message, kind = 'info') {
  $('feedback').dataset.kind = kind
  $('feedback').textContent = message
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
  const element = $('embedpdf').querySelector('embedpdf-viewer')
  const toolbarState = { ready: Boolean(current && !current.proposed), drafting: Boolean(draft), marking, commentsOpen }
  if (element && Object.entries(toolbarState).some(([key, value]) => element.appState?.[key] !== value)) {
    element.appState = toolbarState
  }
  $('latest').hidden = !pinned
  $('empty').hidden = Boolean(draft || marking || !state || state.comments.length)
}

function setCommentsOpen(open) {
  if (commentsOpen === open) return
  commentsOpen = open
  const panel = $('comments-panel')
  const notice = $('feedback')
  panel.hidden = !open
  panel.parentElement.toggleAttribute('data-comments-hidden', !open)
  if (open) $('comments').before(notice)
  else $('viewer-notices').append(notice)
  updateControls()
}

function compose(input, annotation) {
  draft = { input, annotation }
  setCommentsOpen(true)
  $('draft-anchor').textContent = input.text || `Area on page ${input.page}`
  $('comment').hidden = false
  feedback('')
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
  if (current.proposed) return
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

async function show(revision, proposal) {
  const proposed = Boolean(proposal)
  if (revision === current?.revision && proposed === current.proposed) return
  const previous = current
  const stage = previous?.scope.get('stage')
  const viewpoint = stage?.getViewpoint()
  const pageIndex = stage?.getCurrentPageIndex()
  const target = proposed ? 'proposal-pdf/' + proposal.id + '/' + revision : 'pdf/' + revision
  const bytes = new Uint8Array(await (await request(target)).arrayBuffer())
  const { document } = await viewer.documents.open({ kind: 'bytes', bytes }, { name: state.root })
  const scope = viewer.forDocument(document.id)
  current = { revision, id: document.id, scope, proposed }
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
  $('comment-count').textContent = state.comments.length
  $('comment-count').hidden = state.comments.length === 0
  $('comments').replaceChildren(...state.comments.map((comment) => {
    const item = document.createElement('li')
    item.dataset.id = comment.id
    item.toggleAttribute('data-active', activeComment === comment.id)
    const meta = document.createElement('div')
    meta.className = 'comment-meta'
    const page = document.createElement('span')
    page.className = 'comment-page'
    page.textContent = `Page ${comment.page}`
    const choose = document.createElement('input')
    choose.type = 'checkbox'
    choose.checked = selected.has(comment.id)
    choose.setAttribute('aria-label', 'Select comment on page ' + comment.page + ': ' + comment.body)
    choose.addEventListener('change', () => {
      if (choose.checked) selected.add(comment.id)
      else selected.delete(comment.id)
      void run(updateSend)
    })
    meta.append(choose, page)
    if (comment.revision !== state.latest) {
      const revision = document.createElement('span')
      revision.className = 'comment-revision'
      revision.textContent = 'Earlier revision'
      meta.append(revision)
    }
    const text = document.createElement('p')
    text.className = 'comment-body'
    text.textContent = comment.body
    item.append(meta, text)
    if (comment.text) {
      const quote = document.createElement('blockquote')
      quote.className = 'comment-quote'
      quote.textContent = comment.text
      item.append(quote)
    }
    const controls = document.createElement('div')
    controls.className = 'comment-actions'
    const original = control('Original PDF', async () => {
      if (draft || marking) throw new Error('Finish or cancel the current annotation first.')
      pinned = true
      await show(comment.revision)
      await drawComments()
      reveal(comment.page, comment.rect)
      setActiveComment(comment.id)
      feedback('')
      updateStatus()
      updateControls()
    })
    controls.append(original)
    if (comment.source) {
      const locate = control('Latest location', async () => {
        if (draft || marking) throw new Error('Finish or cancel the current annotation first.')
        const location = await (await request('comment-location', { id: comment.id })).json()
        pinned = false
        await show(location.revision)
        await drawComments()
        reveal(location.page, location.boxes[0])
        setActiveComment(comment.id)
        feedback(`Page ${location.page} · ${location.source.file}:${location.source.line}`)
        updateStatus()
        updateControls()
      })
      locate.dataset.primary = ''
      locate.title = 'Locate this comment in the latest PDF with SyncTeX'
      const sourceButton = control('Open source', async () => {
        const { source } = await (await request('comment-source', { id: comment.id })).json()
        setActiveComment(comment.id)
        feedback(`Opened ${source.file}:${source.line} in Orca`)
      })
      sourceButton.title = `Open ${comment.source.file} in Orca`
      controls.append(locate, sourceButton)
    }
    item.append(controls)
    return item
  }))
}

function setActiveComment(id) {
  activeComment = id
  for (const item of $('comments').children) item.toggleAttribute('data-active', item.dataset.id === id)
}

function updateStatus() {
  const [kind, label] = state.status === 'failed' ? ['error', 'Build failed'] :
    state.status === 'building' ? ['building', 'Compiling'] :
      pinned ? ['original', current?.proposed ? 'Proposed PDF' : 'Original PDF'] : state.latest ?
        state.autoCompile ? ['live', 'Live preview'] : ['idle', 'Manual builds'] :
        ['idle', 'Waiting for PDF']
  const status = $('status')
  if (status.textContent !== label) status.textContent = label
  status.dataset.kind = kind
  const buildError = $('build-error')
  const error = (state.status === 'failed' && state.error) || state.watchError || ''
  if (buildError.textContent !== error) buildError.textContent = error
  buildError.hidden = !error
  $('rebuild').disabled = state.status === 'building'
}

let commentsKey
let proposalsKey
async function refresh() {
  state = await (await request('state')).json()
  if ($('document').textContent !== state.root) {
    $('document').textContent = state.root
    $('document').title = state.root
  }
  updateStatus()
  if (state.latest && !pinned && !marking && !draft && !current?.scope.get('selection').hasSelection()) {
    await show(state.latest)
  }
  if (current) await drawComments()
  const key = JSON.stringify([state.latest, state.comments])
  if (key !== commentsKey) {
    renderComments()
    commentsKey = key
  }
  const nextProposals = JSON.stringify(state.proposals)
  if (nextProposals !== proposalsKey) {
    renderProposals()
    proposalsKey = nextProposals
    await updateSend()
  }
  updateControls()
}

let agentOptions
function active() {
  return state.proposals.find(({ id }) => id === state.activeProposal)
}

async function updateSend() {
  const form = $('send-comments')
  const proposal = active()
  const open = proposal && !['accepted', 'discarded'].includes(proposal.status)
  form.hidden = !selected.size || Boolean(proposal && !open)
  if (form.hidden) return
  const select = $('review-agent')
  if (!agentOptions && !proposal?.agent) agentOptions = await (await request('review-agents')).json()
  const agents = proposal?.agent ? [{ id: proposal.agent, name: proposal.agent, preferred: true }] : agentOptions
  const current = select.value
  select.replaceChildren(...agents.map(({ id, name }) => new Option(name, id)))
  select.value = agents.find(({ id }) => id === current)?.id ?? agents.find(({ preferred }) => preferred)?.id ?? agents[0]?.id ?? ''
  select.disabled = Boolean(proposal?.agent)
  select.previousElementSibling.hidden = select.hidden = Boolean(proposal?.agent)
  const button = form.querySelector('button')
  button.disabled = !select.value
  button.textContent = proposal ? 'Send follow-up comments' : 'Send selected comments'
}

function proposalAction(route, proposal, input = {}) {
  return async () => {
    feedback('')
    const result = await (await request(route, { id: proposal.id, ...input })).json()
    if (route === 'discuss' && result.focused === false) feedback('Opened the review worktree. Select the review agent tab in Orca.')
    await refresh()
  }
}

function renderProposals() {
  const heading = document.createElement('h2')
  heading.textContent = 'Proposals'
  const articles = state.proposals.map((proposal) => {
    const article = document.createElement('article')
    article.className = 'proposal'
    const title = document.createElement('strong')
    title.textContent = ({
      waiting: 'Waiting for agent', ready: 'Ready for review', replied: 'Agent replied',
      accepted: 'Accepted', discarded: 'Discarded', error: 'Agent launch incomplete', preparing: 'Preparing review'
    })[proposal.status] ?? proposal.status
    article.append(title)
    for (const text of [proposal.error, proposal.cleanup?.reason]) {
      if (!text) continue
      const notice = document.createElement('p')
      notice.textContent = text
      article.append(notice)
    }
    for (const reply of proposal.replies ?? []) {
      const body = document.createElement('p')
      body.textContent = reply.text
      article.append(body)
      const original = state.comments.find(({ id }) => id === reply.id)
      if (original) body.title = original.body
    }
    const actions = document.createElement('div')
    actions.className = 'comment-actions'
    const closed = ['accepted', 'discarded'].includes(proposal.status)
    if (proposal.acceptanceUncertain) {
      actions.append(control('Recheck acceptance', proposalAction('recheck-acceptance', proposal)))
    } else if (!closed && proposal.status !== 'preparing') {
      actions.append(control('Build proposal', proposalAction('collect', proposal)), control('Discard', proposalAction('discard', proposal)))
    }
    if (proposal.discuss) actions.append(control('Discuss in Orca', proposalAction('discuss', proposal)))
    if (proposal.cleanup?.state === 'retained') actions.append(control('Retry cleanup', proposalAction('cleanup', proposal)))
    if (proposal.cleanup?.confirmAbsent) actions.append(control('Confirm creation stopped',
      proposalAction('cleanup', proposal, { confirmAbsent: true })))
    if (proposal.capture) {
      const compare = document.createElement('a')
      compare.href = 'compare-pdfs?' + new URLSearchParams({ proposal: proposal.id, capture: proposal.capture })
      compare.textContent = 'Compare PDFs'
      compare.dataset.primary = ''
      compare.addEventListener('click', (event) => {
        if (!draft && !marking) return
        event.preventDefault()
        feedback('Finish or cancel the current annotation first.', 'error')
      })
      actions.append(compare)
      actions.append(control('Proposed PDF', async () => {
        if (draft || marking) throw new Error('Finish or cancel the current annotation first.')
        pinned = true
        await show(proposal.capture, proposal)
        updateStatus()
        updateControls()
      }))
      const diff = document.createElement('details')
      const summary = document.createElement('summary')
      summary.textContent = 'Changes'
      const patch = document.createElement('pre')
      patch.textContent = proposal.diff
      diff.append(summary, patch)
      if (proposal.diffTruncated) {
        const full = document.createElement('a')
        full.href = 'proposal-patch/' + proposal.id + '/' + proposal.capture
        full.textContent = 'Download full patch'
        diff.append(full)
      }
      article.append(diff)
    }
    if (proposal.status === 'ready') {
      const label = document.createElement('label')
      const saved = document.createElement('input')
      saved.type = 'checkbox'
      label.append(saved, ' I saved my edits in Orca')
      const accept = control('Accept proposal', proposalAction('accept', proposal, { capture: proposal.capture }))
      accept.disabled = true
      saved.addEventListener('change', () => { accept.disabled = !saved.checked })
      article.append(label)
      actions.append(accept)
    }
    article.append(actions)
    return article
  })
  $('review-proposals').replaceChildren(...(articles.length ? [heading, ...articles] : []))
}

$('send-comments').addEventListener('submit', (event) => {
  event.preventDefault()
  void run(async () => {
    const result = await (await request('send', { ids: [...selected], agent: $('review-agent').value })).json()
    selected.clear()
    feedback(result.status === 'error' ? 'Check the proposal status below.' : 'Review proposal updated.')
    await refresh()
    renderComments()
    await updateSend()
  })
})

async function commentOnSelection() {
  if (!current || draft || marking) return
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
}

async function toggleMarking() {
  if (!current || draft) return
  if (marking) {
    marking = false
    await viewer.commands.execute('tool:pointer')
    feedback('')
    updateControls()
    return
  }
  marking = true
  feedback('Drag a rectangle on the PDF.')
  updateControls()
  try {
    const result = await viewer.commands.execute('tool:square')
    if (result.status === 'rejected') throw new Error('Mark area is unavailable for this PDF.')
  } catch (error) {
    marking = false
    updateControls()
    throw error
  }
}

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && marking) void run(toggleMarking)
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
    setActiveComment(comment.id)
    feedback(comment.source ? `Saved · ${comment.source.file}:${comment.source.line}` : 'Comment saved')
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
    theme: {
      light: { accent: '#5045b6', canvas: '#e8ebf2', surface: '#ffffff', border: '#dbe0eb' },
      dark: { accent: '#b6abff', canvas: '#141722', surface: '#202431', border: '#353c50' }
    },
    layout: (layout) => layout
      .removeBar(['annotate', 'shapes', 'insert', 'form', 'redact', 'measure', 'annotation'])
      .remove(['menu:document', 'panel:comments'], { from: 'main' })
      .remove(['selection:underline', 'selection:strikeout'], { from: 'selection' })
      .replace('selection:highlight', 'review:comment')
      .add('review:comment', { to: 'main', group: 'review', section: 'end' })
      .add('review:area', { to: 'main', group: 'review', section: 'end' })
      .add('review:comments', { to: 'main', section: 'end' }),
    appState: { ready: false, drafting: false, marking: false, commentsOpen },
    commands: [{
      id: 'review:comment',
      label: 'Add comment',
      icon: 'comment',
      enabled: ({ get, appState }) => appState.ready && !appState.drafting && !appState.marking &&
        get('selection').hasSelection(),
      run: () => run(commentOnSelection)
    }, {
      id: 'review:area',
      label: 'Mark area',
      icon: 'square',
      enabled: ({ appState }) => appState.ready && !appState.drafting,
      active: ({ appState }) => appState.marking,
      run: () => run(toggleMarking)
    }, {
      id: 'review:comments',
      label: 'Comments',
      icon: 'sidebar',
      active: ({ appState }) => appState.commentsOpen,
      run: () => setCommentsOpen(!commentsOpen)
    }],
    onReady(instance) {
      viewer = instance
      void poll()
    }
  })
} catch (error) {
  $('status').textContent = 'Preview unavailable'
  $('status').dataset.kind = 'error'
  feedback('EmbedPDF could not load. Run npm ci in the plugin folder.', 'error')
}
