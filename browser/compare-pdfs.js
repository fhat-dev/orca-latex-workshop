const $ = (id) => document.getElementById(id)
const params = new URLSearchParams(location.search)
const proposal = params.get('proposal')
const capture = params.get('capture')
const revisionPath = `${encodeURIComponent(proposal ?? '')}/${encodeURIComponent(capture ?? '')}`
const comparisonRoute = `proposal-comparison/${revisionPath}`
let files
let panes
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

async function reveal(pane, target, color) {
  await Promise.all(pane.markers.map((ref) => pane.annotations.delete(ref)))
  pane.markers = []
  if (!target) {
    pane.label.textContent = 'No matching PDF location'
    return
  }
  const page = target.page - 1
  pane.stage.reveal(page, { rect: toRect(target.boxes[0]), align: { y: .25 }, behavior: 'instant' })
  pane.label.textContent = `Page ${target.page} · source line ${target.line}`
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
  if (!$('changed-hunk').value) {
    $('change-notice').textContent = 'No line changes to locate in the PDF.'
    await Promise.all(Object.values(panes).map((pane) => reveal(pane, null)))
    return
  }
  const file = $('changed-file').value
  const hunk = $('changed-hunk').value
  const change = await (await request(`${comparisonRoute}/${file}/${hunk}`)).json()
  renderDiff(change.diff)
  $('change-notice').textContent = change.truncated ? 'Download the patch to see the rest of this change.' : ''
  await Promise.all([
    reveal(panes.original, change.original, '#bd4149'),
    reveal(panes.proposed, change.proposed, '#218560')
  ])
}

function chooseFile() {
  const file = files[Number($('changed-file').value)]
  $('file-stats').textContent = file.added === null ? 'Binary change' : `+${file.added} additions · −${file.removed} deletions`
  $('changed-hunk').replaceChildren(...file.hunks.map(({ originalLine, proposedLine }, index) => {
    const locations = [
      originalLine && `Original line ${originalLine}`,
      proposedLine && `Proposed line ${proposedLine}`
    ].filter(Boolean)
    return new Option(locations.join(' → '), String(index))
  }))
  $('change-picker').hidden = !file.hunks.length
  return showChange()
}

function queueUpdate(action) {
  updates = updates.then(action).catch(report)
}

$('accept').addEventListener('click', () => $('accept-dialog').showModal())
$('apply').addEventListener('click', async () => {
  $('apply').disabled = true
  $('build-error').hidden = true
  try {
    await request('accept', { id: proposal, capture })
    $('accept').hidden = true
    $('comparison-status').textContent = 'Accepted'
  } catch (error) {
    report(error)
  } finally {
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
  $('accept').hidden = !metadata.canAccept
  if (metadata.accepted) $('comparison-status').textContent = 'Accepted'
  files = metadata.files
  if (files.length) {
    const file = $('changed-file')
    file.replaceChildren(...files.map(({ file }, index) => new Option(file, String(index))))
    file.value = String(Math.max(0, files.findIndex(({ hunks }) => hunks.length)))
    file.disabled = false
    file.addEventListener('change', () => queueUpdate(chooseFile))
    $('changed-hunk').addEventListener('change', () => queueUpdate(showChange))
    await chooseFile()
  }
} catch (error) {
  report(error)
}
