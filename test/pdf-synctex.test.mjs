import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { gzipSync } from 'node:zlib'
import { inverseSync, mapSnapshotLine, pdfState } from '../worker/pdf-synctex.mjs'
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
  const revision = { id: randomUUID(), snapshot, root: path.join(snapshot, 'main.tex'), synctex }
  const sync = createSynctex({ synctexPath: synctex, rootDir: snapshot })
  const opened = []
  const session = {
    workspace: { id: 'w', path: worktree },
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
