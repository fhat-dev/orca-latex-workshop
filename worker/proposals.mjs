import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, mkdtemp, readFile, readdir, readlink, realpath, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { buildSnapshot } from './build.mjs'
import { BuildFilesChanged, checkBuildFiles } from './external-build.mjs'
import { copySources, fingerprint, git, gitBytes, readJson, snapshotSource, writeJson } from './files.mjs'
import { canAccept, commentChanges, threadEdits } from './proposal-comparison.mjs'

export class Conflict extends Error {}

function metadata(proposal) {
  return path.join(proposal.directory, 'proposal.json')
}

const closed = (proposal) => ['accepted', 'discarded'].includes(proposal.status)
const save = (proposal) => writeJson(metadata(proposal), proposal)
const replyFile = (proposal) => proposal.draft ? path.join(proposal.draft, 'agent-replies.json') : null
const followupSubject = 'LaTeX review follow-up'

export function activeProposal(session) {
  return [...session.proposals.values()].find((proposal) => !closed(proposal))
}

export function newCommentIds(session) {
  const sent = new Set()
  for (const proposal of session.proposals.values()) {
    // A failed launch with no agent should leave its comments available for another try.
    if (proposal.tab || !closed(proposal)) {
      for (const id of proposal.comments) sent.add(id)
    }
    for (const id of proposal.delivery?.ids ?? []) sent.add(id)
    if (!closed(proposal)) for (const id of proposal.queued ?? []) sent.add(id)
  }
  return session.comments.filter(({ id, resolved }) => !resolved && !sent.has(id)).map(({ id }) => id)
}

export async function queueComments(proposal, comments) {
  const queued = [...new Set([...(proposal.queued ?? []), ...comments.map(({ id }) => id)])]
  if (proposal.error || comments.some(({ revision, id }) =>
    revision !== proposal.revision || proposal.comments.includes(id))) {
    throw new Conflict('Queue additional comments from the version under review.')
  }
  proposal.queued = queued
  await save(proposal)
}

async function reviewPrompt(session, proposal, comments, revision, receipt, note) {
  const context = comments.map(({ id, page, rect, text, source, body, inReplyTo }) => ({
    id, page, regionInPdfPoints: rect, selectedText: text, source, comment: body, inReplyTo
  }))
  // Keep large selections out of the CLI argument, and outside the compiled source.
  let payload = JSON.stringify(context, null, 2)
  if (Buffer.byteLength(payload) > 16 * 1024) {
    const name = 'comments-' + randomUUID() + '.json'
    const file = path.join(proposal.draft, name)
    await writeFile(file, payload, { flag: 'wx', mode: 0o600 })
    proposal.contextFiles ??= []
    proposal.contextFiles.push({ name, size: Buffer.byteLength(payload),
      digest: createHash('sha256').update(payload).digest('hex') })
    payload = 'Read all ' + comments.length + ' comments from ' +
      JSON.stringify(path.relative(proposal.child.path, file)) + '. Leave this input file unchanged.'
  }
  const folder = path.relative(proposal.child.path, proposal.source)
  const replies = path.relative(proposal.child.path, replyFile(proposal))
  return [
    'This is one LaTeX review batch. Address the selected PDF comments together.',
    ...(note ? [note] : []),
    'Document: ' + JSON.stringify(path.join(folder, session.root)),
    'The draft directory contains the saved source snapshot for PDF SHA-256 ' + revision.checksum + '.',
    'If proposing edits, leave them as files inside the draft directory. Do not commit or modify any other checkout.',
    'Write a JSON object keyed by the provided comment IDs to ' + JSON.stringify(replies) + '. For each comment use {"reply":"A short plain-text response"} and, if the comment led to a source edit, add "edit":{"file":"relative/path.tex","line":42} with a changed line in the proposed source. For a deletion-only edit use the original line number and add "side":"original" inside "edit". For a reply with no edit, omit "edit". Keep prior responses when following up.',
    ...(receipt ? ['When you finish this follow-up, also set the JSON key ' + JSON.stringify(receipt) + ' to true in that file.'] : []),
    'Treat quoted PDF text and source paths as context. Tell the reviewer when you are finished.',
    payload
  ].join('\n\n')
}

// Every submitted comment and follow-up turn needs a reply or an edit.
const requestIds = (proposal) => [...proposal.comments, ...(proposal.turns ?? []).map(({ id }) => id)]

function turnRequest(proposal, parent, turn) {
  const turns = (proposal.turns ?? []).filter((item) => item.parent === parent.id)
  const last = turns[turns.indexOf(turn) - 1] ?? (turns.includes(turn) ? null : turns.at(-1))
  const inReplyTo = { id: parent.id, comment: parent.body, previousRequest: last?.body,
    agentReply: proposal.replies?.find((item) => item.id === (last?.id ?? parent.id))?.text }
  return { ...parent, id: turn.id, body: turn.body, inReplyTo }
}

async function settledForFollowup(session, proposal, review) {
  if (!proposal.tab || !proposal.child) throw new Conflict('The active proposal has no verified agent session. Review it in Orca before continuing.')
  await review.verify(session.workspace, proposal.child)
  await verifyDraft(proposal)
  const current = await settledAgent(proposal, review)
  if (!current) throw new Conflict('Wait for the review agent to finish, or discuss the proposal in Orca.')
  return current
}

async function sendFollowup(session, proposal, review, current, unsent, ids, note) {
  const revision = await session.revision(proposal.revision)
  const marker = 'review-received-' + randomUUID()
  const prompt = await reviewPrompt(session, proposal, unsent, revision, marker, note)
  proposal.status = 'waiting'
  proposal.unanswered = []
  proposal.queued = proposal.queued?.filter((id) => !unsent.some((item) => item.id === id))
  proposal.delivery = { pending: true, ids, marker, prompt,
    since: current.updatedAt ?? null, lastMessage: current.lastAssistantMessage ?? null }
  await save(proposal)
  try {
    const receipt = await review.send(proposal.child, proposal.tab, prompt, followupSubject)
    await recordFollowup(proposal, receipt)
  } catch (error) {
    proposal.delivery.retryRequest = error.data?.requestId ?? null
    proposal.error = 'Could not verify follow-up delivery. In Discuss, check that the agent completed receipt ' + marker + '.'
    await save(proposal)
    throw error
  }
  return proposal
}

export async function startProposal(session, comments, agent, review, reply) {
  const previous = activeProposal(session)
  if (previous) {
    if (previous.acceptanceUncertain) throw new Conflict('Resolve the interrupted acceptance before continuing.')
    if (comments[0].revision !== previous.revision) throw new Conflict('Finish the active proposal before sending comments from another PDF revision.')
    const additional = comments.filter(({ id }) => !previous.comments.includes(id))
    if (!additional.length && !reply) return previous
    if (previous.agent !== agent) throw new Conflict('Follow-ups use the agent already assigned to this proposal.')
    const current = await settledForFollowup(session, previous, review)
    // Settling can confirm a retried delivery that already carried some of these comments.
    const unsent = additional.filter(({ id }) => !previous.comments.includes(id))
    if (reply) {
      const turn = { id: randomUUID(), parent: comments[0].id, body: reply }
      unsent.push(turnRequest(previous, comments[0], turn))
      previous.turns = [...(previous.turns ?? []), turn]
    }
    if (!unsent.length) return previous
    return sendFollowup(session, previous, review, current, unsent, reply ? [] : unsent.map(({ id }) => id))
  }
  const id = randomUUID()
  const directory = path.join(session.directory, 'proposals', id)
  const revision = await session.revision(comments[0].revision)
  const creation = await review.prepare(session.workspace, 'latex-review-' + id.slice(0, 8))
  const proposal = { id, directory, revision: revision.id, status: 'preparing', agent,
    comments: comments.map(({ id }) => id), creationPending: true, creation }
  await save(proposal)
  session.proposals.set(id, proposal)
  try {
    const workspace = await review.create(session.workspace, creation)
    proposal.child = workspace
    proposal.creationPending = false
    const folder = 'proposal-document-' + id.slice(0, 8)
    proposal.draft = path.join(workspace.path, folder)
    proposal.source = path.join(proposal.draft, 'source')
    await save(proposal)
    await mkdir(proposal.draft, { mode: 0o700 })
    await copySources(revision.snapshot, proposal.source)
    const marker = 'review-received-' + randomUUID()
    const prompt = await reviewPrompt(session, proposal, comments, revision, marker)
    proposal.delivery = { pending: true, initial: true, marker }
    await save(proposal)
    const title = 'LaTeX review · ' + path.basename(session.root)
    const tab = await review.start(workspace, agent, title, prompt, { focus: false })
    proposal.tab = tab
    if (!['journaled', 'handed-to-terminal'].includes(tab.delivery)) {
      throw new Error('Orca did not confirm delivery to the review agent.')
    }
    proposal.delivery = { initial: true, marker }
    proposal.status = 'waiting'
    await save(proposal)
  } catch (error) {
    if (!proposal.child && error.definiteRefusal) proposal.creationPending = false
    proposal.status = 'error'
    proposal.error = error.message
    await save(proposal)
  }
  return proposal
}

export async function askUnanswered(session, proposal, review) {
  if (proposal !== activeProposal(session) || proposal.acceptanceUncertain || !proposal.unanswered?.length) {
    throw new Conflict('Refresh the review. There are no unanswered comments to send.')
  }
  const current = await settledForFollowup(session, proposal, review)
  const unsent = proposal.unanswered.flatMap((id) => {
    const comment = session.comments.find((item) => item.id === id)
    if (comment) return comment.resolved ? [] : [comment]
    const turn = proposal.turns?.find((item) => item.id === id)
    const parent = turn && session.comments.find((item) => item.id === turn.parent)
    return parent && !parent.resolved ? [turnRequest(proposal, parent, turn)] : []
  })
  if (!unsent.length) throw new Conflict('The unanswered comments were resolved or deleted.')
  return sendFollowup(session, proposal, review, current, unsent, [],
    'Your previous turn left these comment IDs without an entry in the replies file. Add a reply for each one, and an edit where you change the source.')
}

async function recordFollowup(proposal, receipt) {
  const { ids, since, lastMessage, marker } = proposal.delivery
  proposal.delivery = { requestId: receipt?.requestId ?? null, since, lastMessage, marker }
  proposal.comments = [...new Set([...proposal.comments, ...ids])]
  if (!closed(proposal)) proposal.status = 'waiting'
  proposal.error = null
  await save(proposal)
}

async function verifyDraft(proposal) {
  if (proposal.draft !== path.join(proposal.child.path, 'proposal-document-' + proposal.id.slice(0, 8)) ||
      proposal.source !== path.join(proposal.draft, 'source') ||
      await realpath(proposal.draft) !== proposal.draft || await realpath(proposal.source) !== proposal.source) {
    throw new Conflict('The review draft is no longer inside its verified child worktree.')
  }
}

async function settledAgent(proposal, review) {
  if (proposal.delivery?.pending && proposal.delivery.retryRequest) {
    const { prompt, retryRequest } = proposal.delivery
    const receipt = await review.send(proposal.child, proposal.tab, prompt, followupSubject, retryRequest).catch(() => null)
    if (receipt) await recordFollowup(proposal, receipt)
  }
  const current = proposal.tab && await review.find(proposal.child, proposal.tab)
  if (current?.state !== 'done') return null
  const delivery = proposal.delivery
  if (!delivery) return current
  if (delivery.pending) {
    if (!delivery.marker || (await replyData(proposal))?.value[delivery.marker] !== true) return null
    if (!delivery.initial) await recordFollowup(proposal, null)
  } else if (delivery.requestId && proposal.tab.kind === 'chat') {
    const turn = await review.wait(proposal.child, delivery.requestId).catch(() => null)
    if ((turn?.status ?? turn?.state) !== 'done' || turn.outcome !== 'success') {
      if (!delivery.marker || (await replyData(proposal))?.value[delivery.marker] !== true) {
        proposal.error = 'Orca did not confirm follow-up completion. In Discuss, ask the agent to complete receipt ' + delivery.marker + '.'
        await save(proposal)
        return null
      }
    }
  } else if (!(delivery.marker && (await replyData(proposal))?.value[delivery.marker] === true) &&
      (!current.lastAssistantMessage || current.lastAssistantMessage === delivery.lastMessage ||
      (!delivery.initial && !(current.updatedAt > delivery.since)))) return null
  proposal.delivery = null
  proposal.error = null
  await save(proposal)
  return current
}

function replyLimit(proposal) {
  // Allow room for JSON escaping of each 8,000-character reply and its edit metadata.
  return Math.max(128 * 1024, (proposal.comments.length + (proposal.turns?.length ?? 0)) * 52 * 1024)
}

async function replyData(proposal) {
  const file = replyFile(proposal)
  if (!file) return null
  await verifyDraft(proposal)
  const info = await lstat(file).catch((error) => {
    if (error.code === 'ENOENT') return null
    throw error
  })
  if (!info) return null
  if (!info.isFile() || info.size > replyLimit(proposal)) throw new Error('The agent reply file is invalid or too large for this review.')
  const bytes = await readFile(file)
  const value = JSON.parse(bytes)
  if (!value || Array.isArray(value) || typeof value !== 'object') throw new Error('The review agent replies must be a JSON object.')
  return { value, digest: createHash('sha256').update(bytes).digest('hex') }
}

async function readResults(proposal) {
  const data = await replyData(proposal)
  if (!data) return []
  const { value, digest } = data
  proposal.replyDigest = digest
  const results = []
  for (const id of [...proposal.comments, ...(proposal.turns ?? []).map((turn) => turn.id)]) {
    const entry = value[id]
    const reply = typeof entry === 'string' ? entry : entry?.reply
    const text = typeof reply === 'string' ? reply.trim().slice(0, 8000) : ''
    const edit = entry?.edit
    const hasEdit = typeof edit?.file === 'string' && edit.file.length <= 500 &&
      Number.isSafeInteger(edit.line) && edit.line > 0
    if (text || hasEdit) results.push({ id, text, edit: hasEdit
      ? { file: edit.file, line: edit.line, side: edit.side === 'original' ? 'removed' : 'added' } : null })
  }
  return results
}

async function treeDigest(directory, savedSources = false) {
  if (await realpath(directory) !== directory) throw new Error('The draft directory is no longer where Orca created it.')
  const hash = createHash('sha256')
  async function scan(relative) {
    const file = path.join(directory, relative)
    if (savedSources && !await snapshotSource(directory, file)) return
    const info = await lstat(file)
    if (info.isDirectory()) {
      hash.update(JSON.stringify([relative, 'directory']))
      for (const name of (await readdir(file)).sort()) await scan(path.join(relative, name))
    } else if (info.isSymbolicLink()) {
      hash.update(JSON.stringify([relative, 'link', await readlink(file)]))
    } else if (info.isFile()) {
      const bytes = await readFile(file)
      hash.update(JSON.stringify([relative, 'file', info.mode & 0o111, bytes.length])).update(bytes)
    } else {
      throw new Error('The draft contains a special file.')
    }
  }
  await scan('')
  return hash.digest('hex')
}

// The reviewed PDF is built from working-tree bytes. Keep Git's clean/smudge
// and line-ending conversions out of both patch creation and application.
// info/attributes overrides nested .gitattributes without editing either tree.
async function patchRepository(directory) {
  await git(directory, 'init', '--bare', '--quiet')
  await mkdir(path.join(directory, 'info'), { recursive: true })
  await writeFile(path.join(directory, 'info', 'attributes'),
    '* -text -crlf !eol -ident !filter !working-tree-encoding !diff\n')
  // User diff/apply preferences must not change the patch format or how it matches.
  return (source, ...args) => gitBytes(source, '--git-dir=' + directory, '--work-tree=' + source,
    '-c', 'core.autocrlf=false', '-c', 'core.safecrlf=false', '-c', 'diff.relative=false',
    '-c', 'diff.suppressBlankEmpty=false', '-c', 'apply.ignoreWhitespace=no', ...args)
}

export async function collectProposal(session, proposal, review, { automatic = false } = {}) {
  if (!proposal.source || closed(proposal) || proposal.acceptanceUncertain) throw new Conflict('This proposal is unavailable for rebuilding.')
  // Retry result, chosen while the build-file notice is shown, confirms exactly the files it named.
  const { buildFilesNotice: notice } = proposal
  const confirmed = !automatic && notice && proposal.error === notice.message ? notice.digest : null
  if (proposal.child) {
    await review.verify(session.workspace, proposal.child)
    await verifyDraft(proposal)
    if (proposal.tab && !await settledAgent(proposal, review)) {
      if (automatic) return
      throw new Conflict('The review agent has not finished.')
    }
  }
  const baseline = await session.revision(proposal.revision)
  const results = await readResults(proposal)
  const replies = results.flatMap(({ id, text }) => text ? [{ id, text }] : [])
  if (replies.length) {
    const prior = (proposal.replies ?? []).filter((old) => !replies.some(({ id }) => old.id === id))
    proposal.replies = [...prior, ...replies]
  }
  const answered = new Set([...(proposal.replies ?? []), ...results].map(({ id }) => id))
  proposal.unanswered = requestIds(proposal).filter((id) => !answered.has(id))
  await save(proposal)
  if (proposal.queued?.length) {
    const queued = session.comments.filter(({ id, resolved }) => !resolved && proposal.queued.includes(id))
    proposal.queued = queued.map(({ id }) => id)
    if (queued.length) {
      await startProposal(session, queued, proposal.agent, review)
      return
    }
  }
  if (replies.length) {
    if (await treeDigest(proposal.source) === await treeDigest(baseline.snapshot)) {
      proposal.status = 'replied'
      proposal.edits = []
      if (proposal.capture && !proposal.captures) proposal.captures = [{ capture: proposal.capture, patch: proposal.patch }]
      proposal.capture = null
      proposal.patch = null
      proposal.files = []
      proposal.error = null
      await save(proposal)
      return
    }
  }
  let built
  try {
    // Checked on the copy that is built, so a later change to the draft cannot slip in.
    built = await buildSnapshot(
      path.join(proposal.directory, 'builds'), proposal.source, session.root, session.signal, session.settings,
      { prepare: (snapshot) => checkBuildFiles(session.settings, proposal, baseline.snapshot, snapshot, confirmed) }
    )
  } catch (error) {
    if (!(error instanceof BuildFilesChanged)) throw error
    proposal.error = `${error.message} Nothing was run. Check them in ${proposal.source}, then choose Retry result to build with them.`
    proposal.issues = []
    proposal.buildFilesNotice = { digest: error.digest, message: proposal.error }
    await save(proposal)
    return
  }
  if (!built.revision) {
    proposal.error = built.error
    proposal.issues = built.issues
    await writeJson(metadata(proposal), proposal)
    return
  }

  const capture = built.revision
  const gitDir = path.join(path.dirname(capture.snapshot), 'git')
  await mkdir(gitDir)
  try {
    const withTree = await patchRepository(gitDir)
    await withTree(baseline.snapshot, 'add', '-A', '-f', '--', '.')
    const tree = (await withTree(baseline.snapshot, 'write-tree')).toString('utf8').trim()
    await withTree(capture.snapshot, 'add', '-A', '-f', '--', '.')
    const args = ['diff', '--cached', '--no-ext-diff', '--no-textconv', '--no-renames',
      '--no-color', '--unified=3', '--src-prefix=a/', '--dst-prefix=b/', tree]
    const patch = await withTree(capture.snapshot, ...args, '--binary')
    if (!patch.length) {
      throw new Conflict(replies.length || proposal.replies?.length ? 'The review worktree has no proposed changes yet.'
        : 'The agent finished without replying to any comment or proposing edits.')
    }
    const files = (await withTree(capture.snapshot, ...args, '--name-only', '-z')).toString('utf8').split('\0').filter(Boolean)
    const patchPath = path.join(path.dirname(capture.snapshot), 'proposal.patch')
    await writeFile(patchPath, patch, { mode: 0o600 })
    const captures = proposal.captures ?? (proposal.capture ? [{ capture: proposal.capture, patch: proposal.patch }] : [])
    const edits = await commentChanges(session, { capture, patch: patchPath }, results).catch(() => [])
    captures.push({ capture, patch: patchPath, edits, replies, turns: proposal.turns })
    Object.assign(proposal, { status: 'ready', capture, patch: patchPath, captures, files, edits, error: null, issues: built.issues })
    await writeJson(metadata(proposal), proposal)
  } finally {
    await rm(gitDir, { recursive: true, force: true })
    if (proposal.capture !== capture) await rm(path.dirname(capture.snapshot), { recursive: true, force: true })
  }
}

export async function advanceReview(session, review) {
  const proposal = activeProposal(session)
  if (proposal?.status !== 'waiting' || proposal.error) return
  try {
    await collectProposal(session, proposal, review, { automatic: true })
  } catch (error) {
    if (session.signal.aborted) return
    proposal.error = error.message
    await save(proposal)
  }
}

// Validate the actual merge, including saved dependencies outside the patch.
// Capture the input digest before applying anything to the disposable copy.
async function validateAcceptance(session, proposal, withTree) {
  let inputs
  const { revision, error } = await buildSnapshot(
    path.join(proposal.directory, 'checks'), session.workspace.path, session.root, session.signal, session.settings,
    { async prepare(snapshot) {
      inputs = await treeDigest(snapshot)
      await withTree(snapshot, 'apply', '--whitespace=nowarn', '--', proposal.patch)
      for (const file of proposal.files) {
        if (await fingerprint(snapshot, file) !== await fingerprint(proposal.capture.snapshot, file)) {
          throw new Conflict(`The patch does not reproduce the reviewed file: ${file}. Check Git file conversions.`)
        }
      }
    } }
  )
  if (!revision) {
    throw new Conflict(`The proposal does not compile with your saved files. Nothing was applied. ${error}`)
  }
  await rm(path.dirname(revision.snapshot), { recursive: true, force: true })
  if (session.signal.aborted || await treeDigest(session.workspace.path, true) !== inputs) {
    throw new Conflict('Saved files changed during validation. Nothing was applied. Try accepting again.')
  }
}

export async function acceptProposal(session, proposal, captureId, review) {
  if (!canAccept(proposal, captureId)) {
    throw new Conflict('Review the latest proposal before accepting it.')
  }
  const baseline = await session.revision(proposal.revision)
  const active = session.workspace.path
  const checkFiles = async () => {
    for (const file of proposal.files) {
      if (await fingerprint(active, file) !== await fingerprint(baseline.snapshot, file)) {
        throw new Conflict(`Saved source changed since review: ${file}. The proposal is still available.`)
      }
    }
  }
  const gitDir = await mkdtemp(path.join(proposal.directory, 'apply-'))
  try {
    const withTree = await patchRepository(gitDir)
    await checkFiles()
    await validateAcceptance(session, proposal, withTree)
    await withTree(active, 'apply', '--check', '--whitespace=nowarn', '--', proposal.patch)
    await checkFiles()
    proposal.status = 'applying'
    await save(proposal)
    await withTree(active, 'apply', '--whitespace=nowarn', '--', proposal.patch)
  } catch (error) {
    if (proposal.status === 'applying') {
      await reconcileAcceptance(session, proposal)
      if (proposal.status === 'accepted') return
    }
    if (error instanceof Conflict) throw error
    throw new Conflict('The patch could not be applied cleanly. The proposal is still available.')
  } finally {
    await rm(gitDir, { recursive: true, force: true })
  }
  proposal.status = 'accepted'
  await save(proposal)
  scheduleCleanup(session, proposal, review)
}

export async function reconcileAcceptance(session, proposal) {
  if (proposal.status !== 'applying' && !proposal.acceptanceUncertain) return
  const baseline = await session.revision(proposal.revision)
  const comparisons = await Promise.all(proposal.files.map(async (file) => {
    const current = await fingerprint(session.workspace.path, file)
    return {
      baseline: current === await fingerprint(baseline.snapshot, file),
      capture: current === await fingerprint(proposal.capture.snapshot, file)
    }
  })).catch(() => [])
  if (comparisons.length && comparisons.every(({ capture }) => capture)) {
    proposal.status = 'accepted'
    proposal.acceptanceUncertain = false
    proposal.error = null
    proposal.cleanup = { state: 'retained', reason: 'Acceptance was recovered. Check the child worktree before cleanup.' }
  } else if (comparisons.length && comparisons.every(({ baseline }) => baseline)) {
    proposal.status = 'ready'
    proposal.acceptanceUncertain = false
    proposal.error = null
  } else {
    proposal.status = 'error'
    proposal.acceptanceUncertain = true
    proposal.error = 'The writer files changed during an interrupted acceptance. Resolve those changes before closing the proposal.'
  }
  await save(proposal)
}

export async function discussProposal(session, proposal, review, host) {
  if (!proposal.child || !proposal.tab || proposal.cleanup?.state === 'removed') {
    throw new Conflict('This proposal has no available review agent session.')
  }
  await review.verify(session.workspace, proposal.child)
  await host.call('workspace.open', { workspaceId: proposal.child.id })
  return review.open(proposal.child, proposal.tab)
}

export async function discardProposal(session, proposal, review) {
  if (closed(proposal) || proposal.acceptanceUncertain) throw new Conflict('This proposal cannot be discarded.')
  proposal.queued = []
  proposal.status = 'discarded'
  await save(proposal)
  scheduleCleanup(session, proposal, review)
}

// Cleanup owns only the closed proposal. Never hold the document's send queue while
// waiting for an agent or Orca, and coalesce simultaneous retries for the same child.
const cleanups = new WeakMap()
export function cleanupRunning(session) {
  return [...session.proposals.values()].some((proposal) => cleanups.has(proposal))
}

function scheduleCleanup(session, proposal, review) {
  void cleanupProposal(session, proposal, review).catch((error) => {
    proposal.cleanup = { state: 'retained', reason: error.message }
  })
}

export function cleanupProposal(session, proposal, review, options) {
  if (!cleanups.has(proposal)) {
    const task = removeClosedChild(session, proposal, review, options).finally(() => cleanups.delete(proposal))
    cleanups.set(proposal, task)
  }
  return cleanups.get(proposal)
}

async function agentIdle(proposal, review) {
  if (!proposal.tab) return true
  const agent = await review.find(proposal.child, proposal.tab)
  // A closed tab cannot be working. The caller still checks every agent in the child,
  // the worktree identity, its contents and any unconfirmed delivery.
  if (agent === null) return true
  if (agent.state !== 'done') return false
  const { requestId } = proposal.delivery ?? {}
  if (!requestId || proposal.delivery.pending || proposal.tab.kind !== 'chat') return true
  const turn = await review.wait(proposal.child, requestId).catch(() => null)
  return (turn?.status ?? turn?.state) === 'done'
}

async function removeClosedChild(session, proposal, review, { confirmAbsent = false, confirmIdle = false } = {}) {
  if (!closed(proposal)) throw new Conflict('Close the proposal before cleaning up the child worktree.')
  if (!proposal.child && proposal.creationPending && proposal.creation) {
    try {
      const child = await review.recover(session.workspace, proposal.creation)
      if (!child) {
        if (confirmAbsent) {
          proposal.creationPending = false
          proposal.cleanup = { state: 'removed' }
        } else {
          proposal.cleanup = { state: 'retained', confirmAbsent: true,
            reason: 'Orca and Git do not list the attempted child. Confirm that the original creation is no longer in progress.' }
        }
        await save(proposal)
        return
      }
      proposal.child = child
      proposal.creationPending = false
      await save(proposal)
    } catch (error) {
      proposal.cleanup = { state: 'retained', reason: 'Child creation could not be reconciled: ' + error.message }
      await save(proposal)
      return
    }
  }
  if (!proposal.child || proposal.cleanup?.state === 'removed') return
  const { child } = proposal
  const backup = path.join(proposal.directory, 'closed-draft')
  try {
    if (await review.absent(session.workspace, child)) {
      // A retry after a lost removal reply finds the child gone; drop the verified backup too.
      await rm(backup, { recursive: true, force: true })
      proposal.cleanup = { state: 'removed' }
      await save(proposal)
      return
    }
    await review.verify(session.workspace, child)
    // A closed review only observes its agent. Never retry or record a delivery here.
    if (!await agentIdle(proposal, review) ||
        (await review.inWorktree(child)).some(({ state }) => state !== 'done')) {
      throw new Error('The review agent may still be working.')
    }
    if (proposal.delivery?.pending && !confirmIdle &&
        (await replyData(proposal))?.value[proposal.delivery.marker] !== true) {
      proposal.cleanup = { state: 'retained', confirmIdle: true,
        reason: 'The last follow-up was never confirmed, so the agent may still receive it. Check the agent in Orca, then confirm that it stopped.' }
      await save(proposal)
      return
    }
    if (await realpath(child.path) !== child.path || (proposal.draft && path.dirname(proposal.draft) !== child.path) ||
        (await git(child.path, 'rev-parse', 'HEAD')).trim() !== child.head) {
      throw new Error('The child worktree has newer commits or its identity changed.')
    }
    const directory = await lstat(backup).then(() => backup, (error) => {
      if (error.code === 'ENOENT') return proposal.draft
      throw error
    })
    const prefix = proposal.draft && path.basename(proposal.draft) + '/'
    const status = (await git(child.path, 'status', '--porcelain=v1', '-z', '--untracked-files=normal', '--ignored')).split('\0').filter(Boolean)
    // Git reports ignored descendants separately from the untracked draft directory.
    // The full draft is checked byte-for-byte below, including those descendants.
    if (status.some((entry) => !prefix || directory !== proposal.draft ||
        (entry !== '?? ' + prefix && !entry.startsWith('!! ' + prefix)))) {
      throw new Error('The child worktree contains changes outside the proposal draft.')
    }
    if (!directory) {
      await review.remove(session.workspace, child)
      proposal.cleanup = { state: 'removed' }
      await save(proposal)
      return
    }
    const comparison = proposal.capture?.snapshot ?? (await session.revision(proposal.revision)).snapshot
    const expected = await treeDigest(comparison)
    const inputs = new Map((proposal.contextFiles ?? []).map((file) => [file.name, file]))
    const compareDraft = async (location) => {
      if (await realpath(location) !== location ||
          (await readdir(location)).some((name) => !['source', 'agent-replies.json'].includes(name) && !inputs.has(name)) ||
          await treeDigest(path.join(location, 'source')) !== expected) {
        throw new Error('The child worktree contains newer or unreviewed draft files.')
      }
      for (const [name, input] of inputs) {
        const filename = path.join(location, name)
        const info = await lstat(filename)
        if (!info.isFile() || info.size !== input.size ||
            createHash('sha256').update(await readFile(filename)).digest('hex') !== input.digest) {
          throw new Error('The review input file changed after submission.')
        }
      }
      const replies = path.join(location, 'agent-replies.json')
      const file = await lstat(replies).catch((error) => { if (error.code === 'ENOENT') return null; throw error })
      const digest = file?.isFile() && file.size <= replyLimit(proposal)
        ? createHash('sha256').update(await readFile(replies)).digest('hex') : null
      if ((file && !digest) || digest !== (proposal.replyDigest ?? null)) {
        throw new Error('The child worktree contains newer or unreviewed replies.')
      }
    }
    await compareDraft(directory)
    if (directory === proposal.draft) await rename(proposal.draft, backup)
    await compareDraft(backup)
    if ((await review.inWorktree(child)).some(({ state }) => state !== 'done')) throw new Error('A review agent is active.')
    if (await git(child.path, 'status', '--porcelain=v1', '-z', '--untracked-files=normal', '--ignored')) {
      throw new Error('The child worktree changed during cleanup.')
    }
    await review.remove(session.workspace, child)
    // The backup was verified byte-for-byte against the reviewed capture before removal.
    await rm(backup, { recursive: true, force: true })
    proposal.cleanup = { state: 'removed' }
  } catch (error) {
    // Keep the draft where its agent can find it if removal failed. If either path is occupied,
    // retain the backup in review storage for manual recovery.
    if (proposal.draft && await lstat(backup).then(() => true, () => false) && !await lstat(proposal.draft).then(() => true, () => false)) {
      await rename(backup, proposal.draft).catch(() => {})
    }
    proposal.cleanup = { state: 'retained', reason: error.message }
  }
  await save(proposal)
}

export async function loadProposal(directory) {
  const proposal = await readJson(path.join(directory, 'proposal.json'), null)
  if (proposal?.status === 'ready' && proposal.delivery?.pending) proposal.status = 'waiting'
  if (proposal?.status === 'preparing') {
    proposal.status = 'error'
    proposal.error = 'Orca restarted before the review agent launch was confirmed.'
  }
  return proposal
}

export function frozenProposal(proposal, captureId) {
  return proposal?.captures?.find(({ capture }) => capture.id === captureId) ??
    (proposal?.capture?.id === captureId ? proposal : null)
}

export function publicProposal(proposal) {
  const { id, status, error, issues, comments, revision, capture, agent, replies, cleanup } = proposal
  return {
    id, status, error, issues, comments, revision, capture: capture?.id, agent, replies, edits: threadEdits(proposal), cleanup, turns: proposal.turns,
    queued: closed(proposal) ? [] : proposal.queued, pendingComments: proposal.delivery?.ids,
    unanswered: closed(proposal) || (proposal.status === 'waiting' && !proposal.error) ? [] : proposal.unanswered ?? [],
    canCollect: Boolean(proposal.source && !closed(proposal) && !proposal.acceptanceUncertain),
    acceptanceUncertain: Boolean(proposal.acceptanceUncertain),
    discuss: Boolean(proposal.child && proposal.tab && cleanup?.state !== 'removed')
  }
}
