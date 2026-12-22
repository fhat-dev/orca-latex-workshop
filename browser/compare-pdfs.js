import { ignoreOpenAction } from './pdf-view.js'

const $ = (id) => document.getElementById(id)
const params = new URLSearchParams(location.search)
const proposal = params.get('proposal')
const capture = params.get('capture')
const revisionPath = `${encodeURIComponent(proposal ?? '')}/${encodeURIComponent(capture ?? '')}`
const comparisonRoute = `proposal-comparison/${revisionPath}`
let files
let panes
let inlinePane
let currentChange
let threads
let steps
let index = 0
const viewed = new Set()
let updates = Promise.resolve()

async function request(route, input) {
  const response = await fetch(route, input === undefined ? undefined : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input)
  })
  if (!response.ok) throw new Error((await response.json()).error ?? 'Could not load the proposal comparison.')
  return response
}

function report(error) {
  $('build-error').textContent = error.message
  $('build-error').hidden = false
}

async function openPane(EmbedPDF, name, url) {
  const bytes = new Uint8Array(await (await request(url)).arrayBuffer())
  const viewer = await new Promise((resolve) => EmbedPDF.init({
    target: $(name + '-view'),
    locale: 'en',
    // The plugin doesn't ship EmbedPDF's Hebrew and Arabic fallback fonts; LaTeX PDFs embed theirs.
    engine: { defaultFallbackFonts: false },
    theme: {
      light: { accent: '#5045b6', canvas: '#e8ebf2' },
      dark: { accent: '#b6abff', canvas: '#141722' }
    },
    readOnly: true,
    layout: (layout) => layout
      .removeBar(['annotate', 'shapes', 'insert', 'form', 'redact', 'measure', 'annotation'])
      .remove(['menu:document', 'panel:comments', 'panel:thumbnails'], { from: 'main' }),
    onReady: resolve
  }))
  const { document } = await viewer.documents.open({ kind: 'bytes', bytes })
  const scope = viewer.forDocument(document.id)
  // The comparison goes to a change right after opening.
  ignoreOpenAction(scope)
  const stage = scope.get('stage')
  const label = $(name + '-location')
  const showPage = () => {
    label.textContent = `Page ${stage.getCurrentPageIndex() + 1} of ${stage.getPageCount()}`
  }
  stage.onPageChanged(showPage)
  showPage()
  return { stage, label, annotations: scope.get('annotation'), markers: [] }
}

const toRect = ({ x, y, w, h }) => ({ x, y, width: w, height: h })

// Scroll a pane to a box on a page. A large PDF may still be laying out its pages,
// which can swallow the first scroll, so try again until the page is in view.
async function jump(pane, page, box) {
  const options = box ? { rect: toRect(box), align: { y: .25 }, behavior: 'instant' } : { behavior: 'instant' }
  for (let attempt = 0; attempt < 8; attempt += 1) {
    if (box) pane.stage.reveal(page, options)
    else pane.stage.goToPage(page, options)
    await new Promise((resolve) => setTimeout(resolve, attempt ? 250 : 80))
    if (pane.stage.getCurrentPageIndex() === page) return
  }
}

async function clearMarkers(pane) {
  await Promise.all(pane.markers.map((ref) => pane.annotations.delete(ref)))
  pane.markers = []
}

async function reveal(pane, target, color) {
  await clearMarkers(pane)
  if (!target) {
    pane.label.textContent = 'No matching PDF location'
    return
  }
  const page = target.page - 1
  await jump(pane, page, target.boxes[0])
  pane.label.textContent = target.anchor === 'comment'
    ? `Page ${target.page} · commented area`
    : `Page ${target.page} · ${target.approximate ? 'near ' : ''}source line ${target.line}`
  for (const box of target.boxes) {
    const { annotation } = await pane.annotations.create(page, {
      subtype: 'square', box: toRect(box), color, interiorColor: color, opacity: .2, strokeWidth: 1
    })
    pane.markers.push(annotation.ref)
  }
}

function renderDiff(diff) {
  const lines = diff.split('\n').map((text) => {
    const line = document.createElement('span')
    if (text.startsWith('-')) line.dataset.kind = 'removed'
    if (text.startsWith('+')) line.dataset.kind = 'added'
    line.textContent = text
    return line
  })
  const source = $('source-diff')
  source.replaceChildren(...lines)
  source.scrollTop = 0
  source.hidden = false
}

async function showChange() {
  $('build-error').hidden = true
  $('source-diff').hidden = true
  const file = Number($('changed-file').value)
  const hunk = Number($('changed-hunk').value)
  index = steps.findIndex((step) => step.file === file && step.hunk === hunk)
  $('position').textContent = `${index + 1} of ${steps.length}`
  $('previous').disabled = index === 0
  $('next').disabled = index === steps.length - 1
  $('change-nav').hidden = false
  const linked = $('linked-comments')
  linked.replaceChildren()
  for (const thread of threads.filter((item) => item.file === file && item.hunk === hunk)) {
    const card = document.createElement('section')
    card.className = 'thread-result'
    for (const [label, text] of [[`Comment · Page ${thread.page}`, thread.body], ['Agent reply', thread.reply]]) {
      if (!text) continue
      const heading = document.createElement('strong')
      heading.className = 'thread-label'
      heading.textContent = label
      const body = document.createElement('p')
      body.textContent = text
      card.append(heading, body)
    }
    linked.append(card)
  }
  linked.parentElement.scrollTop = 0
  $('change-notice').textContent = 'Loading change…'
  // If this change fails to load, the previous one must not pass for it.
  currentChange = null
  for (const pane of Object.values(panes)) {
    pane.label.textContent = ''
    await clearMarkers(pane)
  }
  if (!$('changed-hunk').value) {
    $('change-notice').textContent = 'No line changes to locate in the PDF.'
    await locateChange()
    viewed.add(index)
    return
  }
  const change = await (await request(`${comparisonRoute}/${file}/${hunk}`)).json()
  renderDiff(change.diff)
  $('change-notice').textContent = change.truncated ? 'Download the patch to see the rest of this change.' : ''
  currentChange = change
  await locateChange()
  viewed.add(index)
}

async function locateChange() {
  if (!$('inline-pane').hidden) {
    // latexdiff markup shifts text a little, so the proposed PDF's position is close, not exact.
    const target = currentChange?.proposed ?? currentChange?.original
    if (inlinePane && target) {
      const page = Math.min(target.page, inlinePane.stage.getPageCount())
      await jump(inlinePane, page - 1, page === target.page ? target.boxes[0] : null)
    }
    return
  }
  await Promise.all([
    reveal(panes.original, currentChange?.original, '#bd4149'),
    reveal(panes.proposed, currentChange?.proposed, '#218560')
  ])
}

function setupModes(EmbedPDF) {
  let loading = false
  function select(inline) {
    $('side-panes').hidden = inline
    $('inline-pane').hidden = !inline
    $('side-mode').setAttribute('aria-pressed', String(!inline))
    $('inline-mode').setAttribute('aria-pressed', String(inline))
    queueUpdate(locateChange)
  }
  $('side-mode').onclick = () => select(false)
  $('inline-mode').disabled = false
  $('inline-mode').onclick = async () => {
    select(true)
    if (inlinePane || loading) return
    loading = true
    $('build-error').hidden = true
    try {
      inlinePane = await openPane(EmbedPDF, 'inline', `proposal-inline/${revisionPath}`)
      if (!$('inline-pane').hidden) queueUpdate(locateChange)
    } catch (error) {
      if (!$('inline-pane').hidden) {
        select(false)
        report(error)
      }
    } finally {
      loading = false
    }
  }
}

function chooseFile(initialHunk = null) {
  const file = files[Number($('changed-file').value)]
  $('file-stats').textContent = file.added === null ? 'Binary change' : `+${file.added} additions · −${file.removed} deletions`
  $('changed-hunk').replaceChildren(...file.hunks.map(({ originalLine, proposedLine }, index) => {
    const locations = [
      originalLine && `Original line ${originalLine}`,
      proposedLine && `Proposed line ${proposedLine}`
    ].filter(Boolean)
    return new Option(locations.join(' → '), String(index))
  }))
  if (initialHunk !== null && file.hunks[initialHunk]) $('changed-hunk').value = String(initialHunk)
  $('change-picker').hidden = !file.hunks.length
  return showChange()
}

function queueUpdate(action) {
  updates = updates.then(action).catch((error) => {
    $('change-notice').textContent = 'Could not display this change.'
    report(error)
  })
}

function move(offset) {
  queueUpdate(() => {
    const step = steps[index + offset]
    if (!step) return
    $('changed-file').value = String(step.file)
    return chooseFile(step.hunk)
  })
}

$('previous').addEventListener('click', () => move(-1))
$('next').addEventListener('click', () => move(1))
$('locate').addEventListener('click', () => queueUpdate(() => currentChange ? locateChange() : showChange()))
$('accept').addEventListener('click', () => {
  $('scope').textContent = `This applies the entire proposal across ${files.length} ${files.length === 1 ? 'file' : 'files'}. You’ve opened ${viewed.size} of ${steps.length} changes in this view.`
  $('accept-dialog').showModal()
})
$('apply').addEventListener('click', async () => {
  $('apply').disabled = true
  $('apply').textContent = 'Checking saved files…'
  $('build-error').hidden = true
  try {
    await request('accept', { id: proposal, capture })
    $('accept').hidden = true
    $('comparison-status').textContent = 'Accepted'
  } catch (error) {
    report(error)
  } finally {
    $('apply').textContent = 'Apply patch'
    $('apply').disabled = false
    $('accept-dialog').close()
  }
})

try {
  if (!proposal || !capture) throw new Error('Choose a built proposal in PDF Review.')
  const [metadata, { default: EmbedPDF }] = await Promise.all([
    request(comparisonRoute).then((response) => response.json()),
    import('./embedpdf-sdk/embedpdf.js')
  ])
  $('document').textContent = metadata.root
  $('download').href = `proposal-patch/${revisionPath}`
  $('download').hidden = false
  const [original, proposed] = await Promise.all([
    openPane(EmbedPDF, 'original', 'pdf/' + metadata.baseline),
    openPane(EmbedPDF, 'proposed', `proposal-pdf/${revisionPath}`)
  ])
  panes = { original, proposed }
  setupModes(EmbedPDF)
  $('accept').hidden = !metadata.canAccept
  if (metadata.accepted) $('comparison-status').textContent = 'Accepted'
  files = metadata.files
  threads = metadata.threads ?? []
  // A binary or mode-only file still needs a stop in the review.
  steps = files.flatMap(({ hunks }, file) =>
    Array.from({ length: Math.max(1, hunks.length) }, (_, hunk) => ({ file, hunk })))
  if (files.length) {
    const file = $('changed-file')
    file.replaceChildren(...files.map(({ file }, index) => new Option(file, String(index))))
    const linkedFile = params.get('file')
    const linkedHunk = params.get('hunk')
    const hasLinkedFile = linkedFile !== null && /^\d+$/.test(linkedFile) && files[Number(linkedFile)]
    file.value = hasLinkedFile ? String(Number(linkedFile)) : '0'
    file.disabled = false
    file.addEventListener('change', () => queueUpdate(chooseFile))
    $('changed-hunk').addEventListener('change', () => queueUpdate(showChange))
    await chooseFile(hasLinkedFile && linkedHunk !== null && /^\d+$/.test(linkedHunk) ? Number(linkedHunk) : null)
  }
} catch (error) {
  report(error)
}
