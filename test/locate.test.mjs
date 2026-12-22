import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createLocator } from '../worker/locate.mjs'

const PAPER = '\\documentclass{article}\n\\begin{document}\nPaper\n\\end{document}\n'
const OTHER = PAPER.replace('Paper', 'Other')
const ask = (prefix) => ({ prefix, complete: true, options: {} })

async function worktrees(t, files) {
  const base = await mkdtemp(path.join(os.tmpdir(), 'lw-locate-'))
  t.after(() => rm(base, { recursive: true, force: true }))
  const rows = []
  for (const [name, text] of Object.entries(files)) {
    const dir = path.join(base, name)
    await mkdir(path.join(dir, 'paper'), { recursive: true })
    if (text) await writeFile(path.join(dir, 'paper', 'main.tex'), text)
    rows.push({ id: name, name, kind: 'worktree', hostId: 'local', projectId: 'p', path: dir })
  }
  return rows
}

test('a file open in a second window is found when another workspace is focused', async (t) => {
  const rows = await worktrees(t, { empty: null, main: PAPER, other: OTHER })
  for (const focused of ['empty', 'other', undefined]) {
    const { row, discovery } = await createLocator()(rows, focused, ask(PAPER))
    assert.equal(row.id, 'main')
    assert.equal(discovery.root, path.join('paper', 'main.tex'))
  }
})

test('the focused worktree wins when it holds the file', async (t) => {
  const rows = await worktrees(t, { a: PAPER, b: PAPER })
  assert.equal((await createLocator()(rows, 'b', ask(PAPER))).row.id, 'b')
})

test('a file in several unfocused worktrees is not guessed', async (t) => {
  const rows = await worktrees(t, { empty: null, a: PAPER, b: PAPER })
  await assert.rejects(createLocator()(rows, 'empty', ask(PAPER)), /more than one worktree \(a, b\)/)
})

test('unknown or empty text stays in the focused worktree; remote, folder and missing ones are skipped', async (t) => {
  const rows = await worktrees(t, { empty: null, remote: PAPER, folder: PAPER })
  rows[1].hostId = 'ssh:x'
  rows[2].kind = 'folder'
  rows.push({ ...rows[0], id: 'gone', path: path.join(rows[0].path, 'gone') })
  for (const text of [PAPER, '']) {
    const { row, discovery } = await createLocator()(rows, 'empty', ask(text))
    assert.equal(row.id, 'empty')
    assert.equal(discovery.matched, false)
  }
  await assert.rejects(createLocator()(rows, 'remote', ask(PAPER)), /Open a local Git worktree/)
})

test('a search that found nothing is repeated only after a pause', async (t) => {
  const rows = await worktrees(t, { empty: null, main: null })
  const locate = createLocator({ recheckMs: 300 })
  assert.equal((await locate(rows, 'empty', ask(PAPER))).row.id, 'empty')
  await writeFile(path.join(rows[1].path, 'paper', 'main.tex'), PAPER)
  assert.equal((await locate(rows, 'empty', ask(PAPER))).row.id, 'empty')
  await new Promise((resolve) => setTimeout(resolve, 350))
  assert.equal((await locate(rows, 'empty', ask(PAPER))).row.id, 'main')
})
