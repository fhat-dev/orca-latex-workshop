import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { checkoutsOf, openInOrca } from '../worker/checkouts.mjs'
import { git } from '../worker/files.mjs'
import { fileLocation } from '../worker/format/hooks.mjs'
import { createLocator } from '../worker/locate.mjs'
import { reviewWorktrees } from '../worker/review-worktree.mjs'
import { isWorkspace, windowWorkspaces } from '../worker/windows.mjs'

const PAPER = '\\documentclass{article}\n\\begin{document}\nPaper\n\\end{document}\n'
const OTHER = PAPER.replace('Paper', 'Other')
const MAIN = path.join('paper', 'main.tex')
const ask = (prefix) => ({ prefix, complete: true, options: {} })
const find = (rows, order, text = PAPER) => createLocator()(rows, order, ask(text))

async function tempDir(t) {
  const base = await realpath(await mkdtemp(path.join(os.tmpdir(), 'lw-locate-')))
  t.after(() => rm(base, { recursive: true, force: true }))
  return base
}

async function put(file, text) {
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(file, text)
}

const rowFor = (name, dir) => ({ id: name, name, kind: 'worktree', hostId: 'local', projectId: 'p', path: dir })

async function worktrees(t, files) {
  const base = await tempDir(t)
  return Promise.all(Object.entries(files).map(async ([name, text]) => {
    const dir = path.join(base, name)
    await mkdir(dir)
    if (text) await put(path.join(dir, MAIN), text)
    return rowFor(name, dir)
  }))
}

/** A task folder as Orca makes it: `project` (the workspace) beside `paper` and `linked`. */
async function taskFolder(t, name = 'task') {
  const root = path.join(await tempDir(t), name)
  const project = path.join(root, 'project')
  await mkdir(path.join(project, 'paper'), { recursive: true })
  await put(path.join(root, 'paper', 'text', 'main.tex'), PAPER)
  const outside = await tempDir(t)
  await symlink(outside, path.join(root, 'linked'))
  const member = (folder, kind = 'git') => ({ kind, checkoutPath: path.join(root, folder) })
  await writeFile(path.join(root, '.orca-task-folder.json'), JSON.stringify({
    members: [member('project'), member('paper'), member('linked'), member('gone'), member('notes', 'folder'), { kind: 'git', checkoutPath: outside }, null]
  }))
  return { root, project, paper: path.join(root, 'paper'), row: rowFor(name, project) }
}

test('a file open in a second window is found when another workspace is focused', async (t) => {
  const rows = await worktrees(t, { empty: null, main: PAPER, other: OTHER })
  for (const order of [[['empty']], [['other']], [[undefined], [null]], []]) {
    const { row, discovery } = await find(rows, order)
    assert.equal(row.id, 'main')
    assert.equal(discovery.root, MAIN)
  }
})

test('identical copies: the focused window decides, then the other windows, and it never guesses', async (t) => {
  const rows = await worktrees(t, { empty: null, a: PAPER, b: PAPER })
  assert.equal((await find(rows, [[null], ['b'], ['a']])).row.id, 'b')
  assert.equal((await find(rows, [[null], ['empty'], ['a']])).row.id, 'a')
  assert.equal((await find(rows, [[null], [null], ['b', 'b', 'empty']])).row.id, 'b')
  await assert.rejects(find(rows, [[null], [null], ['a', 'b']]), /several places \(a, b\)/)
  await assert.rejects(find(rows, [['empty']]), /several places \(a, b\)/)
})

test('unknown or empty text stays in the focused worktree; remote, folder and missing ones are skipped', async (t) => {
  const rows = await worktrees(t, { empty: null, remote: PAPER, folder: PAPER })
  rows[1].hostId = 'ssh:x'
  rows[2].kind = 'folder'
  rows.push({ ...rows[0], id: 'gone', path: path.join(rows[0].path, 'gone') })
  for (const text of [PAPER, '']) {
    const { row, discovery } = await find(rows, [['empty']], text)
    assert.equal(row.id, 'empty')
    assert.equal(discovery.matched, false)
  }
  for (const id of ['remote', 'gone']) await assert.rejects(find(rows, [[id]]), /Open a local Git worktree/)
})

test('a search that found nothing is repeated only after a pause', async (t) => {
  const rows = await worktrees(t, { empty: null, main: null })
  const locate = createLocator({ recheckMs: 300 })
  assert.equal((await locate(rows, [['empty']], ask(PAPER))).row.id, 'empty')
  await put(path.join(rows[1].path, MAIN), PAPER)
  assert.equal((await locate(rows, [['empty']], ask(PAPER))).row.id, 'empty')
  await new Promise((resolve) => setTimeout(resolve, 350))
  assert.equal((await locate(rows, [['empty']], ask(PAPER))).row.id, 'main')
})

test('a task folder lists its Git checkouts, without links or folders outside it', async (t) => {
  const { row, project, paper } = await taskFolder(t)
  const checkouts = await checkoutsOf(row)
  assert.deepEqual(checkouts.map((item) => [item.path, item.anchor, item.checkout, item.id]),
    [[project, undefined, undefined, 'task'], [paper, project, 'paper', 'task']])
  const [plain] = await worktrees(t, { plain: PAPER })
  assert.equal((await checkoutsOf(plain)).length, 1)
  // A record that does not name this worktree says nothing about it.
  await writeFile(path.join(path.dirname(plain.path), '.orca-task-folder.json'), JSON.stringify({ members: [{ kind: 'git', checkoutPath: paper }] }))
  assert.equal((await checkoutsOf(plain)).length, 1)
})

test('a document in a companion checkout is found, saved or not', async (t) => {
  const { row, paper } = await taskFolder(t)
  for (const order of [[['task']], []]) {
    const found = await find([row], order)
    assert.equal(found.row.path, paper)
    assert.equal(found.discovery.root, path.join('text', 'main.tex'))
  }
  const unsaved = await find([row], [['task']], 'Unsaved')
  assert.equal(unsaved.row.path, paper)
  assert.deepEqual(unsaved.discovery.roots, [path.join('text', 'main.tex')])
})

test('a review draft does not hide or duplicate the document it was copied from', async (t) => {
  const { row, project, paper } = await taskFolder(t)
  const draft = path.join('proposal-document-0a1b2c3d', 'source', 'text', 'main.tex')
  await put(path.join(project, draft), PAPER)
  assert.equal((await find([row], [['task']])).row.path, paper)
  const [main] = await worktrees(t, { main: PAPER })
  assert.equal((await find([row, main], [[null], ['main']])).row.id, 'main')
  // Opened by itself, an edited draft is still a document.
  await writeFile(path.join(project, draft), OTHER)
  const edited = await find([row], [['task']], OTHER)
  assert.equal(edited.row.path, project)
  assert.equal(edited.discovery.sourceFile, draft)
})

test('files of a companion checkout open through the CLI, others through the plugin API', async (t) => {
  const { row, project, paper } = await taskFolder(t)
  const [main, companion] = await checkoutsOf(row)
  const calls = []
  const orca = { host: { call: async (...args) => { calls.push(args) } } }
  const cli = async (workspace, ...args) => { calls.push(args) }
  await openInOrca(orca, main, path.join(project, 'a', 'b.tex'), cli)
  await openInOrca(orca, companion, path.join(paper, 'text', 'main.tex'), cli)
  assert.deepEqual(calls, [
    ['editor.open', { workspaceId: 'task', path: 'a/b.tex' }],
    ['file', 'open', path.join(paper, 'text', 'main.tex'), '--worktree', 'id:task', '--focus']
  ])
})

test('a review of a companion checkout branches from the project’s own checkout', async (t) => {
  const { row, project, paper } = await taskFolder(t)
  for (const [folder, name] of [[project, 'p'], [paper, 'q']]) {
    await git(folder, 'init', '-q')
    await git(folder, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q', '--allow-empty', '-m', name)
  }
  const [, companion] = await checkoutsOf(row)
  const review = reviewWorktrees(async () => ({ worktree: { id: 'task', hostId: 'local', address: { worktree: 'a' } } }), {})
  assert.equal((await review.prepare(companion, 'review')).base, (await git(project, 'rev-parse', 'HEAD')).trim())
})

test('saving in a task folder finds the checkout from either kind of path', async (t) => {
  const { row, project, paper } = await taskFolder(t)
  const orca = { host: { call: async () => ({ workspaces: [row] }) } }
  const at = (file) => fileLocation(orca, { workspaceId: 'task', path: file })
  const inPaper = { folder: path.join(paper, 'text'), worktree: paper }
  assert.deepEqual(await at('paper/text/main.tex'), inPaper)
  assert.deepEqual(await at(path.join(paper, 'text', 'main.tex')), inPaper)
  await put(path.join(project, 'a.tex'), OTHER)
  assert.deepEqual(await at('a.tex'), { folder: project, worktree: project })
  assert.deepEqual(await at('project/a.tex'), { folder: project, worktree: project })
  // The same path under both folders could be either file.
  await put(path.join(project, 'paper', 'text', 'main.tex'), OTHER)
  assert.deepEqual(await at('paper/text/main.tex'), {})
})

test('windows name their local workspaces, and an Orca without the command is no error', async () => {
  const window = (key, more) => ({ live: true, focused: false, view: { activeWorkspace: { hostId: 'local', workspaceKey: key } }, ...more })
  const remote = { ...window('r::/x'), view: { activeWorkspace: { hostId: 'runtime:1', workspaceKey: 'r::/x' } } }
  const from = (windows) => windowWorkspaces(async () => ({ windows }))
  assert.deepEqual(await from([window('p::/a'), window('p::/b', { focused: true }), remote, window('p::/c', { live: false }), { kind: 'bot' }]),
    { focused: 'p::/b', others: ['p::/a'] })
  assert.deepEqual(await from([window('p::/a'), { ...remote, focused: true }]), { focused: null, others: ['p::/a'] })
  assert.deepEqual(await windowWorkspaces(async () => { throw new Error('Unknown command') }), { focused: null, others: [] })
  const row = { id: 'identity:k', projectId: 'p', path: '/a' }
  assert.deepEqual(['identity:k', 'p::/a', 'p::/b', null].map((key) => isWorkspace(row, key)), [true, true, false, false])
})
