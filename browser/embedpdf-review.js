import { holdView } from './held-view.js'
import { followForwardSync, installInverseSync, isAsked } from './pdf-synctex.js'
import { applyPdfView, prepareView } from './pdf-view.js'

const $ = (id) => document.getElementById(id)
const viewerId = crypto.randomUUID()
let viewer
let state
let current
let pinned = false
let marking = false
let draft
let activeComment
const selected = new Set()
const mode = $('send-mode')
let batch = []
let sending = false
const drawn = new Map()
let queue = Promise.resolve()
let jumpMark
let jumpComment
let nextProgressCheck = 0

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
  const toolbarState = { ready: Boolean(current), drafting: Boolean(draft), marking }
  if (element && Object.entries(toolbarState).some(([key, value]) => element.appState?.[key] !== value)) {
    element.appState = toolbarState
  }
  $('latest').hidden = !pinned
  $('empty').hidden = Boolean(draft || marking || !state || state.comments.some((item) => showResolved || !item.resolved))
}

function setCommentsOpen(open) {
  const toggle = $('review-toggle')
  if (toggle.getAttribute('aria-expanded') === String(open)) return
  toggle.setAttribute('aria-expanded', String(open))
  toggle.title = open ? 'Collapse review' : 'Expand review'
  const panel = $('comments-panel')
  const notice = $('feedback')
  $('review-content').hidden = !open
  panel.parentElement.toggleAttribute('data-comments-hidden', !open)
  if (open) $('comments').before(notice)
  else $('viewer-notices').append(notice)
  updateControls()
}

$('review-toggle').addEventListener('click', () => setCommentsOpen($('review-content').hidden))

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
  const annotations = current.scope.get('annotation')
  const ids = new Set(state.comments.map(({ id }) => id))
  for (const [id, ref] of drawn) {
    if (ids.has(id)) continue
    await annotations.delete(ref)
    drawn.delete(id)
  }
  if (jumpMark && !ids.has(jumpComment)) {
    await annotations.delete(jumpMark)
    jumpMark = null
  }
  if (!ids.has(activeComment)) activeComment = null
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
  const bytes = new Uint8Array(await (await request('pdf/' + revision)).arrayBuffer())
  if (!current) return openVersion(revision, bytes)
  const held = holdView($('embedpdf'))
  try {
    await openVersion(revision, bytes)
    // The marks belong to the picture: they are there when the new version comes to light.
    await drawComments()
    await held.ready()
  } finally {
    held.release()
  }
}

async function openVersion(revision, bytes) {
  const previous = current
  const stage = previous?.scope.get('stage')
  const viewpoint = stage?.getViewpoint()
  const pageIndex = stage?.getCurrentPageIndex()
  const { document } = await viewer.documents.open({ kind: 'bytes', bytes }, { name: state.root })
  const scope = viewer.forDocument(document.id)
  current = { revision, id: document.id, scope }
  scope.get('stage').onPageChanged(() => {
    if (current?.id === document.id && mode.value === 'page') void run(updateSend)
  })
  jumpMark = null
  scope.get('annotation').onCreated(({ annotation }) => {
    if (!marking || current?.id !== document.id || annotation.subtype !== 'square') return
    marking = false
    const page = viewer.documents.getPageIndex(annotation.page, document.id) + 1
    compose({ revision, page, rect: reviewRect(annotation.rect) }, annotation.ref)
  })
  prepareView({ previous: previous?.scope, scope, view: state.pdfView })
  if (viewpoint) scope.get('stage').goToPage(pageIndex, { viewpoint, behavior: 'instant' })
  if (previous) await viewer.documents.close(previous.id)
  drawn.clear()
  updateControls()
}

function reveal(page, rect) {
  current.scope.get('stage').reveal(page - 1, { rect: embedRect(rect), behavior: 'instant' })
}

function element(tag, text, className) {
  const node = document.createElement(tag)
  if (text !== undefined) node.textContent = text
  if (className) node.className = className
  return node
}

function actionMenu(label, actions) {
  const menu = element('details', undefined, 'action-menu')
  const summary = element('summary', '⋯')
  summary.setAttribute('aria-label', label)
  summary.title = label
  const items = element('div', undefined, 'menu-items')
  for (const [text, action] of actions) {
    items.append(control(text, async () => {
      menu.open = false
      await action()
    }))
  }
  menu.append(summary, items)
  return menu
}

function requireNoDraft() {
  if (draft || marking) throw new Error('Finish or cancel the current annotation first.')
}

async function visitComment(comment, original = false) {
  requireNoDraft()
  const latest = state.latest
  let location
  if (!original && latest && latest !== comment.revision && comment.source) {
    location = await request('comment-location', { id: comment.id }).then((response) => response.json()).catch(() => null)
  }
  const revision = location?.revision ?? comment.revision
  pinned = original || revision !== latest
  await show(revision)
  await drawComments()
  const annotations = current.scope.get('annotation')
  if (jumpMark) {
    await annotations.delete(jumpMark)
    jumpMark = null
  }
  const page = location?.page ?? comment.page
  const rect = location?.boxes[0] ?? comment.rect
  if (location) {
    const { annotation } = await annotations.create(page - 1, {
      subtype: 'square', box: embedRect(rect), color: '#7465d4', interiorColor: '#aa9ced', opacity: .22
    })
    jumpMark = annotation.ref
    jumpComment = comment.id
  }
  reveal(page, rect)
  setActiveComment(comment.id)
  feedback(!original && pinned ? 'Showing the page where you left this comment.' : '')
  updateStatus()
  updateControls()
}

function compareLink(proposal, label, edit) {
  const link = element('a', label, 'review-link')
  const params = new URLSearchParams({ proposal: proposal.id, capture: proposal.capture })
  if (edit) {
    params.set('file', edit.file)
    params.set('hunk', edit.hunk)
  }
  link.href = 'compare-pdfs?' + params
  link.target = '_blank'
  link.rel = 'noopener'
  link.title = 'Open comparison in a new tab'
  link.addEventListener('click', (event) => {
    if (!draft && !marking) return
    event.preventDefault()
    feedback('Finish or cancel the current annotation first.', 'error')
  })
  return link
}

const replyDrafts = new Map()
let showResolved = false

function editPreview(proposal, edit) {
  const details = element('details', undefined, 'edit-preview')
  details.append(element('summary', 'Inspect edit'))
  details.addEventListener('toggle', async () => {
    if (!details.open || details.children.length > 1) return
    const content = element('div', 'Loading edit…')
    details.append(content)
    try {
      const route = [proposal.id, proposal.capture, edit.file, edit.hunk].map(encodeURIComponent).join('/')
      const change = await (await request('proposal-comparison/' + route)).json()
      const diff = element('pre')
      diff.tabIndex = 0
      for (const text of change.diff.split('\n')) {
        const line = element('span', text)
        if (text.startsWith('-')) line.dataset.kind = 'removed'
        if (text.startsWith('+')) line.dataset.kind = 'added'
        diff.append(line)
      }
      content.replaceChildren(element('strong', change.file), diff)
      if (change.truncated) content.append(element('p', 'Partial diff. Download the patch in Compare PDFs for the rest.'))
    } catch (error) {
      content.textContent = error.message
    }
  })
  return details
}

function threadResult(proposal, comment) {
  const turns = (proposal.turns ?? []).filter((turn) => turn.parent === comment.id)
  const complete = ['ready', 'accepted', 'discarded'].includes(proposal.status)
  const pending = ['waiting', 'preparing'].includes(proposal.status)
  const result = element('div', undefined, 'thread-result')
  for (const message of [comment, ...turns]) {
    if (message !== comment) result.append(element('span', 'You', 'thread-label'), element('p', message.body))
    const reply = proposal.replies?.find(({ id }) => id === message.id)
    const edit = proposal.edits?.find(({ id }) => id === message.id)
    if (reply) result.append(element('span', 'Agent reply', 'thread-label'), element('p', reply.text))
    if (complete && proposal.capture && edit) {
      const link = compareLink(proposal, 'Compare PDFs ↗', edit)
      result.append(editPreview(proposal, edit), link)
    } else if (proposal.unanswered?.includes(message.id)) {
      result.append(element('span', 'No reply from agent', 'thread-label unanswered'))
    } else if (pending && !reply && message === (turns.at(-1) ?? comment)) {
      result.append(proposal.error
        ? element('span', 'Review needs attention', 'thread-label')
        : element('span', 'Waiting for the agent’s reply…', 'thread-label waiting'))
    }
  }
  if (complete && proposal.capture && !proposal.edits?.length && proposal.comments[0] === comment.id) {
    result.append(compareLink(proposal, 'Review batch changes'))
  }
  if (proposal.status === 'accepted') result.append(element('span', 'Proposal applied', 'thread-label'))
  if (proposal.status === 'discarded') result.append(element('span', 'Review closed', 'thread-label'))
  return result.childElementCount ? result : null
}

function replyComposer(proposal, comment) {
  const key = proposal.id + '/' + comment.id
  const form = element('form', undefined, 'thread-reply')
  const input = element('textarea')
  input.placeholder = 'Ask a question or request a revision…'
  input.setAttribute('aria-label', 'Reply to review agent')
  input.dataset.control = 'reply'
  input.maxLength = 8000
  input.required = true
  input.value = replyDrafts.get(key) ?? ''
  input.addEventListener('input', () => replyDrafts.set(key, input.value))
  const actions = element('div', undefined, 'form-actions')
  const send = element('button', 'Send reply', 'primary')
  const error = element('p')
  error.setAttribute('role', 'alert')
  const open = control('Reply to agent', () => {
    replyDrafts.set(key, input.value)
    form.hidden = false
    open.hidden = true
    input.focus()
    form.scrollIntoView({ block: 'nearest' })
  })
  const cancel = control('Cancel', () => {
    replyDrafts.delete(key)
    input.value = ''
    form.hidden = true
    open.hidden = false
    open.focus()
  })
  actions.append(cancel, send)
  form.append(input, error, actions)
  form.hidden = !replyDrafts.has(key)
  open.hidden = !form.hidden
  form.addEventListener('submit', (event) => {
    event.preventDefault()
    if (send.disabled) return
    if (!input.value.trim()) {
      error.textContent = 'Enter a reply before sending.'
      return
    }
    send.disabled = cancel.disabled = input.disabled = true
    send.textContent = 'Sending…'
    void run(async () => {
      try {
        await request('thread-reply', { proposal: proposal.id, capture: proposal.capture ?? null,
          comment: comment.id, body: input.value })
        replyDrafts.delete(key)
        setActiveComment(comment.id)
      } catch (failure) {
        error.textContent = failure.message
        send.disabled = cancel.disabled = input.disabled = false
        send.textContent = 'Send reply'
      }
      await refresh()
      // An unconfirmed delivery is recorded for recovery. Never offer it as a fresh draft.
      const turns = active()?.turns ?? []
      if (active()?.id === proposal.id && turns.slice(proposal.turns?.length ?? 0)
        .some((turn) => turn.parent === comment.id && turn.body === input.value.trim())) {
        replyDrafts.delete(key)
      }
    })
  })
  return [open, form]
}

$('resolved-toggle').addEventListener('click', () => {
  showResolved = !showResolved
  renderComments()
})

const deletions = []
function showUndo() {
  const bar = $('undo-delete')
  bar.hidden = deletions.length === 0
  bar.querySelector('span').textContent = deletions.length > 1
    ? `${deletions.length} comments deleted` : 'Comment deleted'
}

async function deleteComment(comment) {
  const { token, duration } = await (await request('delete-comment', { id: comment.id })).json()
  deletions.push(token)
  showUndo()
  setTimeout(() => {
    const index = deletions.indexOf(token)
    if (index >= 0) deletions.splice(index, 1)
    showUndo()
  }, duration)
  feedback('')
  await refresh()
  $('undo-delete').querySelector('button').focus({ preventScroll: true })
}

$('undo-delete').querySelector('button').addEventListener('click', () => {
  const token = deletions.at(-1)
  if (!token) return
  void run(async () => {
    if (!deletions.includes(token)) return
    await request('undo-delete', { token })
    const index = deletions.indexOf(token)
    if (index >= 0) deletions.splice(index, 1)
    showUndo()
    await refresh()
  })
})

function renderComments() {
  const resolved = state.comments.filter((comment) => comment.resolved).length
  const toggle = $('resolved-toggle')
  toggle.hidden = !resolved
  toggle.textContent = showResolved ? 'Hide resolved' : `Resolved (${resolved})`
  toggle.setAttribute('aria-pressed', String(showResolved))
  $('comment-count').textContent = `${state.comments.length - resolved} open`
  $('comment-count').hidden = state.comments.length === 0
  const visible = state.comments.filter((comment) => showResolved || !comment.resolved)
  $('empty').textContent = resolved && !visible.length ? 'All comments resolved.' : 'Select text or mark an area to start a comment.'
  const focusId = document.activeElement?.closest('#comments li')?.dataset.id
  const focusKind = document.activeElement?.dataset.control
  const proposal = active()
  updateControls()
  $('comments').replaceChildren(...visible.map((comment) => {
    const item = element('li')
    item.dataset.id = comment.id
    item.toggleAttribute('data-active', activeComment === comment.id)
    const meta = element('div', undefined, 'comment-meta')
    if (comment.resolved) meta.append(element('span', 'Resolved', 'thread-label'))
    else if (proposal?.queued?.includes(comment.id)) meta.append(element('span', 'Queued', 'thread-label'))
    else if (state.newCommentIds.includes(comment.id)) meta.append(element('span', 'New', 'new-label'))
    if (mode.value === 'manual' && !comment.resolved && !proposal?.comments.includes(comment.id)) {
      const choose = element('input')
      choose.type = 'checkbox'
      choose.checked = selected.has(comment.id)
      choose.disabled = !eligibleComments(proposal).includes(comment)
      choose.dataset.control = 'select'
      choose.setAttribute('aria-label', 'Select comment on page ' + comment.page + ': ' + comment.body)
      choose.addEventListener('change', () => {
        if (choose.checked) selected.add(comment.id)
        else selected.delete(comment.id)
        void run(updateSend)
      })
      meta.append(choose)
    }
    meta.append(element('span', `Page ${comment.page}`, 'comment-page'))
    const actions = [['View commented version', () => visitComment(comment, true)]]
    if (comment.source) actions.push(['Open source', async () => {
      const { source } = await (await request('comment-source', { id: comment.id })).json()
      feedback(`Opened ${source.file}:${source.line} in Orca`)
    }])
    const menu = actionMenu('Comment options', actions)
    const remove = control('Delete comment', async () => {
      menu.open = false
      await deleteComment(comment)
    })
    remove.className = 'delete-comment'
    const items = menu.querySelector('.menu-items')
    items.append(remove)
    if (proposal?.comments.includes(comment.id) || proposal?.pendingComments?.includes(comment.id) || proposal?.queued?.includes(comment.id)) {
      remove.disabled = true
      items.append(element('small', 'Finish this review to delete.'))
    }
    menu.querySelector('summary').dataset.control = 'menu'
    meta.append(menu)
    const body = control(comment.body, () => visitComment(comment))
    body.className = 'comment-body'
    body.dataset.control = 'open'
    body.title = 'Go to comment in PDF'
    item.append(meta, body)
    if (comment.text) item.append(element('blockquote', comment.text, 'comment-quote'))
    for (const proposal of state.proposals) {
      if (!proposal.comments.includes(comment.id)) continue
      const result = threadResult(proposal, comment)
      if (result) item.append(result)
    }
    const actionsRow = element('div', undefined, 'thread-actions')
    if (!comment.resolved && proposal?.comments.includes(comment.id) && canSend(proposal)) {
      actionsRow.append(...replyComposer(proposal, comment))
    }
    const resolve = control(comment.resolved ? 'Reopen' : 'Resolve', async () => {
      await request('resolve-comment', { id: comment.id, resolved: !comment.resolved })
      await refresh()
    })
    resolve.title = 'Change discussion status only. This does not apply or discard edits.'
    resolve.className = 'quiet'
    actionsRow.prepend(resolve)
    item.append(actionsRow)
    return item
  }))
  if (focusId && focusKind) {
    const item = [...$('comments').children].find(({ dataset }) => dataset.id === focusId)
    item?.querySelector(`[data-control="${focusKind}"]`)?.focus({ preventScroll: true })
  }
}

function setActiveComment(id) {
  activeComment = id
  for (const item of $('comments').children) item.toggleAttribute('data-active', item.dataset.id === id)
}

function updateStatus() {
  const [kind, label] = pinned ? ['original', current?.revision === state.latest ? 'Commented version' : 'Earlier version'] :
    state.stopped && state.status === 'failed' ? ['idle', 'Build stopped'] :
    state.status === 'failed' ? ['error', 'Build failed'] :
      state.status === 'building' ? ['building', 'Compiling'] : state.latest ?
        state.autoCompile ? ['live', 'Live preview'] : ['idle', 'Manual builds'] : ['idle', 'Waiting for PDF']
  const status = $('status')
  if (status.textContent !== label) status.textContent = label
  status.dataset.kind = kind
  const buildError = $('build-error')
  const error = (state.status === 'failed' && !state.stopped && state.error) || state.watchError || ''
  if (buildError.textContent !== error) buildError.textContent = error
  buildError.hidden = !error
  $('rebuild').disabled = state.status === 'building'
}

let threadsKey
async function refresh() {
  state = await (await request(`state?viewer=${viewerId}&revision=${current?.revision ?? ''}`)).json()
  if ($('document').textContent !== state.root) {
    $('document').textContent = state.root
    $('document').title = state.root
  }
  updateStatus()
  applyPdfView($('embedpdf'), state.pdfView)
  const busy = marking || Boolean(draft)
  const asked = !busy && isAsked(state.pdfSync?.target)
  if (asked && pinned) {
    pinned = false
    updateStatus()
  }
  if (state.latest && !pinned && !busy && (asked || !current?.scope.get('selection').hasSelection())) {
    await show(state.latest)
  }
  if (current) await drawComments()
  await followForwardSync({
    state, current, pinned, busy, feedback,
    settled: (message) => { if ($('feedback').textContent === message) feedback('') }
  })
  const key = JSON.stringify([state.comments, state.activeProposal, state.proposals, current?.revision])
  if (key !== threadsKey) {
    const eligible = new Set(eligibleComments(active()).map(({ id }) => id))
    for (const id of selected) {
      if (!eligible.has(id)) selected.delete(id)
    }
    renderBatch()
    renderComments()
    threadsKey = key
    await updateSend()
  }
  const proposal = active()
  if (proposal?.status === 'waiting' && !proposal.error && Date.now() >= nextProgressCheck) {
    nextProgressCheck = Date.now() + 3000
    await request('review-progress', {})
  }
  updateControls()
}

let agentOptions
function active() {
  return state.proposals.find(({ id }) => id === state.activeProposal)
}

function canSend(proposal) {
  return !proposal || ['ready', 'replied'].includes(proposal.status)
}

function eligibleComments(proposal) {
  return state.comments.filter(({ id, resolved, revision }) => !resolved && (!proposal ||
    (proposal.revision === revision && !proposal.comments.includes(id) &&
      !proposal.pendingComments?.includes(id) && !proposal.queued?.includes(id))))
}

mode.addEventListener('change', () => void run(async () => {
  selected.clear()
  renderComments()
  await updateSend()
}))

function fitAgentName() {
  const select = $('review-agent')
  select.title = select.selectedOptions[0]?.text ?? ''
  select.closest('.send-context').classList.toggle('long-name', select.title.length > 12)
}
$('review-agent').addEventListener('change', fitAgentName)

function setSending(busy) {
  const form = $('send-comments')
  form.setAttribute('aria-busy', String(busy))
  mode.disabled = busy
  $('review-agent').disabled = busy || Boolean(active())
  if (busy) {
    const submit = form.querySelector('button')
    submit.disabled = true
    submit.setAttribute('aria-label', 'Sending…')
    $('send-label').textContent = 'Sending…'
  }
}

async function updateSend() {
  const form = $('send-comments')
  const proposal = active()
  const eligible = eligibleComments(proposal)
  const fresh = eligible.filter(({ id }) => state.newCommentIds.includes(id))
  const waiting = proposal?.status === 'waiting' && !proposal.error
  form.hidden = !eligible.length || (!waiting && !canSend(proposal))
  batch = []
  setSending(sending)
  if (form.hidden) return
  const select = $('review-agent')
  const submit = form.querySelector('button')
  submit.disabled = true
  select.hidden = Boolean(proposal)
  const page = (current?.scope.get('stage').getCurrentPageIndex() ?? 0) + 1
  mode.options[1].textContent = `New on page ${page}`
  const manual = mode.value === 'manual'
  const revision = proposal?.revision ?? (fresh.some((c) => c.revision === current?.revision)
    ? current.revision : fresh[0]?.revision)
  batch = manual ? eligible.filter(({ id }) => selected.has(id)) :
    fresh.filter((c) => c.revision === revision && (mode.value !== 'page' ||
      (c.revision === current?.revision && c.page === page)))
  const mixed = new Set(batch.map((c) => c.revision)).size > 1
  const count = batch.length
  const label = waiting ? 'Queue for next turn' : proposal ? 'Add to review' : 'Send to agent'
  const description = `${count} ${manual ? 'selected' : 'new'} comment${count === 1 ? '' : 's'}`
  $('send-count').textContent = count || ''
  $('send-count').title = description
  if (!sending) {
    $('send-label').textContent = label
    submit.setAttribute('aria-label', `${label}, ${description}`)
  }
  const note = $('selected-count')
  const other = state.newCommentIds.length - fresh.filter((c) => c.revision === revision).length
  note.textContent = mixed ? 'Choose comments from one PDF version.' :
    manual && !count ? 'Check the comments you want to send.' :
    mode.value === 'page' && !count ? 'No new comments on this page.' :
    revision && revision !== current?.revision ? 'These comments belong to another PDF version.' :
    other ? `${other} new comment${other === 1 ? '' : 's'} on other PDF versions.` :
    !count ? 'No new comments. Select manually to resend.' : ''
  submit.hidden = !count && !manual
  if (!count && !manual) {
    select.hidden = true
    return
  }
  if (!proposal && !agentOptions) agentOptions = await (await request('review-agents')).json()
  if (!proposal && !select.options.length) {
    select.replaceChildren(...agentOptions.map(({ id, name }) => new Option(name, id)))
    select.value = agentOptions.find(({ preferred }) => preferred)?.id ?? agentOptions[0]?.id ?? ''
  }
  fitAgentName()
  if (!proposal && !select.value) note.textContent = 'No review agent available.'
  submit.disabled = sending || mixed || !count || (!proposal && !select.value)
}

function proposalAction(route, proposal, input = {}) {
  return async () => {
    feedback('')
    const result = await (await request(route, { id: proposal.id, ...input })).json()
    if (route === 'discuss' && result.focused === false) feedback('Opened the review worktree. Select the review agent tab in Orca.')
    await refresh()
  }
}

function renderBatch() {
  const pane = $('review-batch')
  const proposal = active()
  const saved = $('retained')
  const retained = state.proposals.filter((p) => p.cleanup?.state === 'retained' && p !== proposal)
  saved.hidden = !retained.length
  saved.querySelector('div').replaceChildren(...retained.map((p) => {
    const item = element('section')
    item.append(element('p', p.cleanup.reason), control('Retry cleanup', proposalAction('cleanup', p)))
    if (p.discuss) item.append(control('Discuss in Orca', proposalAction('discuss', p)))
    if (p.cleanup.confirmAbsent) item.append(control('Confirm creation stopped', proposalAction('cleanup', p, { confirmAbsent: true })))
    if (p.cleanup.confirmIdle) item.append(control('Confirm agent stopped', proposalAction('cleanup', p, { confirmIdle: true })))
    return item
  }))
  pane.hidden = !proposal
  if (!proposal) return
  const labels = { preparing: 'Starting review', waiting: 'Review in progress', ready: 'Edits ready to review',
    replied: 'Replies ready', error: 'Review needs attention', accepted: 'Changes applied', discarded: 'Review closed' }
  const header = element('div', undefined, 'batch-header')
  const unanswered = proposal.unanswered?.length ?? 0
  header.append(element('strong', proposal.error && proposal.status === 'waiting' ? 'Review needs attention' :
    unanswered ? `${unanswered} comment${unanswered === 1 ? '' : 's'} unanswered` : labels[proposal.status] ?? proposal.status))
  const menu = []
  if (proposal.discuss) menu.push(['Discuss in Orca', proposalAction('discuss', proposal)])
  if (proposal.acceptanceUncertain) menu.push(['Recheck acceptance', proposalAction('recheck-acceptance', proposal)])
  if (proposal.canCollect && proposal.error) {
    menu.push(['Retry result', proposalAction('collect', proposal)])
  }
  if (!['accepted', 'discarded', 'preparing', 'replied'].includes(proposal.status) && !proposal.acceptanceUncertain) {
    menu.push(['Discard review', proposalAction('discard', proposal)])
  }
  if (menu.length) header.append(actionMenu('Review options', menu))
  pane.replaceChildren(header)
  if (proposal.queued?.length) pane.append(element('p', `${proposal.queued.length} queued for the next turn`))
  for (const notice of [proposal.error, proposal.cleanup?.reason]) {
    if (notice) pane.append(element('p', notice))
  }
  if (unanswered) {
    pane.append(element('p', `The agent finished without a reply or edit for ${unanswered === 1 ? 'one comment' : unanswered + ' comments'}.`))
    if (proposal.discuss && !proposal.acceptanceUncertain) {
      pane.append(control(unanswered === 1 ? 'Ask agent to answer it' : 'Ask agent to answer them', proposalAction('ask-unanswered', proposal)))
    }
  }
  if (proposal.status === 'ready' && proposal.capture) pane.append(compareLink(proposal, 'Review all changes'))
  if (proposal.status === 'replied') {
    pane.append(control(unanswered ? 'Finish without answers' : 'Finish review', proposalAction('discard', proposal)))
  }
}

$('send-comments').addEventListener('submit', (event) => {
  event.preventDefault()
  if (sending || !batch.length || event.currentTarget.querySelector('button').disabled) return
  const proposal = active()
  const input = { ids: batch.map(({ id }) => id), agent: proposal?.agent ?? $('review-agent').value,
    proposal: proposal?.id ?? null, newOnly: mode.value !== 'manual', queue: proposal?.status === 'waiting' }
  sending = true
  setSending(true)
  void run(async () => {
    try {
      const result = await (await request('send', input)).json()
      selected.clear()
      mode.value = 'new'
      feedback(result.status === 'error' ? 'See the review status for details.' : '')
      await refresh()
      renderComments()
    } finally {
      sending = false
      await updateSend()
    }
  })
})

document.addEventListener('click', (event) => {
  for (const menu of document.querySelectorAll('.action-menu[open]')) {
    if (!menu.contains(event.target)) menu.open = false
  }
})
document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape') return
  for (const menu of document.querySelectorAll('.action-menu[open]')) {
    menu.open = false
    menu.querySelector('summary').focus()
  }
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
    $('comments').querySelector('[data-active]')?.scrollIntoView({ block: 'nearest' })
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
    // The plugin doesn't ship EmbedPDF's Hebrew and Arabic fallback fonts; LaTeX PDFs embed theirs.
    engine: { defaultFallbackFonts: false },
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
      .add('review:area', { to: 'main', group: 'review', section: 'end' }),
    appState: { ready: false, drafting: false, marking: false },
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
    }],
    onReady(instance) {
      viewer = instance
      installInverseSync($('embedpdf'), {
        context: () => ({ viewer, current, trigger: state?.pdfSync?.inverseTrigger, busy: marking || Boolean(draft) }),
        request, run, feedback
      })
      void poll()
    }
  })
} catch (error) {
  $('status').textContent = 'Preview unavailable'
  $('status').dataset.kind = 'error'
  feedback('EmbedPDF could not load. Reinstall the plugin.', 'error')
}
