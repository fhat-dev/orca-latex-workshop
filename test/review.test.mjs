import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { test } from 'node:test'
import { discoverReviewRoot } from '../worker/discover.mjs'
import { diagnoseBuild, loadDiagnosis } from '../worker/diagnose.mjs'
import { git } from '../worker/files.mjs'
import { chatTabIndex, distinctChatTitle } from '../worker/orca-agent.mjs'
import { startServer } from '../worker/server.mjs'
import { Session } from '../worker/session.mjs'
import { detectTools } from '../worker/tools.mjs'

test('editor text identifies an explicit, nearby, or ambiguous TeX root', async (t) => {
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), 'orca-latex-roots-')))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const alpha = path.join(directory, 'alpha')
  const beta = path.join(directory, 'beta')
  await Promise.all([mkdir(alpha), mkdir(beta)])
  const alphaRoot = path.join('alpha', 'main.tex')
  const betaRoot = path.join('beta', 'main.tex')
  const mainA = '\\documentclass{article}\nFirst document.\n'
  const mainB = '\\documentclass{article}\nSecond document.\n'
  const explicit = '% !TEX root = ../beta/main.tex\nA chapter with an explicit root.\n'
  await Promise.all([
    writeFile(path.join(directory, alphaRoot), mainA),
    writeFile(path.join(directory, betaRoot), mainB),
    writeFile(path.join(alpha, 'chapter.tex'), explicit),
    writeFile(path.join(alpha, 'nearby.tex'), 'A unique chapter.\r\n'),
    writeFile(path.join(alpha, 'shared.tex'), 'Identical chapter.\n'),
    writeFile(path.join(beta, 'shared.tex'), 'Identical chapter.\n')
  ])
  assert.equal((await discoverReviewRoot(directory, mainA, true)).root, alphaRoot)
  assert.equal((await discoverReviewRoot(directory, explicit, true)).root, betaRoot)
  assert.equal((await discoverReviewRoot(directory, explicit, true)).sourceFile, path.join('alpha', 'chapter.tex'))
  assert.equal((await discoverReviewRoot(directory, 'A unique chapter.\n', true)).root, alphaRoot)
  assert.deepEqual(await discoverReviewRoot(directory, 'Identical chapter.\n', true),
    { root: null, roots: [alphaRoot, betaRoot], sourceFile: null })
  assert.deepEqual(await discoverReviewRoot(directory, 'Unsaved text', true),
    { root: null, roots: [alphaRoot, betaRoot], sourceFile: null })
  await writeFile(path.join(alpha, 'scratch.tex'), ' \n\t')
  assert.deepEqual(await discoverReviewRoot(directory, ' \n\t', true),
    { root: null, roots: [alphaRoot, betaRoot], sourceFile: null })
  await rm(path.join(directory, alphaRoot))
  await writeFile(path.join(directory, 'scratch.tex'), '')
  assert.deepEqual(await discoverReviewRoot(directory, '', true), { root: null, roots: [betaRoot], sourceFile: null })
  assert.deepEqual(await discoverReviewRoot(directory, 'Unsaved text', true), { root: null, roots: [betaRoot], sourceFile: null })
  await writeFile(path.join(directory, 'scratch.tex'), mainA)
  assert.equal((await discoverReviewRoot(directory, mainA, true)).root, 'scratch.tex')
})

test('diagnosis names a selected agent tab, reuses it, and keeps context outside the project', async (t) => {
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), 'orca-latex-diagnosis-')))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const writer = path.join(directory, 'writer')
  const cache = path.join(directory, 'review')
  await mkdir(writer)
  await writeFile(path.join(writer, 'main.tex'), 'New author edits.\n')
  const session = new Session({
    workspace: { id: 'writer', projectId: 'fixture', path: writer },
    root: 'main.tex', directory: cache
  })
  Object.assign(session, {
    status: 'ready', completedStatus: 'ready', buildNumber: 1, logTail: 'TeX reference warning'
  })
  const starts = []
  const followups = []
  const reveals = []
  let status = null
  const tab = { kind: 'chat', id: 'chat-fixture', named: true }
  const agents = {
    async list() { return [{ id: 'codex', name: 'Codex' }, { id: 'claude', name: 'Claude' }] },
    async find() { return status },
    async open(workspace, previous) {
      reveals.push({ workspace, previous })
      return { focused: true }
    },
    async start(workspace, agent, title, prompt) {
      starts.push({ workspace, agent, title, prompt })
      return tab
    },
    async send(workspace, previous, prompt) {
      followups.push({ workspace, previous, prompt })
    }
  }
  const start = { buildNumber: 1, agent: 'claude' }
  await assert.rejects(diagnoseBuild(session, start, agents), /no build errors or warnings/)
  assert.equal(starts.length, 0)
  session.issues = [{ severity: 'warning', file: 'main.tex', line: 5, message: 'Missing reference' }]
  assert.equal((await diagnoseBuild(session, { buildNumber: 1 }, agents)).outcome, 'pick')
  await assert.rejects(diagnoseBuild(session, { ...start, agent: 'unknown' }, agents), /configured in Orca/)
  const { diagnosis: record, outcome } = await diagnoseBuild(session, start, agents)
  assert.equal(outcome, 'started')
  status = { state: 'done' }
  assert.equal((await diagnoseBuild(session, { buildNumber: 1 }, agents)).outcome, 'opened')
  assert.equal(starts.length, 1)
  assert.equal(starts[0].workspace.path, writer)
  assert.equal(starts[0].agent, 'claude')
  assert.equal(starts[0].title, 'LaTeX diagnosis · main.tex')
  assert.deepEqual(await loadDiagnosis(session), record)
  const [input] = await readdir(path.join(cache, 'diagnoses'))
  assert.ok(starts[0].prompt.includes(input))
  const evidence = JSON.parse(await readFile(path.join(cache, 'diagnoses', input), 'utf8'))
  assert.equal(evidence.diagnostics[0].message, 'Missing reference')
  assert.equal(evidence.logTail, 'TeX reference warning')
  session.buildNumber = 2
  const followup = { buildNumber: 2 }
  status = { state: 'working' }
  assert.equal((await diagnoseBuild(session, followup, agents)).outcome, 'busy')
  status = { state: 'done' }
  const attempts = await Promise.all([diagnoseBuild(session, followup, agents), diagnoseBuild(session, followup, agents)])
  assert.deepEqual(attempts.map(({ outcome }) => outcome), ['sent', 'opened'])
  assert.ok(attempts.every(({ focused }) => focused))
  assert.deepEqual(reveals.at(-1), { workspace: session.workspace, previous: tab })
  assert.equal(followups.length, 1)
  assert.deepEqual(followups[0].previous, tab)
  assert.match(followups[0].prompt, /Keep project files unchanged/)
  status = null
  const replacement = await diagnoseBuild(session, followup, agents)
  assert.equal(replacement.outcome, 'pick')
  assert.equal(replacement.preferred, 'claude')
  assert.deepEqual(await readdir(writer), ['main.tex'])
  assert.equal(await readFile(path.join(writer, 'main.tex'), 'utf8'), 'New author edits.\n')
})

test('diagnosis only clicks a uniquely matched Orca chat tab', () => {
  const title = 'LaTeX diagnosis · chapter.tex'
  const matches = [
    `4 button Open ${title}`,
    `7 sortable Working ${title} Close tab ${title}`,
    `8 sortable ${title} backup Close tab ${title} backup`,
    `9 button Close tab ${title}`
  ].join('\n')
  assert.equal(chatTabIndex(matches, title), '7')
  assert.equal(chatTabIndex(matches + `\n10 sortable ${title} Close tab ${title}`, title), null)
  assert.equal(chatTabIndex(matches, 'other.tex'), null)
})

test('diagnosis disambiguates identical chat titles across worktrees', () => {
  const name = 'LaTeX diagnosis · main.tex'
  const workspaceName = 'paper-review'
  const id = '8c10bf11-1234'
  const scoped = name + ' · ' + workspaceName
  assert.equal(distinctChatTitle(name, workspaceName, id, new Set([name])), scoped)
  assert.equal(distinctChatTitle(name, workspaceName, id, new Set([name, scoped])), scoped + ' · 8c10bf11')
})

test('saved preview, failed rebuild and isolated proposal acceptance', { timeout: 40_000 }, async (t) => {
  const { tools } = await detectTools()
  if (!tools.pdflatex) return t.skip('pdfLaTeX is required for the PDF integration test')
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), 'orca-latex-test-')))
  const writer = path.join(directory, 'writer')
  const agent = path.join(directory, 'agent')
  await Promise.all([mkdir(writer), mkdir(agent)])
  const workspace = { id: 'writer', projectId: 'fixture', path: writer, name: 'Writer' }
  const relativeRoot = path.join('paper', 'main.tex')
  const relativeChapter = path.join('paper', 'chapter.tex')
  const session = new Session({ workspace, root: relativeRoot, directory: path.join(directory, 'review') })
  const calls = []
  const server = await startServer({
    async call(method, params) {
      calls.push({ method, params })
      if (method === 'workspace.create') return { workspaceId: 'agent' }
      if (method === 'workspace.list') return { workspaces: [{ id: 'agent', kind: 'worktree', hostId: 'local', path: agent }] }
      if (method === 'agent.launch') return { terminalId: 'test-terminal' }
      throw new Error('Unexpected Orca host call: ' + method)
    }
  }, {
    async openSource(workspace, source) {
      calls.push({ method: 'openSource', workspace, source })
      return { opened: true }
    }
  })
  t.after(async () => {
    session.close()
    server.close()
    await rm(directory, { recursive: true, force: true })
  })
  const url = server.register(session)
  const origin = new URL(url).origin
  const get = (route) => fetch(url + route)
  const post = (route, input, from = origin) => fetch(url + route, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: from }, body: JSON.stringify(input)
  })
  const state = async () => (await get('state')).json()
  async function waitFor(predicate) {
    let last
    for (let attempt = 0; attempt < 100; attempt += 1) {
      last = await state()
      if (predicate(last)) return last
      await delay(100)
    }
    assert.fail('Timed out waiting for review state: ' + JSON.stringify(last))
  }

  const chapter = path.join(writer, relativeChapter)
  await git(writer, 'init', '-q')
  await mkdir(path.join(writer, 'paper'))
  await writeFile(path.join(writer, relativeRoot), '\\documentclass{article}\n\\begin{document}\n\\input{chapter}\n\\end{document}\n')
  await git(writer, 'add', relativeRoot)
  await git(writer, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid',
    '-c', 'commit.gpgsign=false', 'commit', '-qm', 'Fixture')
  await writeFile(chapter, 'Original draft.\n')
  await session.open({ build: false })
  assert.equal((await state()).status, 'idle')
  await writeFile(chapter, 'Updated before opening review.\n')
  await delay(350)
  assert.equal((await state()).status, 'idle')
  assert.match(await (await get('')).text(), /LaTeX Review/)
  const initial = await waitFor((value) => value.status === 'ready')
  assert.equal(initial.buildNumber, 1)
  assert.ok(initial.durationMs >= 0)
  assert.match(initial.logTail, /Output written/)
  assert.equal((await fetch(origin + '/wrong-key/state')).status, 404)
  assert.equal((await post('rebuild', {}, 'https://example.invalid')).status, 403)
  assert.equal((await get('pdf/' + initial.latest)).headers.get('content-type'), 'application/pdf')

  session.updateSettings({ autoCompile: false })
  await writeFile(chapter, 'Manual draft.\n')
  await delay(350)
  assert.equal((await state()).buildNumber, initial.buildNumber)
  assert.equal((await state()).autoCompile, false)
  assert.equal((await post('rebuild', {})).status, 200)
  const manual = await waitFor((value) => value.status === 'ready' && value.buildNumber > initial.buildNumber)

  session.updateSettings({ autoCompile: true, debounceMs: 500 })
  await writeFile(chapter, 'Saved draft.\n')
  await delay(200)
  assert.equal((await state()).buildNumber, manual.buildNumber)
  const saved = await waitFor((value) => value.status === 'ready' && value.latest !== manual.latest)
  session.updateSettings({})
  await writeFile(chapter, '\\UndefinedReviewIntegrationTest\n')
  const failure = await waitFor((value) => value.status === 'failed')
  assert.equal(failure.latest, saved.latest)
  assert.match(failure.error, /Undefined control sequence/)
  assert.ok(failure.durationMs >= 0)
  assert.match(failure.logTail, /Undefined control sequence/)
  assert.ok(failure.issues.some(({ file, line }) => file === relativeChapter && line === 1))
  assert.ok(failure.logTail.length <= 12 * 1024)
  assert.equal(failure.completedStatus, 'failed')
  await writeFile(chapter, 'Saved draft.\n')
  const recovered = await waitFor((value) => value.status === 'ready' && value.latest !== saved.latest)

  assert.equal((await post('comment', {
    revision: recovered.latest, page: 1, rect: { x: 145, y: 132, w: 32, h: 10 },
    text: 'Saved draft.', body: 'Replace this sentence.'
  })).status, 200)
  const comment = (await state()).comments[0]
  assert.deepEqual(comment.source, { file: relativeChapter, line: 1 })
  assert.equal((await post('send', { ids: [comment.id], agent: 'codex' })).status, 200)
  const [proposal] = (await state()).proposals
  assert.equal(proposal.status, 'waiting')
  const launch = calls.find(({ method }) => method === 'agent.launch').params
  assert.equal(launch.workspaceId, 'agent')
  assert.match(launch.prompt, /Replace this sentence/)
  const proposedDirectory = path.join(agent, 'proposal-document-' + proposal.id.slice(0, 8))
  const proposedChapter = path.join(proposedDirectory, relativeChapter)
  assert.equal(await readFile(proposedChapter, 'utf8'), 'Saved draft.\n')
  await writeFile(proposedChapter, 'Proposed draft.\n')
  const legacyBytes = Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a])
  await writeFile(path.join(proposedDirectory, 'legacy.txt'), legacyBytes)
  const collection = await post('collect', { id: proposal.id })
  assert.equal(collection.status, 200, await collection.text())
  const [ready] = (await state()).proposals
  assert.equal(ready.status, 'ready')
  assert.match(ready.diff, /\+Proposed draft\./)
  assert.equal((await get(`proposal-pdf/${ready.id}/${ready.capture}`)).status, 200)
  const patch = Buffer.from(await (await get(`proposal-patch/${ready.id}/${ready.capture}`)).arrayBuffer())
  assert.ok(patch.includes(legacyBytes))
  assert.equal(await readFile(chapter, 'utf8'), 'Saved draft.\n')

  const accept = () => post('accept', { id: ready.id, capture: ready.capture })
  await writeFile(chapter, 'Conflicting saved edit.\n')
  assert.equal((await accept()).status, 409)
  assert.equal(await readFile(chapter, 'utf8'), 'Conflicting saved edit.\n')
  assert.equal((await state()).proposals[0].status, 'ready')
  await writeFile(chapter, 'Saved draft.\n')
  const unrelated = path.join(writer, 'notes.txt')
  await writeFile(unrelated, 'Independent writer edit.\n')
  const acceptance = await accept()
  assert.equal(acceptance.status, 200, await acceptance.text())
  assert.equal(await readFile(chapter, 'utf8'), 'Proposed draft.\n')
  assert.deepEqual(await readFile(path.join(writer, 'legacy.txt')), legacyBytes)
  assert.equal(await readFile(unrelated, 'utf8'), 'Independent writer edit.\n')
  assert.equal((await accept()).status, 409)

  const oldRoot = await readFile(path.join(writer, relativeRoot), 'utf8')
  await writeFile(path.join(writer, relativeRoot), oldRoot.replace('\\input{chapter}', '\\null\\newpage\n\\input{chapter}'))
  await writeFile(chapter, '% Line inserted after commenting.\nSaved draft.\n')
  const current = await waitFor((value) => value.status === 'ready' && value.latest !== recovered.latest)
  const located = await post('comment-location', { id: comment.id })
  assert.equal(located.status, 200)
  const destination = await located.json()
  assert.equal(destination.revision, current.latest)
  assert.equal(destination.page, 2)
  assert.deepEqual(destination.source, { file: relativeChapter, line: 2 })
  const opened = await post('comment-source', { id: comment.id })
  assert.deepEqual(await opened.json(), { opened: true, source: destination.source })
  assert.deepEqual(calls.at(-1), { method: 'openSource', workspace, source: destination.source })
  assert.equal((await state()).comments[0].revision, recovered.latest)
  await writeFile(chapter, 'Saved draft.\nSaved draft.\n')
  const ambiguous = await post('comment-source', { id: comment.id })
  assert.equal(ambiguous.status, 400)
  assert.match((await ambiguous.json()).error, /could not be uniquely matched/)
})
