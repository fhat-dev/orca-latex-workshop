import assert from 'node:assert/strict'
import { chmod, mkdtemp, mkdir, readdir, readFile, realpath, rename, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { test } from 'node:test'
import { discoverReviewRoot } from '../worker/discover.mjs'
import { diagnoseBuild, loadDiagnosis } from '../worker/diagnose.mjs'
import { copySources, git } from '../worker/files.mjs'
import { chatTabIndex, distinctChatTitle } from '../worker/orca-agent.mjs'
import { acceptProposal, activeProposal, advanceReview, collectProposal, newCommentIds, cleanupProposal, discardProposal, reconcileAcceptance, startProposal } from '../worker/proposals.mjs'
import { proposalComparison, threadEdits } from '../worker/proposal-comparison.mjs'
import { startServer } from '../worker/server.mjs'
import { Session } from '../worker/session.mjs'
import { buildSnapshot, inlinePreview } from '../worker/build.mjs'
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
    { matched: true, root: null, roots: [alphaRoot, betaRoot], sourceFile: null })
  assert.deepEqual(await discoverReviewRoot(directory, 'Unsaved text', true),
    { matched: false, root: null, roots: [alphaRoot, betaRoot], sourceFile: null })
  await writeFile(path.join(alpha, 'scratch.tex'), ' \n\t')
  assert.deepEqual(await discoverReviewRoot(directory, ' \n\t', true),
    { matched: false, root: null, roots: [alphaRoot, betaRoot], sourceFile: null })
  await rm(path.join(directory, alphaRoot))
  await writeFile(path.join(directory, 'scratch.tex'), '')
  assert.deepEqual(await discoverReviewRoot(directory, '', true), { matched: false, root: null, roots: [betaRoot], sourceFile: null })
  assert.deepEqual(await discoverReviewRoot(directory, 'Unsaved text', true), { matched: false, root: null, roots: [betaRoot], sourceFile: null })
  await writeFile(path.join(directory, 'scratch.tex'), mainA)
  assert.equal((await discoverReviewRoot(directory, mainA, true)).root, 'scratch.tex')
})

test('proposal recovery distinguishes untouched, applied, and ambiguous writer files', async (t) => {
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), 'orca-latex-accept-')))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const [writer, baseline, capture] = await Promise.all(['writer', 'baseline', 'capture'].map(async (name) => {
    const folder = path.join(directory, name)
    await mkdir(folder)
    return folder
  }))
  const session = { workspace: { path: writer }, revision: async () => ({ snapshot: baseline }) }
  const proposal = { directory, revision: 'original', capture: { snapshot: capture }, files: ['main.tex'] }
  await writeFile(path.join(baseline, 'main.tex'), 'baseline')
  await writeFile(path.join(capture, 'main.tex'), 'proposal')
  for (const [text, status] of [['baseline', 'ready'], ['proposal', 'accepted'], ['newer writer edit', 'error']]) {
    await writeFile(path.join(writer, 'main.tex'), text)
    proposal.status = 'applying'
    await reconcileAcceptance(session, proposal)
    assert.equal(proposal.status, status)
  }
  assert.equal(proposal.acceptanceUncertain, true)
  await writeFile(path.join(writer, 'main.tex'), 'baseline')
  await reconcileAcceptance(session, proposal)
  assert.equal(proposal.acceptanceUncertain, false)
  assert.equal(proposal.status, 'ready')
})

test('only open, unsent comments are new across review boundaries', () => {
  const comments = ['open', 'resolved', 'sent', 'pending', 'queued', 'failed'].map((id) => ({ id, resolved: id === 'resolved' }))
  const prior = { status: 'discarded', comments: ['sent'], tab: {}, child: {}, cleanup: { state: 'retained' } }
  const current = { status: 'waiting', comments: [], queued: ['queued'], delivery: { ids: ['pending'] } }
  const failed = { status: 'discarded', comments: ['failed'] }
  const session = { comments, proposals: new Map([[1, prior], [2, current], [3, failed]]) }
  assert.equal(activeProposal(session), current)
  assert.deepEqual(newCommentIds(session), ['open', 'failed'])
  current.status = 'discarded'
  assert.equal(activeProposal(session), undefined)
  assert.deepEqual(newCommentIds(session), ['open', 'queued', 'failed'])
})

test('an uncertain child creation does not block a fresh review', async (t) => {
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), 'orca-latex-create-')))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const session = { directory, workspace: {}, proposals: new Map(), revision: async () => ({ id: 'original' }) }
  const comment = { revision: 'original', id: 'comment' }
  let definite = true
  const review = {
    async prepare(source, name) { return { name } },
    async create() { throw Object.assign(new Error('Fixture launch error'), { definiteRefusal: definite }) },
    async recover() { return null }
  }
  const refused = await startProposal(session, [comment], 'codex', review)
  await discardProposal(session, refused, review)
  assert.equal(refused.creationPending, false)
  definite = false
  const uncertain = await startProposal(session, [comment], 'codex', review)
  assert.notEqual(uncertain.id, refused.id)
  await discardProposal(session, uncertain, review)
  await cleanupProposal(session, uncertain, review)
  assert.equal(uncertain.cleanup.confirmAbsent, true)
  const fresh = await startProposal(session, [comment], 'codex', review)
  assert.notEqual(fresh.id, uncertain.id)
  assert.equal(activeProposal(session), fresh)
  await cleanupProposal(session, uncertain, review, { confirmAbsent: true })
  assert.equal(uncertain.cleanup.state, 'removed')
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

test('only repeated links within the same thread and change collapse', () => {
  const original = { id: 'first', file: 0, hunk: 0 }
  const other = { ...original, id: 'other' }
  const revision = { ...original, id: 'revision' }
  const separate = { ...original, id: 'next', hunk: 1 }
  const turns = ['revision', 'next'].map((id) => ({ id, parent: 'first' }))
  assert.deepEqual(threadEdits({ edits: [original, other, revision, separate], turns }), [revision, other, separate])
})

test('saved preview, failed rebuild and isolated proposal acceptance', { timeout: 40_000 }, async (t) => {
  const { tools } = await detectTools()
  if (!tools.pdflatex) return t.skip('pdfLaTeX is required for the PDF integration test')
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), 'orca-latex-test-')))
  const config = path.join(directory, 'gitconfig')
  await writeFile(config, '[diff]\n  noprefix = true\n  context = 0\n[apply]\n  ignoreWhitespace = change\n[core]\n  autocrlf = true\n')
  const originalConfig = process.env.GIT_CONFIG_GLOBAL
  process.env.GIT_CONFIG_GLOBAL = config
  t.after(() => {
    if (originalConfig === undefined) delete process.env.GIT_CONFIG_GLOBAL
    else process.env.GIT_CONFIG_GLOBAL = originalConfig
  })
  const writer = path.join(directory, 'writer')
  const agent = path.join(directory, 'agent')
  await Promise.all([mkdir(writer), mkdir(agent)])
  const workspace = { id: 'writer', projectId: 'fixture', path: writer, name: 'Writer' }
  const relativeRoot = path.join('paper', 'main.tex')
  const relativeChapter = path.join('paper', 'chapter.tex')
  const alias = path.join(directory, 'alias')
  const storage = path.join(directory, 'storage')
  await mkdir(storage)
  await symlink(storage, alias, 'junction')
  const session = new Session({ workspace, root: relativeRoot, directory: path.join(alias, 'review') })
  const calls = []
  let removed = false
  let agentState = 'done'
  const server = await startServer({
    async call(method, params) {
      calls.push({ method, params })
      if (method === 'workspace.open') return { opened: true }
      throw new Error('Unexpected Orca host call: ' + method)
    }
  }, {
    review: {
      async prepare(source, name) { return { name } },
      async create(source, creation) {
        calls.push({ method: 'create', source, creation })
        await git(agent, 'clone', '--quiet', source.path, '.')
        return { id: 'agent', path: agent, head: (await git(agent, 'rev-parse', 'HEAD')).trim() }
      },
      async start(child, agent, title, prompt, options) {
        calls.push({ method: 'start', child, agent, title, prompt, options })
        return { kind: 'chat', id: 'review-chat', delivery: 'journaled' }
      },
      async verify() {},
      async absent() { return removed },
      async find() { return { state: agentState, lastAssistantMessage: 'Ready', updatedAt: 32 } },
      async inWorktree() { return [{ state: 'done' }] },
      async send(child, tab, prompt, subject, retryRequest) {
        calls.push({ method: 'followup', child, tab, prompt, subject, retryRequest })
        if (!retryRequest && !prompt.includes('inReplyTo')) throw Object.assign(new Error('Reply lost'), { data: { requestId: 'original-request' } })
        return { requestId: 'followup-receipt' }
      },
      async wait() { return { status: 'done', outcome: 'success' } },
      async open(child, tab) {
        calls.push({ method: 'discuss', child, tab })
        return { focused: true }
      },
      async remove(source, child) {
        assert.equal(await git(child.path, 'status', '--short', '--ignored'), '')
        calls.push({ method: 'remove', child })
        await rm(child.path, { recursive: true })
        removed = true
        throw new Error('Cleanup reply lost')
      }
    },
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
  await writeFile(path.join(writer, 'paper', '.gitattributes'), '*.tex text eol=crlf\n')
  await writeFile(path.join(writer, 'eol.txt'), 'unchanged wording\r\n')
  const macros = path.join(writer, 'paper', 'macros.tex')
  const definitions = '\\newcommand{\\proposalOnly}{}\n'
  await writeFile(macros, definitions)
  await writeFile(path.join(writer, relativeRoot), '\\documentclass{article}\n\\input{macros}\n\\begin{document}\n\\input{chapter}\n\\end{document}\n')
  await writeFile(path.join(writer, '.gitignore'), '*.ignored\n')
  await writeFile(path.join(writer, 'nested.ignored'), 'part of the snapshot')
  await git(writer, 'add', relativeRoot, '.gitignore')
  await git(writer, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid',
    '-c', 'commit.gpgsign=false', 'commit', '-qm', 'Fixture')
  await writeFile(chapter, 'Original draft.\n')
  await session.open({ build: false })
  assert.equal((await state()).status, 'idle')
  await writeFile(chapter, 'Updated before opening review.\n')
  await delay(350)
  assert.equal((await state()).status, 'idle')
  const home = await get('')
  assert.match(home.headers.get('content-security-policy'), /wasm-unsafe-eval/)
  const html = await home.text()
  assert.match(html, /src="\.\/embedpdf-review\.js"/)
  assert.equal(await (await get('embedpdf-review')).text(), html)
  assert.match(await (await get('compare-pdfs')).text(), /href="\.\/" aria-label="Back to PDF Review"/)
  for (const route of ['review.js', 'viewer.js', 'style.css', 'vendor/pdfjs/pdf.min.mjs', 'vendor/pdfjs/pdf.worker.min.mjs']) {
    assert.equal((await get(route)).status, 404)
  }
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
  assert.equal((await post('send', { ids: [comment.id], newOnly: true })).status, 409)
  assert.equal((await post('send', { ids: [comment.id], proposal: null })).status, 409)
  assert.equal((await post('delete-comment', { id: comment.id })).status, 409)
  const launch = calls.find(({ method }) => method === 'start')
  assert.equal(launch.child.id, 'agent')
  assert.deepEqual(launch.options, { focus: false })
  assert.match(launch.prompt, /Replace this sentence/)
  assert.equal(calls.some(({ method }) => method === 'workspace.open'), false)
  assert.equal((await post('discuss', { id: proposal.id })).status, 200)
  assert.equal(calls.find(({ method }) => method === 'discuss').tab.id, 'review-chat')
  session.proposals.clear()
  await session.open({ build: false })
  assert.equal((await post('send', { ids: [comment.id] })).status, 200)
  assert.equal(calls.filter(({ method }) => method === 'create').length, 1)
  const second = await (await post('comment', {
    revision: recovered.latest, page: 1, rect: comment.rect, body: 'Explain the edit.'
  })).json()
  const queued = await post('send', { proposal: proposal.id, ids: [second.comment.id], queue: true, newOnly: true })
  assert.equal((await queued.json()).status, 'queued')
  assert.deepEqual((await state()).newCommentIds, [])
  assert.equal((await post('delete-comment', { id: second.comment.id })).status, 409)
  session.proposals.clear()
  await session.open({ build: false })
  assert.deepEqual((await state()).proposals[0].queued, [second.comment.id])
  assert.equal((await post('collect', { id: proposal.id })).status, 400)
  assert.equal((await post('delete-comment', { id: second.comment.id })).status, 409)
  { const r = await post('send', { ids: [second.comment.id] }); assert.equal(r.status, 200, await r.text()) }
  const followup = calls.find(({ method }) => method === 'followup')
  assert.equal(followup.tab.id, 'review-chat')
  assert.match(followup.prompt, /Explain the edit/)
  const replay = calls.filter(({ method }) => method === 'followup')[1]
  assert.equal(replay.prompt, followup.prompt)
  assert.equal(replay.retryRequest, 'original-request')
  assert.equal(calls.filter(({ method }) => method === 'start').length, 1)
  const draft = path.join(agent, 'proposal-document-' + proposal.id.slice(0, 8))
  const proposedDirectory = path.join(draft, 'source')
  const proposedChapter = path.join(proposedDirectory, relativeChapter)
  assert.equal(await readFile(proposedChapter, 'utf8'), 'Saved draft.\n')
  const moved = path.join(draft, 'moved-source')
  await rename(proposedDirectory, moved)
  await symlink(writer, proposedDirectory, 'dir')
  assert.equal((await post('collect', { id: proposal.id })).status, 409)
  await rm(proposedDirectory)
  await rename(moved, proposedDirectory)
  const originalRootText = await readFile(path.join(writer, relativeRoot), 'utf8')
  const proposedText = 'Proposed draft.\n'
  await writeFile(path.join(proposedDirectory, 'eol.txt'), 'unchanged wording\n')
  await writeFile(proposedChapter, proposedText)
  await writeFile(path.join(proposedDirectory, relativeRoot),
    originalRootText.replace('\\input{chapter}', '\\proposalOnly{}\\null\\newpage\n\\input{chapter}'))
  const legacyBytes = Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a])
  await writeFile(path.join(proposedDirectory, 'legacy.txt'), legacyBytes)
  const binaryName = 'figure data.bin'
  await writeFile(path.join(proposedDirectory, binaryName), Buffer.from([0, 1, 2]))
  await writeFile(path.join(draft, 'agent-replies.json'), JSON.stringify({
    [comment.id]: { reply: 'I changed the draft.', edit: { file: relativeChapter, line: 1 } },
    [second.comment.id]: 'I corrected the wording.'
  }))
  agentState = 'working'
  assert.equal((await post('review-progress', {})).status, 202)
  await session.serialize(async () => {})
  assert.equal((await state()).proposals[0].status, 'waiting')
  agentState = 'done'
  assert.equal((await post('review-progress', {})).status, 202)
  const { proposals: [ready] } = await waitFor(({ proposals }) => proposals[0].status === 'ready' || proposals[0].error)
  assert.equal(ready.status, 'ready')
  assert.deepEqual(ready.replies, [
    { id: comment.id, text: 'I changed the draft.' },
    { id: second.comment.id, text: 'I corrected the wording.' }
  ])
  assert.equal('diff' in ready, false)
  assert.equal((await get(`proposal-pdf/${ready.id}/${ready.capture}`)).status, 200)
  if (tools.latexdiff) {
    const route = `proposal-inline/${ready.id}/${ready.capture}`
    const response = await get(route)
    if (!response.ok) assert.fail(await response.text())
    const preview = Buffer.from(await response.arrayBuffer())
    assert.equal(preview.subarray(0, 5).toString(), '%PDF-')
    assert.deepEqual(Buffer.from(await (await get(route)).arrayBuffer()), preview)
  }
  const patch = Buffer.from(await (await get(`proposal-patch/${ready.id}/${ready.capture}`)).arrayBuffer())
  assert.ok(patch.includes(legacyBytes))
  assert.ok(patch.includes('diff --git a/eol.txt b/eol.txt'))
  assert.ok(patch.includes('-unchanged wording\r\n+unchanged wording\n'))
  assert.equal(await readFile(chapter, 'utf8'), 'Saved draft.\n')
  const compareRoute = `proposal-comparison/${ready.id}/${ready.capture}`
  const comparison = await (await get(compareRoute)).json()
  assert.equal(comparison.baseline, recovered.latest)
  assert.equal(comparison.canAccept, true)
  const fileIndex = comparison.files.findIndex(({ file }) => file === relativeChapter)
  assert.ok(fileIndex >= 0)
  assert.deepEqual(comparison.threads, [
    { file: fileIndex, hunk: 0, page: comment.page, body: comment.body, reply: 'I changed the draft.' }
  ])
  assert.deepEqual(ready.edits, [{ id: comment.id, file: fileIndex, hunk: 0 }])
  const change = await (await get(`${compareRoute}/${fileIndex}/0`)).json()
  assert.equal(change.original.page, 1)
  const frozen = session.proposals.get(ready.id).captures.at(-1)
  const missing = {
    workspace, comments: session.comments, revision: (id) => session.revision(id),
    syncFor: () => ({ forwardChanged: () => null })
  }
  const fallback = await proposalComparison(missing, ready, frozen, { file: fileIndex, hunk: 0 })
  assert.deepEqual(fallback.original, { page: comment.page, boxes: [comment.rect], anchor: 'comment' })
  assert.equal(fallback.proposed, null)
  const near = []
  const unmatched = {
    ...missing,
    syncFor: () => ({
      forwardChanged: () => null,
      forward: (file, line) => (near.push([path.basename(file), line]), { page: 3, line: line + 1, boxes: [] })
    })
  }
  const approximate = await proposalComparison(unmatched, ready, frozen, { file: fileIndex, hunk: 0 })
  assert.deepEqual(approximate.original, fallback.original)
  assert.deepEqual(approximate.proposed, { page: 3, line: 2, boxes: [], approximate: true })
  assert.deepEqual(near, [[path.basename(relativeChapter), 1]])
  assert.equal(change.proposed.page, 2)
  assert.match(change.diff, /-Saved draft\./)
  assert.match(change.diff, /\+Proposed draft\./)
  assert.deepEqual(comparison.files.find(({ file }) => file === binaryName),
    { file: binaryName, added: null, removed: null, hunks: [] })
  const addedIndex = comparison.files.findIndex(({ file }) => file === 'legacy.txt')
  const added = await (await get(`${compareRoute}/${addedIndex}/0`)).json()
  assert.equal(added.original, null)
  assert.equal(added.proposed, null)
  assert.equal((await get(`${compareRoute}/${fileIndex}/99`)).status, 404)

  const extra = await (await post('comment', {
    revision: recovered.latest, page: 1, rect: comment.rect, body: 'Please double-check this change.'
  })).json()
  const lost = await post('send', { ids: [extra.comment.id], proposal: ready.id, newOnly: true })
  assert.equal(lost.status, 400)
  assert.equal((await state()).proposals[0].status, 'waiting')
  session.proposals.clear()
  await session.open({ build: false })
  assert.equal((await (await get(compareRoute)).json()).canAccept, false)
  assert.equal((await post('accept', { id: ready.id, capture: ready.capture })).status, 409)
  assert.equal(await readFile(chapter, 'utf8'), 'Saved draft.\n')
  assert.equal((await post('collect', { id: ready.id })).status, 200)
  const retry = (await state()).proposals[0]
  assert.equal(retry.status, 'ready')
  assert.notEqual(retry.capture, ready.capture)
  assert.equal((await post('accept', { id: ready.id, capture: ready.capture })).status, 409)
  const reply = { proposal: ready.id, capture: retry.capture, comment: comment.id, body: 'Please make it shorter.' }
  assert.equal((await post('resolve-comment', { id: comment.id, resolved: true })).status, 200)
  session.proposals.clear()
  await session.open({ build: false })
  assert.equal((await state()).comments[0].resolved, true)
  assert.equal((await post('thread-reply', reply)).status, 409)
  assert.equal((await post('resolve-comment', { id: comment.id, resolved: false })).status, 200)
  assert.equal((await post('thread-reply', { ...reply, body: ' ' })).status, 400)
  assert.equal((await post('thread-reply', reply)).status, 200)
  assert.equal((await post('thread-reply', reply)).status, 409)
  assert.equal((await post('accept', { id: ready.id, capture: ready.capture })).status, 409)
  const [turn] = (await state()).proposals[0].turns
  assert.equal(turn.parent, comment.id)
  assert.equal(turn.body, reply.body)
  assert.match(calls.at(-1).prompt, /Replace this sentence/)
  assert.match(calls.at(-1).prompt, /Please make it shorter/)
  assert.equal(calls.at(-1).tab.id, 'review-chat')
  await writeFile(path.join(draft, 'agent-replies.json'), JSON.stringify({
    [comment.id]: { reply: 'I changed the draft.', edit: { file: relativeChapter, line: 1 } },
    [second.comment.id]: 'I corrected the wording.',
    [turn.id]: { reply: 'Here is a shorter version.', edit: { file: relativeChapter, line: 1 } }
  }))
  assert.equal((await post('collect', { id: ready.id })).status, 200)
  const [updated] = (await state()).proposals
  assert.equal(updated.status, 'ready')
  assert.notEqual(updated.capture, ready.capture)
  assert.deepEqual(updated.replies, [...ready.replies, { id: turn.id, text: 'Here is a shorter version.' }])
  assert.equal((await post('thread-reply', reply)).status, 409)
  const updatedRoute = `proposal-comparison/${updated.id}/${updated.capture}`
  assert.deepEqual(updated.edits, [{ id: turn.id, file: fileIndex, hunk: 0 }])
  assert.deepEqual((await (await get(updatedRoute)).json()).threads.map(({ body }) => body), [reply.body])
  assert.deepEqual((await (await get(compareRoute)).json()).threads, comparison.threads)
  session.updateSettings({ autoCompile: false })
  const accept = () => post('accept', { id: updated.id, capture: updated.capture })
  await writeFile(macros, '% Removed a previously unused command.\n')
  const incompatible = await accept()
  assert.equal(incompatible.status, 409)
  assert.match((await incompatible.json()).error, /does not compile.*Undefined control sequence/)
  assert.equal(await readFile(chapter, 'utf8'), 'Saved draft.\n')
  assert.equal(await readFile(path.join(writer, relativeRoot), 'utf8'), originalRootText)
  assert.equal((await state()).proposals[0].status, 'ready')
  await writeFile(macros, definitions)
  await writeFile(chapter, 'Conflicting saved edit.\n')
  assert.equal((await accept()).status, 409)
  assert.equal(await readFile(chapter, 'utf8'), 'Conflicting saved edit.\n')
  assert.equal((await state()).proposals[0].status, 'ready')
  await writeFile(chapter, 'Saved draft.\n')
  await writeFile(proposedChapter, 'Newer work after capture.\n')
  const unrelated = path.join(writer, 'notes.txt')
  await writeFile(unrelated, 'Independent writer edit.\n')
  const acceptance = await accept()
  assert.equal(acceptance.status, 200, await acceptance.text())
  assert.equal(await readFile(chapter, 'utf8'), proposedText)
  assert.equal(await readFile(path.join(writer, 'eol.txt'), 'utf8'), 'unchanged wording\n')
  assert.deepEqual(await readFile(path.join(writer, 'legacy.txt')), legacyBytes)
  assert.equal(await readFile(unrelated, 'utf8'), 'Independent writer edit.\n')
  assert.equal((await accept()).status, 409)
  const retained = await waitFor((value) => value.proposals[0].cleanup?.state === 'retained')
  assert.equal(retained.activeProposal, undefined)
  assert.deepEqual(retained.newCommentIds, [])
  assert.match(retained.proposals[0].cleanup.reason, /unreviewed draft/)
  assert.equal(await readFile(proposedChapter, 'utf8'), 'Newer work after capture.\n')
  assert.equal((await get('proposal-pdf/' + ready.id + '/' + ready.capture)).status, 200)
  await writeFile(proposedChapter, proposedText)
  const outside = path.join(agent, 'outside.ignored')
  await writeFile(outside, 'unrelated')
  await post('cleanup', { id: proposal.id })
  assert.match((await state()).proposals[0].cleanup.reason, /outside/)
  await rm(outside)
  const cleanup = await post('cleanup', { id: proposal.id })
  assert.equal(cleanup.status, 200, await cleanup.text())
  assert.equal((await state()).proposals[0].cleanup.state, 'retained')
  assert.equal((await post('cleanup', { id: proposal.id })).status, 200)
  assert.equal((await state()).proposals[0].cleanup.state, 'removed')
  assert.equal(calls.filter(({ method }) => method === 'remove').length, 1)
  assert.equal((await readdir(session.proposals.get(proposal.id).directory)).includes('closed-draft'), false)
  assert.deepEqual(await (await get(`${compareRoute}/${fileIndex}/0`)).json(), change)
  const acceptedComparison = await (await get(updatedRoute)).json()
  assert.equal(acceptedComparison.canAccept, false)
  assert.equal(acceptedComparison.accepted, true)
  const beforeDeletion = (await state()).comments
  const deletion = await post('delete-comment', { id: comment.id })
  assert.equal(deletion.status, 200)
  const { token } = await deletion.json()
  assert.deepEqual((await state()).comments, beforeDeletion.slice(1))
  assert.equal((await post('delete-comment', { id: comment.id })).status, 409)
  assert.equal((await post('send', { ids: [comment.id, second.comment.id] })).status, 409)
  assert.equal((await post('undo-delete', { token: 'unknown' })).status, 409)
  assert.equal((await post('undo-delete', { token })).status, 200)
  assert.equal((await post('undo-delete', { token })).status, 409)
  assert.deepEqual((await state()).comments, beforeDeletion)
  assert.deepEqual((await (await get(updatedRoute)).json()).threads, acceptedComparison.threads)

  session.updateSettings({})
  await writeFile(path.join(writer, relativeRoot), originalRootText.replace('\\input{chapter}', '\\null\\newpage\n\\input{chapter}'))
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

test('large batches and queued follow-ups reach the same agent without truncation', async (t) => {
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), 'orca-large-review-')))
  const snapshot = path.join(directory, 'snapshot')
  const child = path.join(directory, 'child')
  await Promise.all([mkdir(snapshot), mkdir(child)])
  const session = new Session({ directory, root: 'main.tex', workspace: { path: snapshot } })
  session.revision = async () => ({ id: 'pdf', snapshot, checksum: 'fixture' })
  const ids = Array.from({ length: 925 }, () => crypto.randomUUID())
  session.comments = ids.map((id) => ({ id, revision: 'pdf', page: 1, body: 'Review this. '.repeat(60) }))
  const prompts = []
  const server = await startServer({}, { review: {
    async prepare() { return {} },
    async create() { return { path: child } },
    async start(workspace, agent, title, prompt) {
      prompts.push(prompt)
      return { kind: 'chat', delivery: 'journaled', id: 'chat' }
    },
    async verify() {},
    async find() { return { state: 'done', lastAssistantMessage: 'Done' } },
    async send(workspace, tab, prompt) {
      assert.equal(tab.id, 'chat')
      prompts.push(prompt)
      return { requestId: 'sent' }
    },
    async wait() { return { status: 'done', outcome: 'success' } }
  } })
  t.after(async () => {
    server.close()
    session.close()
    await rm(directory, { recursive: true, force: true })
  })
  const url = server.register(session)
  async function post(route, input) {
    const response = await fetch(url + route, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Origin: new URL(url).origin },
      body: JSON.stringify(input)
    })
    assert.equal(response.status, 200, await response.text())
  }
  await post('send', { ids: ids.slice(0, 900), agent: 'codex', newOnly: true })
  const proposal = activeProposal(session)
  await post('send', { ids: ids.slice(900), proposal: proposal.id, queue: true, newOnly: true })
  await post('collect', { id: proposal.id })
  assert.equal(prompts.length, 2)
  const received = []
  for (const [index, file] of proposal.contextFiles.entries()) {
    assert.ok(prompts[index].includes(file.name))
    assert.ok(prompts[index].length < 4096)
    const input = JSON.parse(await readFile(path.join(proposal.draft, file.name), 'utf8'))
    received.push(...input.map(({ id }) => id))
  }
  assert.deepEqual(received, ids)
  await writeFile(path.join(proposal.draft, 'agent-replies.json'),
    JSON.stringify(Object.fromEntries(ids.map((id) => [id, 'reply '.repeat(30)]))))
  await post('collect', { id: proposal.id })
  assert.equal(proposal.status, 'replied')
  assert.equal(proposal.replies.length, ids.length)
})

test('snapshot cleanup keeps recent, referenced, undoable and actively viewed revisions', async (t) => {
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), 'orca-revisions-')))
  const session = new Session({ directory, workspace: { path: directory }, root: 'main.tex' })
  t.after(async () => {
    session.close()
    await rm(directory, { recursive: true, force: true })
  })
  const ids = Array.from({ length: 9 }, () => crypto.randomUUID())
  for (const [index, id] of ids.entries()) {
    const file = session.revisionPath(id)
    await mkdir(path.dirname(file), { recursive: true })
    await writeFile(file, JSON.stringify({ id }))
    await utimes(file, index + 1, index + 1)
    session.syncing.set(id, {})
  }
  const unfinished = crypto.randomUUID()
  await mkdir(path.dirname(session.revisionPath(unfinished)))
  session.latest = { id: ids[0] }
  session.comments = [{ id: 'a', revision: ids[1], resolved: true }, { id: 'b', revision: ids[2] }]
  session.proposals.set('closed', { status: 'accepted', revision: ids[3] })
  const { token } = await session.deleteComment('b')
  const viewer = crypto.randomUUID()
  session.trackPreview(viewer, ids[4])
  await session.pruneRevisions()
  const remaining = () => readdir(path.join(directory, 'revisions'))
  assert.deepEqual((await remaining()).sort(), [...ids.filter((id) => id !== ids[5]), unfinished].sort())
  assert.equal(session.syncing.has(ids[5]), false)
  await session.undoDelete(token)
  session.trackPreview(viewer, ids[8])
  await session.pruneRevisions()
  assert.equal((await remaining()).includes(ids[4]), false)
  assert.equal((await session.revision(ids[2])).id, ids[2])
})

test('idle previews stop watching, defer eviction during mutations and resume at the same URL', async (t) => {
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), 'orca-idle-')))
  const workspace = { path: path.join(directory, 'writer'), name: 'Idle test' }
  await mkdir(workspace.path)
  const server = await startServer({})
  let active
  t.after(async () => {
    active?.close()
    server.close()
    await rm(directory, { recursive: true, force: true })
  })
  const url = server.register(async () => {
    if (!active) {
      active = new Session({ workspace, directory: path.join(directory, 'cache'), root: 'main.tex' })
      await active.open({ build: false })
      active.idleMs = 80
      active.onIdle = () => { active = null }
    }
    return active
  })
  const state = () => fetch(url + 'state').then((response) => response.json())
  assert.equal((await state()).workspace, workspace.name)
  const first = active
  first.schedule(60_000, true)
  const stopped = new Promise((resolve) => first.signal.addEventListener('abort', resolve))
  await first.serialize(() => delay(160))
  assert.equal(first.signal.aborted, false)
  await Promise.race([stopped, delay(1000, undefined, { ref: false })])
  assert.equal(first.signal.aborted, true)
  assert.equal(active, null)
  assert.equal((await state()).workspace, workspace.name)
  assert.notEqual(active, first)
})

test('direct compilation supports nested includes and reports disabled shell escape', async (t) => {
  if (!(await detectTools()).tools.pdflatex) return t.skip('pdfLaTeX required')
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), 'orca-chapters-')))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const source = path.join(directory, 'source')
  const folder = path.join(source, 'part', 'chapters')
  await mkdir(folder, { recursive: true })
  const build = () => buildSnapshot(path.join(directory, 'builds'), source, 'main.tex', undefined,
    { engine: 'pdflatex', useLatexmk: false })
  await writeFile(path.join(source, 'main.tex'), String.raw`\documentclass{article}
\begin{document}
\include{part/chapters/intro}
\end{document}
`)
  const chapter = path.join(folder, 'intro.tex')
  await writeFile(chapter, 'Chapter text.')
  const result = await build()
  assert.ok(result.revision, result.error)
  assert.ok((await readdir(path.join(path.dirname(result.revision.pdf), 'part', 'chapters'))).includes('intro.aux'))
  assert.deepEqual(await readdir(folder), ['intro.tex'])
  await writeFile(chapter, String.raw`\PackageError{fixture}{You must invoke LaTeX with the -shell-escape flag}{}`)
  const failed = await build()
  assert.match(failed.error, /Workshop disables shell escape/)
  assert.doesNotMatch(failed.error, /Allow shell escape/)

  // An internal directory alias works like latexmk; a cycle and an outside link are not followed.
  await writeFile(chapter, 'Chapter text.')
  await symlink(path.join('part', 'chapters'), path.join(source, 'alias'), 'dir')
  await symlink('..', path.join(folder, 'loop'), 'dir')
  const outside = path.join(directory, 'outside')
  await mkdir(outside)
  await writeFile(path.join(outside, 'stray.tex'), '')
  await symlink(outside, path.join(source, 'external'), 'dir')
  await writeFile(path.join(source, 'main.tex'), String.raw`\documentclass{article}
\begin{document}
\include{alias/intro}
\end{document}
`)
  const aliased = await build()
  assert.ok(aliased.revision, aliased.error)
  const output = path.dirname(aliased.revision.pdf)
  assert.ok((await readdir(path.join(output, 'alias'))).includes('intro.aux'))
  assert.equal((await readdir(output)).includes('external'), false)
})

test('unanswered comments and turns stay visible and can be asked again', async (t) => {
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), 'orca-unanswered-')))
  const snapshot = path.join(directory, 'snapshot')
  const child = path.join(directory, 'child')
  await Promise.all([mkdir(snapshot), mkdir(child)])
  await writeFile(path.join(snapshot, 'main.tex'), 'Text.\n')
  const session = new Session({ directory, root: 'main.tex', workspace: { path: snapshot } })
  session.revision = async () => ({ id: 'pdf', snapshot, checksum: 'fixture' })
  const [a, b, c] = ['a', 'b', 'c'].map((name) => ({ id: crypto.randomUUID(), revision: 'pdf', page: 1, body: 'Comment ' + name }))
  session.comments = [a, b, c]
  const prompts = []
  const server = await startServer({}, { review: {
    async prepare() { return {} },
    async create() { return { path: child } },
    async start(workspace, agent, title, prompt) { prompts.push(prompt); return { kind: 'chat', delivery: 'journaled', id: 'chat' } },
    async verify() {},
    async find() { return { state: 'done', lastAssistantMessage: 'Done' } },
    async send(workspace, tab, prompt) { prompts.push(prompt); return { requestId: 'sent-' + prompts.length } },
    async wait() { return { status: 'done', outcome: 'success' } }
  } })
  t.after(async () => {
    server.close()
    session.close()
    await rm(directory, { recursive: true, force: true })
  })
  const url = server.register(session)
  const post = (route, input) => fetch(url + route, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: new URL(url).origin }, body: JSON.stringify(input)
  })
  const visible = async () => (await (await fetch(url + 'state')).json()).proposals[0]
  assert.equal((await post('send', { ids: [a.id, b.id, c.id], agent: 'codex' })).status, 200)
  const proposal = activeProposal(session)
  const replies = path.join(proposal.draft, 'agent-replies.json')

  // Nothing answered and nothing edited is an attention state, not a completed batch.
  await post('collect', { id: proposal.id })
  let shown = await visible()
  assert.ok(shown.error)
  assert.deepEqual(shown.unanswered, [a.id, b.id, c.id])
  await writeFile(replies, JSON.stringify({ [a.id]: 'Done.' }))
  assert.equal((await post('collect', { id: proposal.id })).status, 200)
  shown = await visible()
  assert.equal(shown.status, 'replied')
  assert.deepEqual(shown.unanswered, [b.id, c.id])

  // Resolved comments are left out; only the unanswered remainder is sent again.
  session.comments = session.comments.map((item) => item.id === c.id ? { ...item, resolved: true } : item)
  assert.equal((await post('ask-unanswered', { id: proposal.id })).status, 200)
  const reask = prompts.at(-1)
  assert.match(reask, /without an entry in the replies file/)
  assert.ok(reask.includes(b.id) && !reask.includes(a.id) && !reask.includes(c.id))
  shown = await visible()
  assert.equal(shown.status, 'waiting')
  assert.deepEqual(shown.unanswered, [])
  assert.equal((await post('ask-unanswered', { id: proposal.id })).status, 409)

  const marker = /"(review-received-[^"]+)"/.exec(reask)[1]
  await writeFile(replies, JSON.stringify({ [a.id]: 'Done.', [b.id]: 'Also done.', [marker]: true }))
  assert.equal((await post('collect', { id: proposal.id })).status, 200)
  assert.deepEqual((await visible()).unanswered, [c.id])

  // A follow-up turn without a reply is reconstructed with its thread context.
  session.comments = session.comments.map((item) => ({ ...item, resolved: false }))
  await post('collect', { id: proposal.id })
  assert.equal((await post('thread-reply', { proposal: proposal.id, capture: null, comment: a.id, body: 'Shorter?' })).status, 200)
  const [turn] = proposal.turns
  await writeFile(replies, JSON.stringify({ [a.id]: 'Done.', [b.id]: 'Also done.', [c.id]: 'Fine.' }))
  assert.equal((await post('collect', { id: proposal.id })).status, 200)
  assert.deepEqual((await visible()).unanswered, [turn.id])
  assert.equal((await post('ask-unanswered', { id: proposal.id })).status, 200)
  assert.ok(prompts.at(-1).includes(turn.id))
  assert.match(prompts.at(-1), /"previousRequest"|"agentReply": "Done\."/)
  assert.match(prompts.at(-1), /Shorter\?/)
})

test('cleanup after discard observes the agent without replaying a follow-up', async (t) => {
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), 'orca-discard-replay-')))
  const snapshot = path.join(directory, 'snapshot')
  const child = path.join(directory, 'child')
  await Promise.all([mkdir(snapshot), mkdir(child)])
  await writeFile(path.join(snapshot, 'main.tex'), 'Text.\n')
  await git(child, 'init', '-q')
  await git(child, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'base')
  const head = (await git(child, 'rev-parse', 'HEAD')).trim()
  const session = new Session({ directory, root: 'main.tex', workspace: { path: snapshot } })
  session.revision = async () => ({ id: 'pdf', snapshot, checksum: 'fixture' })
  const [a, b] = ['a', 'b'].map((name) => ({ id: crypto.randomUUID(), revision: 'pdf', page: 1, body: 'Comment ' + name }))
  session.comments = [a, b]
  const sends = []
  const removed = []
  let state = 'done'
  const review = {
    async prepare() { return {} },
    async create() { return { id: 'child', path: child, head } },
    async start() { return { kind: 'chat', delivery: 'journaled', id: 'chat' } },
    async verify() {},
    async absent() { return removed.length > 0 },
    async find() { return { state, lastAssistantMessage: 'Done' } },
    async inWorktree() { return [{ state }] },
    async send(workspace, tab, prompt, subject, retryRequest) {
      sends.push({ prompt, retryRequest })
      throw Object.assign(new Error('Reply lost'), { data: { requestId: 'lost-request' } })
    },
    async wait() { return { status: 'done', outcome: 'success' } },
    async remove(source, worktree) { removed.push(worktree.path) }
  }
  t.after(async () => {
    session.close()
    await rm(directory, { recursive: true, force: true })
  })
  const proposal = await startProposal(session, [a], 'codex', review)
  assert.equal(proposal.status, 'waiting')
  await assert.rejects(startProposal(session, [b], 'codex', review), /Reply lost/)
  assert.equal(proposal.delivery.retryRequest, 'lost-request')
  assert.equal(sends.length, 1)

  await discardProposal(session, proposal, review)
  await cleanupProposal(session, proposal, review)
  assert.equal(sends.length, 1, 'cleanup must not resend an unconfirmed follow-up')
  assert.equal(proposal.cleanup.state, 'retained')
  assert.equal(proposal.cleanup.confirmIdle, true)
  assert.equal(removed.length, 0)

  state = 'working'
  await cleanupProposal(session, proposal, review, { confirmIdle: true })
  assert.match(proposal.cleanup.reason, /may still be working/)
  state = 'done'
  await cleanupProposal(session, proposal, review, { confirmIdle: true })
  assert.equal(sends.length, 1)
  assert.deepEqual(removed, [child])
  assert.equal(proposal.cleanup.state, 'removed')
})

test('cleanup removes a finished child after its agent tab was closed', async (t) => {
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), 'orca-closed-tab-')))
  const snapshot = path.join(directory, 'snapshot')
  const child = path.join(directory, 'child')
  await Promise.all([mkdir(snapshot), mkdir(child)])
  await writeFile(path.join(snapshot, 'main.tex'), 'Text.\n')
  await git(child, 'init', '-q')
  await git(child, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'base')
  const head = (await git(child, 'rev-parse', 'HEAD')).trim()
  const session = new Session({ directory, root: 'main.tex', workspace: { path: snapshot } })
  session.revision = async () => ({ id: 'pdf', snapshot, checksum: 'fixture' })
  const comment = { id: crypto.randomUUID(), revision: 'pdf', page: 1, body: 'Comment' }
  session.comments = [comment]
  let others = []
  let removed = false
  const review = {
    async prepare() { return {} },
    async create() { return { id: 'child', path: child, head } },
    async start() { return { kind: 'chat', delivery: 'journaled', id: 'chat' } },
    async verify() {},
    async absent() { return removed },
    async find() { return null },
    async inWorktree() { return others },
    async send() { throw new Error('cleanup must not send') },
    async wait() { throw new Error('a closed chat has no turn to wait for') },
    async remove() { removed = true; await rm(child, { recursive: true }) }
  }
  t.after(async () => {
    session.close()
    await rm(directory, { recursive: true, force: true })
  })
  const proposal = await startProposal(session, [comment], 'codex', review)
  proposal.delivery = { requestId: 'finished-turn', marker: 'review-received-x' }
  await discardProposal(session, proposal, review)
  others = [{ state: 'working' }]
  await cleanupProposal(session, proposal, review)
  assert.match(proposal.cleanup.reason, /may still be working/)
  assert.equal(removed, false)
  others = [{ state: 'done' }]
  await cleanupProposal(session, proposal, review)
  assert.equal(proposal.cleanup.state, 'removed')
  assert.equal(removed, true)
  assert.deepEqual(await readdir(proposal.directory), ['proposal.json'])
})

/** A built session whose proposals are drafts in its own storage, without an Orca agent. */
async function draftFixture(t, files, settings) {
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), 'orca-latex-draft-')))
  const writer = path.join(directory, 'writer')
  await mkdir(writer)
  await git(writer, 'init', '-q')
  for (const [name, text] of Object.entries(files)) await writeFile(path.join(writer, name), text)
  for (const name of Object.keys(files).filter((name) => name.endsWith('.sh'))) await chmod(path.join(writer, name), 0o755)
  const session = new Session({ workspace: { path: writer }, root: 'main.tex', directory: path.join(directory, 'store'), settings: { autoCompile: false, ...settings } })
  t.after(async () => {
    session.close()
    await rm(directory, { recursive: true, force: true })
  })
  await session.open({ build: false })
  session.schedule(0)
  while (!session.buildNumber) await delay(20)
  assert.ok(session.latest, session.error)
  const propose = async (edits) => {
    const id = crypto.randomUUID()
    const proposal = { id, directory: path.join(session.directory, 'proposals', id), revision: session.latest.id, status: 'waiting', comments: [] }
    proposal.source = path.join(proposal.directory, 'draft')
    await mkdir(proposal.directory, { recursive: true })
    await copySources(session.latest.snapshot, proposal.source)
    for (const [name, text] of Object.entries(edits)) await writeFile(path.join(proposal.source, name), text)
    session.proposals.set(id, proposal)
    return proposal
  }
  return { directory, writer, session, propose }
}

const page = (body, preamble = '') => `\\documentclass{article}\n${preamble}\n\\begin{document}\n${body}\n\\end{document}\n`

for (const [command, outDir] of [['latexmk -pdf -synctex=1 main.tex', ''], ['latexmk -pdf -synctex=1 -outdir=build main.tex', 'build']]) {
  test(`a proposal holds only the draft's edits when an external build writes into ${outDir || 'the project'}`, async (t) => {
    const { tools } = await detectTools()
    if (!tools.latexmk || !tools.pdflatex) return t.skip('latexmk and pdfLaTeX required')
    const { writer, session, propose } = await draftFixture(t, { 'main.tex': page('Hello wrold.') }, { buildExternalCommand: command, buildOutDir: outDir })
    const { latest } = session
    assert.deepEqual(await readdir(latest.snapshot), ['main.tex'])
    // SyncTeX still leads to the project's own file, although the build ran in a copy.
    const point = await session.syncFor(latest).forward(path.join(latest.snapshot, 'main.tex'), 4)
    assert.equal(point.line, 4)
    const [box] = point.boxes
    const comment = await session.addComment({ revision: latest.id, page: point.page, rect: { x: box.x, y: box.y, w: 10, h: 5 }, body: 'Typo' })
    assert.deepEqual(comment.source, { file: 'main.tex', line: 4 })

    const proposal = await propose({ 'main.tex': page('Hello world.') })
    await collectProposal(session, proposal, {})
    assert.equal(proposal.status, 'ready', proposal.error)
    assert.deepEqual(proposal.files, ['main.tex'])
    await acceptProposal(session, proposal, proposal.capture.id, {})
    assert.equal(proposal.status, 'accepted')
    assert.equal(await readFile(path.join(writer, 'main.tex'), 'utf8'), page('Hello world.'))
    assert.deepEqual((await readdir(writer)).sort(), ['.git', 'main.tex'])
  })
}

test('clean and retry on a proposal build deletes nothing from the project', { skip: process.platform === 'win32' }, async (t) => {
  if (!(await detectTools()).tools.pdflatex) return t.skip('pdfLaTeX required')
  const { writer, session, propose } = await draftFixture(t, {
    'main.tex': page('Hello wrold.', '\\newcommand\\stale{}'), 'main.aux': '\\stale\n', 'main.bbl': 'kept for the publisher\n'
  }, { buildCleanAndRetry: true, engine: 'pdflatex', useLatexmk: false })
  // TeX reads the copied main.aux, which needs the macro this edit removes, so the build is retried.
  const proposal = await propose({ 'main.tex': page('Hello world.') })
  await collectProposal(session, proposal, {})
  assert.equal(proposal.status, 'ready', proposal.error)
  assert.match(proposal.issues[0].message, /The first build failed/)
  assert.deepEqual(proposal.files, ['main.tex'])
  await acceptProposal(session, proposal, proposal.capture.id, {})
  assert.equal(await readFile(path.join(writer, 'main.bbl'), 'utf8'), 'kept for the publisher\n')
  assert.equal(await readFile(path.join(writer, 'main.aux'), 'utf8'), '\\stale\n')
})

test('a changed build script waits for confirmation before a proposal runs it', { skip: process.platform === 'win32' }, async (t) => {
  const script = '#!/bin/sh\nprintf \'%%PDF\' > "$1/main.pdf"\n'
  const { directory, session, propose } = await draftFixture(t, { 'main.tex': page('One.'), 'build.sh': script }, { buildExternalCommand: './build.sh %OUTDIR%' })
  const mark = path.join(directory, 'RAN')
  const marked = () => readFile(mark).then(() => true, () => false)
  const edited = (note) => `${script}touch '${mark}' # ${note}\n`

  // Document sources alone build at once.
  const plain = await propose({ 'main.tex': page('Two.'), 'data.csv': '1\n' })
  await advanceReview(session, {})
  assert.equal(plain.status, 'ready', plain.error)
  plain.status = 'discarded'

  const proposal = await propose({ 'main.tex': page('Two.'), 'build.sh': edited('a') })
  await advanceReview(session, {})
  assert.match(proposal.error, /The agent changed files .*: build\.sh\. Nothing was run/)
  assert.ok(proposal.error.includes(proposal.source))
  assert.equal(proposal.capture, undefined)
  // The poll does not go on by itself, and the draft is untouched.
  await advanceReview(session, {})
  assert.equal(await marked(), false)
  assert.equal(await readFile(path.join(proposal.source, 'build.sh'), 'utf8'), edited('a'))

  // Another change after the notice needs a new confirmation.
  await writeFile(path.join(proposal.source, 'build.sh'), edited('b'))
  await writeFile(path.join(proposal.source, 'CMakeLists.txt'), '')
  await collectProposal(session, proposal, {})
  assert.match(proposal.error, /CMakeLists\.txt, build\.sh/)
  assert.equal(await marked(), false)

  await collectProposal(session, proposal, {})
  assert.equal(proposal.status, 'ready', proposal.error)
  assert.equal(await marked(), true)
  assert.deepEqual(proposal.files.sort(), ['CMakeLists.txt', 'build.sh', 'main.tex'])

  // The inline diff builds the same files, so it needs the same confirmation.
  proposal.buildFilesApproved = []
  await assert.rejects(inlinePreview(session, proposal, proposal.capture), /The agent changed files/)
})
