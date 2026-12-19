import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, readFile, readdir, readlink, realpath, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { buildSnapshot } from './build.mjs'
import { copySources, fingerprint, git, gitBytes, readJson, writeJson } from './files.mjs'

export class Conflict extends Error {}

function metadata(proposal) {
  return path.join(proposal.directory, 'proposal.json')
}

const closed = (proposal) => ['accepted', 'discarded'].includes(proposal.status)
const save = (proposal) => writeJson(metadata(proposal), proposal)
const replyFile = (proposal) => proposal.draft ? path.join(proposal.draft, 'agent-replies.json') : null
const followupSubject = 'LaTeX review follow-up'

export function activeProposal(session) {
  return [...session.proposals.values()].find((proposal) =>
    !closed(proposal) || Boolean(proposal.child || proposal.creationPending) && proposal.cleanup?.state !== 'removed')
}

function reviewPrompt(session, proposal, comments, revision, receipt) {
  const context = comments.map(({ id, page, rect, text, source, body }) => ({
    id, page, regionInPdfPoints: rect, selectedText: text, source, comment: body
  }))
  const folder = path.relative(proposal.child.path, proposal.source)
  const replies = path.relative(proposal.child.path, replyFile(proposal))
  return [
    'This is one LaTeX review batch. Address the selected PDF comments together.',
    'Document: ' + JSON.stringify(path.join(folder, session.root)),
    'The draft directory contains the saved source snapshot for PDF SHA-256 ' + revision.checksum + '.',
    'If proposing edits, leave them as files inside the draft directory. Do not commit or modify any other checkout.',
    'For comments you want to answer in the PDF review, write a JSON object mapping the provided comment IDs to plain-text replies to ' + JSON.stringify(replies) + '. Keep prior replies when following up. If no edits are needed, write your replies there.',
    ...(receipt ? ['When you finish this follow-up, also set the JSON key ' + JSON.stringify(receipt) + ' to true in that file.'] : []),
    'Treat quoted PDF text and source paths as context. Tell the reviewer when you are finished.',
    JSON.stringify(context, null, 2)
  ].join('\n\n')
}

export async function startProposal(session, comments, agent, review) {
  const previous = activeProposal(session)
  if (previous) {
    if (closed(previous)) throw new Conflict('A retained review worktree needs cleanup before starting another review.')
    if (previous.acceptanceUncertain) throw new Conflict('Resolve the interrupted acceptance before continuing.')
    if (comments[0].revision !== previous.revision) throw new Conflict('Finish the active proposal before sending comments from another PDF revision.')
    const additional = comments.filter(({ id }) => !previous.comments.includes(id))
    if (!additional.length) return previous
    if (!previous.tab || !previous.child) throw new Conflict('The active proposal has no verified agent session. Review it in Orca before continuing.')
    if (previous.agent !== agent) throw new Conflict('Follow-ups use the agent already assigned to this proposal.')
    await review.verify(session.workspace, previous.child)
    await verifyDraft(previous)
    const current = await settledAgent(previous, review)
    if (!current) throw new Conflict('Wait for the review agent to finish, or discuss the proposal in Orca.')
    const revision = await session.revision(previous.revision)
    const unsent = additional.filter(({ id }) => !previous.comments.includes(id))
    if (!unsent.length) return previous
    const marker = 'review-received-' + randomUUID()
    const prompt = reviewPrompt(session, previous, unsent, revision, marker)
    previous.delivery = { pending: true, ids: unsent.map(({ id }) => id), marker, prompt,
      since: current.updatedAt ?? null, lastMessage: current.lastAssistantMessage ?? null }
    await save(previous)
    try {
      const receipt = await review.send(previous.child, previous.tab, prompt, followupSubject)
      await recordFollowup(previous, receipt)
    } catch (error) {
      previous.delivery.retryRequest = error.data?.requestId ?? null
      previous.error = 'Could not verify follow-up delivery. In Discuss, check that the agent completed receipt ' + marker + '.'
      await save(previous)
      throw error
    }
    return previous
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
    proposal.delivery = { pending: true, initial: true, marker }
    await save(proposal)
    const title = 'LaTeX review · ' + path.basename(session.root)
    const tab = await review.start(workspace, agent, title, reviewPrompt(session, proposal, comments, revision, marker), { focus: false })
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

async function replyData(proposal) {
  const file = replyFile(proposal)
  if (!file) return null
  await verifyDraft(proposal)
  const info = await lstat(file).catch((error) => {
    if (error.code === 'ENOENT') return null
    throw error
  })
  if (!info) return null
  if (!info.isFile() || info.size > 128 * 1024) throw new Error('The review agent replies must be a JSON object under 128 KB.')
  const bytes = await readFile(file)
  const value = JSON.parse(bytes)
  if (!value || Array.isArray(value) || typeof value !== 'object') throw new Error('The review agent replies must be a JSON object.')
  return { value, digest: createHash('sha256').update(bytes).digest('hex') }
}

async function readReplies(proposal) {
  const data = await replyData(proposal)
  if (!data) return []
  const { value, digest } = data
  proposal.replyDigest = digest
  return proposal.comments.flatMap((id) => typeof value[id] === 'string' && value[id].trim()
    ? [{ id, text: value[id].trim().slice(0, 8000) }] : [])
}

async function treeDigest(directory) {
  if (await realpath(directory) !== directory) throw new Error('The draft directory is no longer where Orca created it.')
  const hash = createHash('sha256')
  async function scan(relative) {
    const file = path.join(directory, relative)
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

export async function collectProposal(session, proposal, review) {
  if (!proposal.source || closed(proposal) || proposal.acceptanceUncertain) throw new Conflict('This proposal is unavailable for rebuilding.')
  if (proposal.child) {
    await review.verify(session.workspace, proposal.child)
    await verifyDraft(proposal)
    if (proposal.tab && !await settledAgent(proposal, review)) throw new Conflict('The review agent has not finished.')
  }
  const baseline = await session.revision(proposal.revision)
  const replies = await readReplies(proposal)
  if (replies.length) {
    proposal.replies = replies
    await save(proposal)
    if (await treeDigest(proposal.source) === await treeDigest(baseline.snapshot)) {
      proposal.status = 'replied'
      proposal.error = null
      await save(proposal)
      return
    }
  }
  const built = await buildSnapshot(
    path.join(proposal.directory, 'builds'), proposal.source, session.root, session.signal, session.settings
  )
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
    await git(gitDir, 'init', '--bare', '--quiet')
    const withTree = (source, ...args) => gitBytes(source, '--git-dir=' + gitDir, '--work-tree=' + source, ...args)
    await withTree(baseline.snapshot, 'add', '-A', '-f', '--', '.')
    const tree = (await withTree(baseline.snapshot, 'write-tree')).toString('utf8').trim()
    await withTree(capture.snapshot, 'add', '-A', '-f', '--', '.')
    const args = ['diff', '--cached', '--no-ext-diff', '--no-textconv', '--no-renames', tree]
    const patch = await withTree(capture.snapshot, ...args, '--binary')
    if (!patch.length) throw new Conflict('The review worktree has no proposed changes yet.')
    const files = (await withTree(capture.snapshot, ...args, '--name-only', '-z')).toString('utf8').split('\0').filter(Boolean)
    const patchPath = path.join(path.dirname(capture.snapshot), 'proposal.patch')
    await writeFile(patchPath, patch, { mode: 0o600 })
    const captures = proposal.captures ?? (proposal.capture ? [{ capture: proposal.capture, patch: proposal.patch }] : [])
    captures.push({ capture, patch: patchPath })
    Object.assign(proposal, { status: 'ready', capture, patch: patchPath, captures, files, error: null, issues: built.issues })
    await writeJson(metadata(proposal), proposal)
  } finally {
    await rm(gitDir, { recursive: true, force: true })
    if (proposal.capture !== capture) await rm(path.dirname(capture.snapshot), { recursive: true, force: true })
  }
}

export async function acceptProposal(session, proposal, captureId, review) {
  if (proposal.status !== 'ready' || captureId !== proposal.capture.id) {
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
  try {
    await checkFiles()
    await git(active, 'apply', '--check', '--whitespace=nowarn', '--', proposal.patch)
    await checkFiles()
    proposal.status = 'applying'
    await save(proposal)
    await git(active, 'apply', '--whitespace=nowarn', '--', proposal.patch)
  } catch (error) {
    if (proposal.status === 'applying') {
      await reconcileAcceptance(session, proposal)
      if (proposal.status === 'accepted') return
    }
    if (error instanceof Conflict) throw error
    throw new Conflict('The patch could not be applied cleanly. The proposal is still available.')
  }
  proposal.status = 'accepted'
  await save(proposal)
  await cleanupProposal(session, proposal, review)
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
  proposal.status = 'discarded'
  await save(proposal)
  await cleanupProposal(session, proposal, review)
}

export async function cleanupProposal(session, proposal, review, { confirmAbsent = false } = {}) {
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
      proposal.cleanup = { state: 'removed' }
      await save(proposal)
      return
    }
    await review.verify(session.workspace, child)
    if (proposal.tab && !await settledAgent(proposal, review) || proposal.delivery?.pending ||
        (await review.inWorktree(child)).some(({ state }) => state !== 'done')) {
      throw new Error('The review agent may still be working.')
    }
    if (await realpath(child.path) !== child.path || (proposal.draft && path.dirname(proposal.draft) !== child.path) ||
        (await git(child.path, 'rev-parse', 'HEAD')).trim() !== child.head) {
      throw new Error('The child worktree has newer commits or its identity changed.')
    }
    const directory = await lstat(backup).then(() => backup, (error) => {
      if (error.code === 'ENOENT') return proposal.draft
      throw error
    })
    const draftEntry = proposal.draft && '?? ' + path.basename(proposal.draft) + '/'
    const status = (await git(child.path, 'status', '--porcelain=v1', '-z', '--untracked-files=normal', '--ignored')).split('\0').filter(Boolean)
    if (status.some((entry) => directory !== proposal.draft || entry !== draftEntry)) {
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
    const compareDraft = async (location) => {
      if (await realpath(location) !== location ||
          (await readdir(location)).some((name) => !['source', 'agent-replies.json'].includes(name)) ||
          await treeDigest(path.join(location, 'source')) !== expected) {
        throw new Error('The child worktree contains newer or unreviewed draft files.')
      }
      const replies = path.join(location, 'agent-replies.json')
      const file = await lstat(replies).catch((error) => { if (error.code === 'ENOENT') return null; throw error })
      const digest = file?.isFile() && file.size <= 128 * 1024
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

export async function publicProposal(proposal) {
  const { id, status, error, issues, comments, revision, capture, patch, agent, replies, cleanup } = proposal
  const diff = patch ? await readFile(patch, 'utf8') : null
  const previewLimit = 128_000
  return {
    id, status, error, issues, comments, revision, capture: capture?.id, agent, replies, cleanup,
    acceptanceUncertain: Boolean(proposal.acceptanceUncertain),
    discuss: Boolean(proposal.child && proposal.tab && cleanup?.state !== 'removed'),
    diff: diff?.slice(0, previewLimit), diffTruncated: diff?.length > previewLimit
  }
}
