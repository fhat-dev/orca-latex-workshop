import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { gzipSync } from 'node:zlib'
import { forwardSync, inverseSync, mapSnapshotLine, openExternalViewer, pdfFilterCss, pdfState, registerPdfSynctex, splitCommandLine } from '../worker/pdf-synctex.mjs'
import { describeForward } from '../editor/features/synctex.js'
import { pdfViewCss, prepareView, viewDefaults } from '../browser/pdf-view.js'
import { clampToPage, followForwardSync, resetForwardSync, unionRect } from '../browser/pdf-synctex.js'
import { startServer } from '../worker/server.mjs'
import { createSynctex } from '../worker/synctex.mjs'

const SP = 65781.76 // scaled points per PDF point
const sp = (points) => Math.round(points * SP)

/** A one-page SyncTeX file: each line is `[tag, line, x, baseline, width]` in PDF points. */
function synctexText(inputs, lines) {
  const records = lines.map(([tag, line, x, y, w]) =>
    `(${tag},${line}:${sp(x)},${sp(y)}:${sp(w)},${sp(8)},${sp(2)}\nx${tag},${line}:${sp(x)},${sp(y)}\n)`)
  return ['SyncTeX Version:1', ...inputs.map((file, index) => `Input:${index + 1}:${file}`),
    'Output:pdf', 'Magnification:1000', 'Unit:1', 'X Offset:0', 'Y Offset:0', 'Content:',
    '{1', `[1,1:0,0:${sp(595)},${sp(842)},0`, ...records, ']', '}1', 'Postamble:', ''].join('\n')
}

async function fixture(t) {
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), 'orca-latex-synctex-')))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const worktree = path.join(directory, 'worktree')
  const snapshot = path.join(directory, 'revision', 'source')
  const output = path.join(directory, 'revision', 'output')
  await Promise.all([mkdir(path.join(worktree, 'chapters'), { recursive: true }),
    mkdir(path.join(snapshot, 'chapters'), { recursive: true }), mkdir(output, { recursive: true })])
  const main = '\\documentclass{article}\n\\begin{document}\nFirst line.\n\\input{chapters/one}\n\\end{document}\n'
  const chapter = 'Alpha sentence.\nBeta sentence.\nGamma sentence.\n'
  await Promise.all([
    writeFile(path.join(snapshot, 'main.tex'), main), writeFile(path.join(worktree, 'main.tex'), main),
    writeFile(path.join(snapshot, 'chapters', 'one.tex'), chapter),
    writeFile(path.join(worktree, 'chapters', 'one.tex'), chapter),
    writeFile(path.join(snapshot, 'style.sty'), '% style\n')
  ])
  const synctex = path.join(output, 'main.synctex.gz')
  await writeFile(synctex, gzipSync(synctexText(
    [path.join(snapshot, 'main.tex'), path.join(snapshot, 'chapters', 'one.tex'), path.join(snapshot, 'style.sty'), '/usr/share/texmf/article.cls'],
    [[1, 3, 72, 100, 200], [2, 1, 72, 120, 200], [2, 2, 72, 140, 200], [2, 3, 72, 160, 200], [3, 1, 72, 180, 200], [4, 1, 72, 200, 200]]
  )))
  const pdf = path.join(output, 'main.pdf')
  await writeFile(pdf, '%PDF-1.5 fixture\n')
  const revision = { id: randomUUID(), snapshot, root: path.join(snapshot, 'main.tex'), pdf, synctex }
  const sync = createSynctex({ synctexPath: synctex, rootDir: snapshot })
  const opened = []
  const session = {
    workspace: { id: 'w', path: worktree },
    directory: path.join(directory, 'session'),
    settings: {},
    async revision(id) {
      if (id !== revision.id) throw new Error('Unknown PDF revision.')
      return revision
    },
    syncFor: () => sync,
    touch() {},
    busy: 0
  }
  const openSource = async (workspace, source) => {
    opened.push({ workspace: workspace.id, ...source })
    return { opened: true }
  }
  return { directory, worktree, snapshot, revision, session, opened, openSource }
}

test('inverse SyncTeX opens the worktree file and line under a PDF point', async (t) => {
  const { worktree, revision, session, opened, openSource } = await fixture(t)
  const click = (y) => inverseSync(session, { revision: revision.id, page: 1, x: 100, y }, openSource)

  const result = await click(138)
  assert.deepEqual(result.source, { file: path.join('chapters', 'one.tex'), line: 2 })
  assert.equal(result.approximate, false)
  assert.deepEqual(opened.at(-1), { workspace: 'w', file: path.join('chapters', 'one.tex'), line: 2 })
  assert.equal((await click(98)).source.line, 3)

  // A line added above moves the match; an unmatched line falls back to the same number.
  await writeFile(path.join(worktree, 'chapters', 'one.tex'), 'New opening.\nAlpha sentence.\nBeta sentence.\nGamma sentence.\n')
  assert.deepEqual((await click(138)).source, { file: path.join('chapters', 'one.tex'), line: 3 })
  await writeFile(path.join(worktree, 'chapters', 'one.tex'), 'Rewritten.\nCompletely.\n')
  const moved = await click(138)
  assert.equal(moved.approximate, true)
  assert.equal(moved.source.line, 2)

  await assert.rejects(click(178), /style\.sty, which is not a \.tex file/)
  await assert.rejects(click(198), /outside the project/)
  await rm(path.join(worktree, 'chapters', 'one.tex'))
  await assert.rejects(click(138), /no longer in this worktree/)
  await assert.rejects(inverseSync(session, { revision: 'nope', page: 1, x: 1, y: 1 }, openSource), /Click a page/)
  await assert.rejects(inverseSync(session, { revision: revision.id, page: 0, x: 1, y: 1 }, openSource), /Click a page/)
})

test('snapshot lines map to the worktree by text when the file changed', async (t) => {
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), 'orca-latex-lines-')))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const before = path.join(directory, 'before.tex')
  const after = path.join(directory, 'after.tex')
  await writeFile(before, 'a\nb\nc\n')
  await writeFile(after, 'a\r\nb\r\nc\r\n')
  assert.deepEqual(await mapSnapshotLine(before, after, 2), { line: 2, approximate: false })
  await writeFile(after, 'x\nb\nb\nc\n')
  // Ambiguous text: keep the line when it is one of the matches, else fall back.
  assert.deepEqual(await mapSnapshotLine(before, after, 2), { line: 2, approximate: false })
  await writeFile(after, 'x\ny\nb\nb\n')
  assert.deepEqual(await mapSnapshotLine(before, after, 2), { line: 2, approximate: true })
  await writeFile(after, 'only\n')
  assert.deepEqual(await mapSnapshotLine(before, after, 3), { line: 2, approximate: true })
})

test('browser state carries the SyncTeX trigger setting', () => {
  assert.equal(pdfState({ settings: {} }).pdfSync.inverseTrigger, 'modClick')
  assert.equal(pdfState({ settings: { synctexInverseTrigger: 'doubleClick' } }).pdfSync.inverseTrigger, 'doubleClick')
  assert.equal(pdfState({ settings: { synctexInverseTrigger: 'bogus' } }).pdfSync.inverseTrigger, 'modClick')
})

test('the review server routes inverse SyncTeX and serves the browser module', async (t) => {
  const { revision, session, opened, openSource } = await fixture(t)
  session.state = async () => ({ root: 'main.tex' })
  session.trackPreview = () => {}
  session.watching = true
  const server = await startServer({ call: async () => ({}) }, { openSource })
  t.after(() => server.close())
  const url = server.register(session)
  const origin = new URL(url).origin
  const post = (route, body) => fetch(url + route, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin }, body: JSON.stringify(body)
  })
  const response = await post('synctex-inverse', { revision: revision.id, page: 1, x: 100, y: 158 })
  assert.equal(response.status, 200)
  assert.deepEqual((await response.json()).source, { file: path.join('chapters', 'one.tex'), line: 3 })
  assert.equal(opened.length, 1)
  assert.equal((await post('synctex-inverse', { revision: revision.id, page: 1, x: 100, y: 198 })).status, 400)

  const state = await (await fetch(url + 'state')).json()
  assert.equal(state.root, 'main.tex')
  assert.equal(state.pdfSync.inverseTrigger, 'modClick')
  const script = await fetch(url + 'pdf-synctex.js')
  assert.equal(script.status, 200)
  assert.match(script.headers.get('content-type'), /javascript/)
})

test('forward SyncTeX stores a browser target for the latest PDF', async (t) => {
  const { worktree, revision, session } = await fixture(t)
  const file = path.join('chapters', 'one.tex')
  await assert.rejects(forwardSync(session, { file, line: 2 }), /Compile the document first/)
  session.latest = revision
  // Fresh: polled within 10 s (entries expire 90 s after a poll). Stale: a tab closed a minute ago.
  session.previews = new Map([['a', { expires: Date.now() + 89_000 }], ['b', { expires: Date.now() + 30_000 }], ['c', { expires: Date.now() - 1 }]])

  const result = await forwardSync(session, { file, line: 2 })
  assert.deepEqual(result, { page: 1, viewers: 1 })
  const target = session.synctexTarget
  assert.equal(target.revision, revision.id)
  assert.equal(target.page, 1)
  assert.equal(target.boxes.length, 1)
  assert.ok(Math.abs(target.boxes[0].y - 132) < 0.01)
  assert.deepEqual(pdfState(session).pdfSync.target, target)
  assert.equal(pdfState(session).pdfSync.indicator, true)
  session.settings = { synctexIndicator: false }
  assert.equal(pdfState(session).pdfSync.indicator, false)

  // A line added in the saved worktree file maps back to the line SyncTeX knows.
  await writeFile(path.join(worktree, file), 'New opening.\nAlpha sentence.\nBeta sentence.\nGamma sentence.\n')
  await forwardSync(session, { file, line: 4 })
  assert.ok(Math.abs(session.synctexTarget.boxes[0].y - 152) < 0.01)
  assert.notEqual(session.synctexTarget.id, target.id)

  // After a build it only runs when the setting is on.
  const before = session.synctexTarget
  assert.deepEqual(await forwardSync(session, { file, line: 2, auto: true }), { skipped: true })
  assert.equal(session.synctexTarget, before)
  session.settings = { synctexAfterBuild: true }
  assert.equal((await forwardSync(session, { file, line: 2, auto: true })).page, 1)

  await assert.rejects(forwardSync(session, { file: '../x.tex', line: 1 }), /Open a \.tex file/)
  await assert.rejects(forwardSync(session, { file: path.join(worktree, file), line: 1 }), /Open a \.tex file/)
  await assert.rejects(forwardSync(session, { file, line: 0 }), /Open a \.tex file/)
  await assert.rejects(forwardSync(session, { file: 'missing.tex', line: 1 }), /not part of the latest build/)
  await writeFile(path.join(revision.snapshot, 'unused.tex'), 'Never input.\n')
  await assert.rejects(forwardSync(session, { file: 'unused.tex', line: 1 }), /did not find unused\.tex/)
})

test('the editor reaches forward SyncTeX through a panel request', async (t) => {
  const { revision, session } = await fixture(t)
  session.latest = revision
  let touched = 0
  session.touch = () => { touched += 1 }
  const handlers = new Map()
  registerPdfSynctex({ panels: { handle: (name, handler) => handlers.set(name, handler) } },
    { sessions: new Map([['k', Promise.resolve({ session })]]) })
  const forward = handlers.get('synctex.forward')
  assert.equal((await forward({ key: 'k', file: 'main.tex', line: 3 })).page, 1)
  assert.equal(touched, 1)
  assert.deepEqual(await forward({ key: 'k', file: 'main.tex', line: 3, auto: 'yes' }), { page: 1, viewers: 0 })

  // After a build, only the tab that last took the focus (or asked by hand) moves the PDF.
  session.settings = { synctexAfterBuild: true }
  const focus = handlers.get('synctex.focus')
  assert.deepEqual(await focus({ key: 'k', tab: 'tab-a' }), { ok: true })
  assert.deepEqual(await focus({ key: 'k', tab: '../bad tab' }), { ok: false })
  assert.deepEqual(await focus({ key: 'gone', tab: 'tab-b' }), { ok: false })
  assert.equal(session.synctexFocusTab, 'tab-a')
  assert.deepEqual(await forward({ key: 'k', file: 'main.tex', line: 3, auto: true, tab: 'tab-b' }), { skipped: true })
  assert.equal((await forward({ key: 'k', file: 'main.tex', line: 3, auto: true, tab: 'tab-a' })).page, 1)
  await forward({ key: 'k', file: 'main.tex', line: 3, tab: 'tab-b' })
  assert.equal(session.synctexFocusTab, 'tab-b')
  assert.deepEqual(await forward({ key: 'k', file: 'main.tex', line: 3, auto: true, tab: 'tab-a' }), { skipped: true })
  await assert.rejects(forward({ key: 'gone', file: 'main.tex', line: 3 }), /session expired/)
})

test('the browser indicator covers every box and stays on the page', () => {
  const rect = unionRect([{ x: 72, y: 100, w: 200, h: 10 }, { x: 60, y: 112, w: 50, h: 10 }])
  assert.deepEqual(rect, { x: 60, y: 100, width: 212, height: 22 })
  const page = { width: 794, height: 1123, contentScale: 4 / 3, rotation: 0 }
  assert.deepEqual(clampToPage({ x: 125, y: 10, width: 600, height: 12 }, page), { x: 125, y: 10, width: 595.5 - 125, height: 12 })
  assert.deepEqual(clampToPage(rect, null), rect)
})

test('PDF colour filters parse into safe CSS and apply only when asked', () => {
  assert.equal(pdfFilterCss(''), 'invert(100%)')
  assert.equal(pdfFilterCss(undefined), 'invert(100%)')
  assert.equal(pdfFilterCss('invert=90 brightness=110 sepia=20'), 'invert(90%) brightness(110%) sepia(20%)')
  assert.equal(pdfFilterCss('Hue-Rotate: 180, greyscale=100'), 'invert(100%) grayscale(100%) hue-rotate(180deg)')
  assert.equal(pdfFilterCss('invert=500 brightness=-5 hue=720'), 'invert(100%) brightness(0%) hue-rotate(360deg)')
  // Anything that is not a known name and a number never reaches the stylesheet.
  assert.equal(pdfFilterCss('invert=0; } body { display: none'), 'invert(0%)')
  assert.equal(pdfFilterCss('url(x) blur=4'), 'invert(100%)')

  assert.equal(pdfState({ settings: {} }).pdfView.invertMode, 'never')
  assert.equal(pdfState({ settings: {} }).pdfView.filter, 'invert(100%)')
  assert.equal(pdfState({ settings: { pdfInvertMode: 'auto' } }).pdfView.invertMode, 'auto')
  assert.equal(pdfState({ settings: { pdfInvertMode: 'sometimes' } }).pdfView.invertMode, 'never')

  assert.equal(pdfViewCss({ invertMode: 'never', filter: 'invert(100%)' }), '')
  assert.equal(pdfViewCss(undefined), '')
  assert.equal(pdfViewCss({ invertMode: 'always', filter: 'invert(100%)' }),
    'img[draggable="false"][src^="blob:"] { filter: invert(100%); }')
  assert.match(pdfViewCss({ invertMode: 'auto', filter: 'invert(100%)' }), /^@media \(prefers-color-scheme: dark\) \{ img/)
})

test('viewer defaults apply to the first PDF and the reader choices survive a rebuild', () => {
  const view = (settings) => pdfState({ settings }).pdfView
  assert.deepEqual(viewDefaults(view({})), { stage: {}, zoom: null, sidebar: false })
  assert.deepEqual(viewDefaults(view({ pdfZoom: 'fit-width', pdfScrollMode: 'wrapped', pdfSpreadMode: 'odd', pdfSidebar: true })), {
    stage: { flow: 'continuous', layout: 'grid', columns: 'auto', spread: 'odd' }, zoom: { mode: 'fit-width' }, sidebar: true
  })
  assert.equal(viewDefaults(view({ pdfZoom: '125' })).zoom, 1.25)
  assert.deepEqual(viewDefaults(view({ pdfScrollMode: 'page' })).stage, { flow: 'paged', layout: 'vertical' })
  assert.deepEqual(view({ pdfZoom: '7', pdfScrollMode: 'diagonal', pdfSpreadMode: 'all', pdfSidebar: 'yes' }),
    { ...view({}), zoom: 'default', scrollMode: 'default', spreadMode: 'default', sidebar: false })

  function fakeScope(settings = {}, open = false) {
    const calls = []
    const stage = { getSettings: () => settings, updateSettings: (patch) => calls.push(['settings', patch]), zoomTo: (zoom) => calls.push(['zoom', zoom]) }
    const shell = { isOpen: (id) => open && id === 'thumbnails', open: (id) => calls.push(['open', id]) }
    return { calls, get: (name) => ({ stage, shell })[name] }
  }
  const first = fakeScope()
  prepareView({ scope: first, view: view({ pdfZoom: 'fit-page', pdfSpreadMode: 'even', pdfSidebar: true }) })
  assert.deepEqual(first.calls, [['settings', { spread: 'even' }], ['zoom', { mode: 'fit-page' }], ['open', 'thumbnails']])

  const untouched = fakeScope()
  prepareView({ scope: untouched, view: view({}) })
  assert.deepEqual(untouched.calls, [])

  const previous = fakeScope({ flow: 'paged', layout: 'horizontal', spread: 'odd', columns: 'square', zoom: 2 }, true)
  const next = fakeScope()
  prepareView({ previous, scope: next, view: view({ pdfZoom: 'fit-page' }) })
  assert.deepEqual(next.calls, [['settings', { flow: 'paged', layout: 'horizontal', spread: 'odd', columns: 'square' }], ['open', 'thumbnails']])

  const broken = { get: () => { throw new Error('not ready') } }
  assert.doesNotThrow(() => prepareView({ scope: broken, view: view({}) }))
})

test('an external viewer command runs without a shell on a stable PDF copy', async (t) => {
  assert.deepEqual(splitCommandLine('/bin/viewer -r %LINE% %PDF% %TEX%'), ['/bin/viewer', '-r', '%LINE%', '%PDF%', '%TEX%'])
  assert.deepEqual(splitCommandLine('"/Applications/My Viewer.app/x" --forward "%LINE%:0:%TEX%" \'a b\' ""'),
    ['/Applications/My Viewer.app/x', '--forward', '%LINE%:0:%TEX%', 'a b', ''])
  assert.deepEqual(splitCommandLine('a "say \\"hi\\"" $(rm) ; b'), ['a', 'say "hi"', '$(rm)', ';', 'b'])
  assert.throws(() => splitCommandLine('a "open'), /unclosed quote/)

  const { directory, revision, session } = await fixture(t)
  session.latest = revision
  const file = path.join('chapters', 'one.tex')
  const runs = []
  const fake = async (program, args) => { runs.push([program, args]) }

  // Off by default, and never after a build.
  assert.equal((await forwardSync(session, { file, line: 2 }, fake)).external, undefined)
  session.settings = { pdfExternalViewer: `${process.execPath} -r %LINE% %PDF% "%TEX%" %PAGE%`, synctexAfterBuild: true }
  assert.equal((await forwardSync(session, { file, line: 2, auto: true }, fake)).external, undefined)
  assert.equal(runs.length, 0)

  const result = await forwardSync(session, { file, line: 2 }, fake)
  assert.deepEqual(result.external, { opened: true })
  const stable = path.join(session.directory, 'external', 'main.pdf')
  assert.deepEqual(runs[0], [process.execPath, ['-r', '2', stable, path.join(revision.snapshot, file), '1']])
  assert.equal(await readFile(stable, 'utf8'), '%PDF-1.5 fixture\n')
  assert.ok(await readFile(path.join(session.directory, 'external', 'main.synctex.gz')))

  session.settings = { pdfExternalViewer: 'displayline %PDF%' }
  assert.match((await forwardSync(session, { file, line: 2 }, fake)).external.error, /absolute program path/)
  session.settings = { pdfExternalViewer: path.join(directory, 'missing-viewer') + ' %PDF%' }
  assert.match((await forwardSync(session, { file, line: 2 }, fake)).external.error, /was not found/)
  assert.equal(describeForward({ page: 1, viewers: 0, external: { error: 'No viewer.' } }), 'No viewer.')
  assert.equal(describeForward({ page: 1, viewers: 0, external: { opened: true } }), 'Page 1')
  assert.equal(describeForward({ page: 4, viewers: 1 }), 'Page 4')
  assert.equal(describeForward({ page: 3, viewers: 0 }), 'Page 3. Open in browser to see it.')
  assert.equal(describeForward({ skipped: true }), '')

  // The real launcher passes each argument as is: here Node writes them to a file.
  const out = path.join(directory, 'args.json')
  const script = "require('fs').writeFileSync(process.argv[1], JSON.stringify(process.argv.slice(2)))"
  await openExternalViewer({ ...session, settings: { pdfExternalViewer: `"${process.execPath}" -e "${script}" "${out}" %LINE% "x;%PAGE%"` } },
    revision, { file: 'a b.tex', line: 7, page: 2 })
  let written
  for (let attempt = 0; attempt < 50 && !written; attempt += 1) {
    written = await readFile(out, 'utf8').catch(() => null)
    if (!written) await delay(100)
  }
  assert.deepEqual(JSON.parse(written), ['7', 'x;2'])
})

test('the browser follows Show in PDF targets only when it can show them', async () => {
  function page(revision, { selecting = false } = {}) {
    const calls = []
    const stage = {
      reveal: (index, options) => calls.push(['reveal', index, options.rect]),
      getPageBox: () => ({ width: 794, height: 1123, contentScale: 4 / 3, rotation: 0 })
    }
    const annotation = {
      create: async (index, input) => { calls.push(['mark', index, input.subtype]); return { annotation: { ref: 'mark' } } },
      delete: async (ref) => calls.push(['unmark', ref])
    }
    const selection = { hasSelection: () => selecting }
    return { calls, current: { revision, scope: { get: (name) => ({ stage, annotation, selection })[name] } } }
  }
  const target = (id, revision, age = 0) => ({ id, revision, page: 2, boxes: [{ x: 72, y: 100, w: 200, h: 10 }], at: Date.now() - age })
  const messages = []
  const feedback = (message) => messages.push(message)
  const follow = (state, current, options = {}) => followForwardSync({ state, current, pinned: false, busy: false, feedback, ...options })

  // A target already old when the page loads is history, not a request.
  resetForwardSync()
  let view = page('r1')
  await follow({ pdfSync: { target: target('old', 'r1', 60_000), indicator: true } }, view.current)
  assert.deepEqual(view.calls, [])

  // A fresh target on the shown revision scrolls and marks it.
  await follow({ pdfSync: { target: target('t1', 'r1'), indicator: true } }, view.current)
  assert.deepEqual(view.calls.map(([kind]) => kind), ['reveal', 'mark'])
  assert.equal(view.calls[0][1], 1)
  await follow({ pdfSync: { target: target('t1', 'r1'), indicator: true } }, view.current)
  assert.equal(view.calls.length, 2, 'a target is followed once')

  // Without the indicator it only scrolls (and clears the previous mark).
  view = page('r1')
  await follow({ pdfSync: { target: target('t2', 'r1'), indicator: false } }, view.current)
  assert.deepEqual(view.calls.map(([kind]) => kind), ['reveal'])

  // Pinned to an earlier PDF or drafting a comment: dropped with a message.
  view = page('r1')
  await follow({ pdfSync: { target: target('t3', 'r1'), indicator: true } }, view.current, { pinned: true })
  await follow({ pdfSync: { target: target('t4', 'r1'), indicator: true } }, view.current, { busy: true })
  assert.deepEqual(view.calls, [])
  assert.match(messages.at(-2), /Back to live PDF/)
  assert.match(messages.at(-1), /Finish or cancel the comment/)

  // Waiting for the new revision: followed once it loads.
  view = page('r1')
  await follow({ pdfSync: { target: target('t5', 'r2'), indicator: true } }, view.current)
  assert.deepEqual(view.calls, [])
  view = page('r2')
  await follow({ pdfSync: { target: target('t5', 'r2'), indicator: true } }, view.current)
  assert.equal(view.calls[0][0], 'reveal')

  // A selection holds the new revision back: say so once, then drop it when stale.
  messages.length = 0
  view = page('r2', { selecting: true })
  await follow({ pdfSync: { target: target('t6', 'r3'), indicator: true } }, view.current)
  await follow({ pdfSync: { target: target('t6', 'r3'), indicator: true } }, view.current)
  assert.deepEqual(messages, ['Clear the PDF selection to follow Show in PDF.'])
  await follow({ pdfSync: { target: target('t6', 'r3', 60_000), indicator: true } }, view.current)
  assert.equal(messages.at(-1), 'Show in PDF timed out. Press it again.')
  view = page('r3')
  await follow({ pdfSync: { target: target('t6', 'r3', 60_000), indicator: true } }, view.current)
  assert.deepEqual(view.calls, [], 'a stale target is not followed later')

  // No target at all.
  await follow({ pdfSync: { target: null } }, view.current)
  await follow({}, view.current)
  assert.deepEqual(view.calls, [])
})
