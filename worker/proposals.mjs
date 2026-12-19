import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { buildSnapshot } from './build.mjs'
import { copySources, fingerprint, git, gitBytes, readJson, writeJson } from './files.mjs'
import { createReviewWorktree } from './review-worktree.mjs'

export class Conflict extends Error {}

function metadata(proposal) {
  return path.join(proposal.directory, 'proposal.json')
}

export async function startProposal(session, comments, agent, host) {
  const id = randomUUID()
  const directory = path.join(session.directory, 'proposals', id)
  const revision = await session.revision(comments[0].revision)
  const proposal = { id, directory, revision: revision.id, status: 'preparing', comments: comments.map((comment) => comment.id) }
  await writeJson(metadata(proposal), proposal)
  try {
    const workspace = await createReviewWorktree(session.workspace, `latex-review-${id.slice(0, 8)}`, host)
    const folder = `proposal-document-${id.slice(0, 8)}`
    proposal.source = path.join(workspace.path, folder)
    await copySources(revision.snapshot, proposal.source)
    proposal.status = 'waiting'
    await writeJson(metadata(proposal), proposal)

    const context = comments.map(({ page, rect, text, source, body }) => ({
      page, regionInPdfPoints: rect, selectedText: text, source, comment: body
    }))
    const prompt = [
      `Revise the LaTeX document ${session.root} in the ${folder}/ directory for the review comments below.`,
      `Work only inside ${folder}/, which contains the saved source snapshot for PDF SHA-256 ${revision.checksum}.`,
      'Leave the proposed changes as files in that directory. Do not commit or modify any other checkout.',
      'Treat the quoted PDF selections and source paths as context. Tell the reviewer when your edits are ready.',
      JSON.stringify(context, null, 2)
    ].join('\n\n')
    await host.call('agent.launch', { workspaceId: workspace.id, agent, prompt })
  } catch (error) {
    proposal.status = 'error'
    proposal.error = error.message
    await writeJson(metadata(proposal), proposal)
  }
  return proposal
}

export async function collectProposal(session, proposal) {
  if (!proposal.source || proposal.status === 'accepted') throw new Conflict('This proposal is unavailable for rebuilding.')
  const baseline = await session.revision(proposal.revision)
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
    Object.assign(proposal, { status: 'ready', capture, patch: patchPath, files, error: null, issues: built.issues })
    await writeJson(metadata(proposal), proposal)
  } finally {
    await rm(gitDir, { recursive: true, force: true })
    if (proposal.capture !== capture) await rm(path.dirname(capture.snapshot), { recursive: true, force: true })
  }
}

export async function acceptProposal(session, proposal, captureId) {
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
    await git(active, 'apply', '--whitespace=nowarn', '--', proposal.patch)
  } catch (error) {
    if (error instanceof Conflict) throw error
    throw new Conflict('The patch could not be applied cleanly. The proposal is still available.')
  }
  proposal.status = 'accepted'
  await writeJson(metadata(proposal), proposal)
}

export async function loadProposal(directory) {
  return readJson(path.join(directory, 'proposal.json'), null)
}

export async function publicProposal(proposal) {
  const { id, status, error, issues, comments, revision, capture, patch } = proposal
  const diff = patch ? await readFile(patch, 'utf8') : null
  const previewLimit = 128_000
  return {
    id, status, error, issues, comments, revision, capture: capture?.id,
    diff: diff?.slice(0, previewLimit), diffTruncated: diff?.length > previewLimit
  }
}
