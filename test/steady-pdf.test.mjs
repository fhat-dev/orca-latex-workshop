// The review page keeps still through a rebuild, and a save that changes nothing does not reach it.
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, symlink, unlink, utimes, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { describe, test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { holdView } from '../browser/held-view.js'
import { buildSnapshot } from '../worker/build.mjs'
import { copySources, sameSources } from '../worker/files.mjs'
import { pdfLook } from '../worker/pdf-look.mjs'
import { Session } from '../worker/session.mjs'
import { detectTools } from '../worker/tools.mjs'

const { tools } = await detectTools()
const skip = tools.latexmk && tools.pdflatex ? false : 'latexmk and pdfLaTeX required'
const article = (body) => `\\documentclass{article}\n\\begin{document}\n${body}\n\\end{document}\n`

async function folder(t) {
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), 'orca-steady-')))
  t.after(() => rm(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 20 }))
  const source = path.join(directory, 'source')
  await mkdir(source)
  return { directory, source, save: (text) => writeFile(path.join(source, 'main.tex'), text) }
}

/** A session without a file watcher. `run(automatic)` tells whether a build ran. */
async function open(t, settings = {}) {
  const place = await folder(t)
  await place.save(article('One \\today.'))
  const session = new Session({
    workspace: { path: place.source }, root: 'main.tex', directory: path.join(place.directory, 'store'), settings
  })
  t.after(() => session.close())
  await session.open({ build: false })
  async function run(automatic = true) {
    const before = session.buildNumber
    session.pending = { automatic, due: 0 }
    await session.build()
    return session.buildNumber > before
  }
  return { ...place, session, run }
}

describe('a steady PDF', { concurrency: 4 }, () => {
test('an automatic build does not run when no saved file changed', { skip }, async (t) => {
  const { session, source, save, run } = await open(t)
  assert.equal(await run(), true)
  const first = session.latest.id
  const file = path.join(source, 'main.tex')
  // An event without a change, the same text saved again, and a new time only.
  assert.equal(await run(), false)
  await save(await readFile(file, 'utf8'))
  assert.equal(await run(), false)
  await utimes(file, new Date(), new Date(Date.now() + 5000))
  assert.equal(await run(), false)
  assert.deepEqual([session.status, session.building, session.latest.id], ['ready', false, first])
  // Another file, a changed text and the old text again are changes.
  await writeFile(path.join(source, 'notes.txt'), 'new')
  assert.equal(await run(), true)
  await unlink(path.join(source, 'notes.txt'))
  assert.equal(await run(), true)
  await save(article('Two \\today.'))
  assert.equal(await run(), true)
  const second = session.latest.id
  await save(article('One \\today.'))
  assert.equal(await run(), true)
  assert.equal(new Set([first, second, session.latest.id]).size, 3)
})

test('Rebuild, changed settings and a failed build always build', { skip }, async (t) => {
  const { session, save, run } = await open(t)
  await run()
  assert.equal(await run(false), true)
  session.updateSettings({ autoCompile: true, engine: 'pdflatex' })
  assert.equal(await run(), true)
  assert.equal(await run(), false)
  await save(article('\\undefinedHere'))
  assert.equal(await run(), true)
  assert.equal(session.status, 'failed')
  assert.equal(await run(), true)
  // The text of the last PDF again: the failure has to go away.
  await save(article('One \\today.'))
  assert.equal(await run(), true)
  assert.equal(session.status, 'ready')
})

test('a Rebuild requested during the check for changes runs after it', { skip }, async (t) => {
  const { session, run } = await open(t)
  await run()
  session.pending = { automatic: true, due: 0 }
  const check = session.build()
  session.schedule(0)
  assert.equal(session.status, 'building')
  await check
  while (session.pending || session.building) await delay(10)
  assert.deepEqual([session.buildNumber, session.status], [2, 'ready'])
})

test('a build that can read files outside the worktree always runs', { skip }, async (t) => {
  const { directory, session, save, run } = await open(t)
  const styles = path.join(directory, 'styles')
  await mkdir(styles)
  await writeFile(path.join(styles, 'shared.sty'), '\\newcommand{\\shared}{Before}')
  await save('\\RequirePackage{shared}\n' + article('\\shared'))
  session.settings = { buildSearchPaths: styles }
  assert.equal(await run(), true)
  const first = session.latest.id
  await writeFile(path.join(styles, 'shared.sty'), '\\newcommand{\\shared}{After}')
  assert.equal(await run(), true)
  assert.notEqual(session.latest.id, first)
  const script = path.join(directory, 'build.mjs')
  await writeFile(script, `import { copyFileSync } from 'node:fs'\ncopyFileSync(${JSON.stringify(session.latest.pdf)}, 'main.pdf')\n`)
  session.settings = { buildExternalCommand: `"${process.execPath}" "${script}"` }
  await run()
  assert.equal(session.status, 'ready', session.error)
  assert.equal(await run(), true)
})

test('a Rebuild that gives the same PDF keeps the version', { skip }, async (t) => {
  const { session, directory, save, run } = await open(t)
  await run()
  const first = session.latest.id
  assert.equal(await run(false), true)
  assert.deepEqual([session.status, session.latest.id], ['ready', first])
  assert.deepEqual(await readdir(path.join(directory, 'store', 'revisions')), [first])
  assert.ok((await stat(session.latest.pdf)).isFile())
  // The same look from other sources is a new version: Show in PDF and comments need its lines.
  await save('% a remark\n' + article('One \\today.'))
  await run()
  assert.notEqual(session.latest.id, first)
})

test('sources are the same when a new copy of them would be', async (t) => {
  const { directory, source, save } = await folder(t)
  await save('one')
  await mkdir(path.join(source, 'parts'))
  await writeFile(path.join(source, 'parts', 'a.tex'), 'a')
  await symlink('main.tex', path.join(source, 'link.tex'))
  await symlink(os.tmpdir(), path.join(source, 'outside'))
  const copy = path.join(directory, 'copy')
  await copySources(source, copy)
  assert.equal(await sameSources(source, copy), true)
  // The same size, a moment later.
  await writeFile(path.join(source, 'parts', 'a.tex'), 'b')
  assert.equal(await sameSources(source, copy), false)
  await writeFile(path.join(source, 'parts', 'a.tex'), 'a')
  assert.equal(await sameSources(source, copy), true)
  await unlink(path.join(source, 'link.tex'))
  await symlink('parts/a.tex', path.join(source, 'link.tex'))
  assert.equal(await sameSources(source, copy), false)
})

test('only dates, IDs and font tags are left out of what a PDF looks like', () => {
  const pdf = ({ date = '20260101000000Z', id = 'AA', text = 'Hello', build = 'b1', tag = 'ABCDEF', minute = '1315' } = {}) => Buffer.from(
    `%PDF-1.5\n1 0 obj\n<< /Length ${text.length} >>\nstream\n${text}\nendstream\nendobj\n` +
    `2 0 obj << /Creator( XeTeX output 2026.01.01:${minute}) /CreationDate (D:${date}) /File (/x/${build}/a.pdf) /BaseFont /${tag}+CMR10 >> endobj\n` +
    `xref\n0 3\n00000 n\ntrailer << /ID [<${id}> <${id}>] >>\nstartxref\n${id.length}\n%%EOF\n`)
  const look = (options) => pdfLook(pdf(options), options?.build ?? 'b1')
  assert.equal(look({ date: '20270202020202+01\'00\'', id: 'BBCC', build: 'b2', tag: 'ZZZZZZ', minute: '1316' }), look())
  assert.notEqual(look({ text: 'Hullo' }), look())
  // A date in the text is text.
  assert.notEqual(look({ text: 'D:20260101000000Z' }), look({ text: 'D:20260202000000Z' }))
})

for (const engine of ['pdflatex', 'xelatex', 'lualatex']) {
  test(`two builds with ${engine} look the same, and a changed word does not`, { skip: skip || !tools[engine] }, async (t) => {
    const { directory, source, save } = await folder(t)
    const looks = []
    for (const word of ['one', 'one', 'two']) {
      await save(article(`\\today{} ${word} $x^2$ \\textbf{bold}`))
      const { revision, error } = await buildSnapshot(path.join(directory, 'builds'), source, 'main.tex', undefined, { engine })
      assert.ok(revision, error)
      looks.push(pdfLook(await readFile(revision.pdf), revision.id))
    }
    assert.equal(looks[0], looks[1])
    assert.notEqual(looks[1], looks[2])
  })
}

test('the still copy stays until the pages under it are drawn', async (t) => {
  const box = { left: 0, top: 0, right: 600, bottom: 800, width: 600, height: 800 }
  const page = (complete) => ({ complete, naturalWidth: 9, style: { left: '0px' }, getBoundingClientRect: () => box })
  let pictures = [page(true)]
  const shadowRoot = { childNodes: [], adoptedStyleSheets: [], querySelectorAll: () => pictures }
  const shown = []
  const container = {
    querySelector: () => ({ shadowRoot, attributes: [] }), getBoundingClientRect: () => box, append: (copy) => shown.push(copy)
  }
  Object.assign(globalThis, {
    document: { createElement: () => ({ dataset: {}, setAttribute() {}, attachShadow: () => ({ append() {} }), remove: () => shown.pop() }) },
    requestAnimationFrame: (callback) => setTimeout(callback, 1)
  })
  t.after(() => { delete globalThis.document; delete globalThis.requestAnimationFrame })
  const held = holdView(container)
  assert.equal(shown.length, 1)
  let ready = false
  pictures = []
  const waiting = held.ready().then(() => { ready = true })
  await delay(60)
  assert.equal(ready, false)
  pictures = [page(false)]
  await delay(60)
  assert.equal(ready, false)
  pictures = [page(true)]
  await waiting
  held.release()
  assert.equal(shown.length, 0)
  // A page that never gets drawn does not hold the new version back for good.
  const other = holdView(container, { limit: 50 })
  pictures = []
  await other.ready()
})
})
