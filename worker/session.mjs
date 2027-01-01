import { randomUUID } from 'node:crypto'
import { watch } from 'node:fs'
import { mkdir, readdir, readFile, realpath, rm, stat } from 'node:fs/promises'
import path from 'node:path'
import { buildSnapshot } from './build.mjs'
import { ignoredChange } from './build-paths.mjs'
import { loadDiagnosis } from './diagnose.mjs'
import { isInside, readJson, sameSources, writeJson } from './files.mjs'
import { startLint } from './lint/index.mjs'
import { pdfLook } from './pdf-look.mjs'
import { Conflict, activeProposal, cleanupRunning, newCommentIds, loadProposal, publicProposal, reconcileAcceptance } from './proposals.mjs'
import { createSynctex } from './synctex.mjs'

const IDLE_MS = 90_000
const KEEP_RECENT = 3
const MAX_MISSED_REUSE = 3
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/

export class Session {
  controller = new AbortController()
  status = 'idle'
  buildNumber = 0
  latest = null
  issues = []
  comments = []
  deletedComments = new Map()
  proposals = new Map()
  syncing = new Map()
  previews = new Map()
  busy = 0
  mutation = Promise.resolve()
  pending = null
  building = false
  watching = false
  lastBuild = null
  missedReuse = 0

  constructor({ workspace, root, directory, settings = {} }) {
    Object.assign(this, { workspace, root, directory, settings })
  }

  get signal() { return this.controller.signal }

  async open({ build = true } = {}) {
    await mkdir(this.directory, { recursive: true, mode: 0o700 })
    // TeX and the snapshot integrity checks must agree even under a symlink such as /tmp.
    this.directory = await realpath(this.directory)
    this.comments = await readJson(path.join(this.directory, 'comments.json'), [])
    this.latest = await readJson(path.join(this.directory, 'latest.json'), null)
    this.diagnosis = await loadDiagnosis(this)
    const proposalFolder = path.join(this.directory, 'proposals')
    // Never prune based on a partial list of proposal baselines.
    const proposals = await readdir(proposalFolder).catch((error) => {
      if (error.code === 'ENOENT') return []
      throw error
    })
    for (const id of proposals) {
      if (!UUID.test(id)) continue
      const proposal = await loadProposal(path.join(proposalFolder, id))
      if (proposal) {
        await reconcileAcceptance(this, proposal)
        this.proposals.set(id, proposal)
      }
    }
    if (build) this.ensureBuild()
  }

  // Only user activity renews this timer. A build triggered by a filesystem
  // event must not keep an abandoned session alive indefinitely.
  touch() {
    if (!this.onIdle || this.signal.aborted) return
    if (this.idleTimer) return this.idleTimer.refresh()
    this.idleTimer = setTimeout(() => {
      if (this.busy || this.building || this.deletedComments.size || cleanupRunning(this)) {
        this.idleTimer.refresh()
        return
      }
      this.close()
      this.onIdle()
    }, this.idleMs ?? IDLE_MS).unref()
  }

  trackPreview(viewer, revision) {
    if (!UUID.test(viewer) || !UUID.test(revision)) return
    this.previews.set(viewer, { revision, expires: Date.now() + IDLE_MS })
  }

  async pruneRevisions() {
    const directory = path.join(this.directory, 'revisions')
    const entries = await readdir(directory, { withFileTypes: true })
    const completed = []
    for (const entry of entries) {
      if (!entry.isDirectory() || !UUID.test(entry.name)) continue
      const info = await stat(this.revisionPath(entry.name)).catch(() => null)
      if (info?.isFile()) completed.push({ id: entry.name, time: info.mtimeMs })
    }
    completed.sort((a, b) => b.time - a.time)
    const keep = new Set([this.latest?.id])
    for (const comment of this.comments) keep.add(comment.revision)
    for (const { comment } of this.deletedComments.values()) keep.add(comment.revision)
    for (const proposal of this.proposals.values()) keep.add(proposal.revision)
    for (const [viewer, preview] of this.previews) {
      if (preview.expires <= Date.now()) this.previews.delete(viewer)
    }
    for (const { id } of completed.slice(KEEP_RECENT)) {
      if (this.signal.aborted) return
      if (keep.has(id) || [...this.previews.values()].some((p) => p.revision === id)) continue
      await rm(path.join(directory, id), { recursive: true, force: true })
      this.syncing.delete(id)
    }
  }

  ensureBuild() {
    this.watching = true
    this.updateWatcher()
    if (this.status === 'idle' && !this.pending && this.settings.autoCompile !== false) this.schedule(0, true)
  }

  buildState() {
    return {
      status: this.status, completedStatus: this.completedStatus ?? null,
      buildNumber: this.buildNumber, durationMs: this.durationMs ?? null,
      issues: this.issues, error: this.error ?? null, logTail: this.logTail ?? '',
      stopped: Boolean(this.stopped),
      lint: this.lint ?? null
    }
  }

  close() {
    clearTimeout(this.idleTimer)
    this.controller.abort()
    clearTimeout(this.timer)
    this.watcher?.close()
    this.watcher = null
    this.watching = false
    this.syncing.clear()
    this.previews.clear()
  }

  updateSettings(settings) {
    this.settings = settings
    if (settings.autoCompile === false && this.pending?.automatic) {
      this.pending = null
      clearTimeout(this.timer)
    }
    this.updateWatcher()
  }

  updateWatcher() {
    if (this.signal.aborted || !this.watching) return
    if (this.settings.autoCompile === false) {
      this.watcher?.close()
      this.watcher = null
      this.watchError = null
      return
    }
    if (this.watcher) return
    try {
      const watcher = watch(this.workspace.path, { recursive: true }, (_event, file) => {
        if (file?.split(/[/\\]/).includes('.git')) return
        if (ignoredChange(this.settings.buildIgnore, file)) return
        this.schedule(this.settings.debounceMs ?? 300, true)
      })
      this.watcher = watcher
      watcher.on('error', (error) => {
        if (this.watcher !== watcher) return
        this.watchError = `Live rebuild stopped: ${error.message}`
        watcher.close()
        this.watcher = null
      })
      this.watchError = null
    } catch (error) {
      this.watchError = `Live rebuild stopped: ${error.message}`
    }
  }

  schedule(delay = 0, automatic = false) {
    if (this.signal.aborted || (automatic && (this.settings.autoCompile === false || this.pending?.automatic === false))) return
    this.watching = true
    this.updateWatcher()
    this.pending = { automatic, due: Date.now() + delay }
    if (!automatic) this.status = 'building'
    this.armBuild()
  }

  armBuild() {
    clearTimeout(this.timer)
    if (this.pending && !this.building && !this.signal.aborted) {
      this.timer = setTimeout(() => void this.build(), Math.max(0, this.pending.due - Date.now()))
    }
  }

  /**
   * Stops the running build and drops a scheduled one. The last PDF stays. `stopped` says a
   * running build was stopped, `cancelled` that only a scheduled one was dropped.
   */
  stopBuild() {
    const scheduled = Boolean(this.pending)
    this.pending = null
    clearTimeout(this.timer)
    const controller = this.building ? this.buildController : null
    if (controller && !controller.signal.aborted) {
      controller.abort()
      return { stopped: true, cancelled: scheduled }
    }
    if (scheduled && !this.building && this.status === 'building') this.status = this.completedStatus ?? 'idle'
    return { stopped: false, cancelled: scheduled }
  }

  /** What a build depends on besides the worktree, or null when it can read files elsewhere. */
  buildInput() {
    const { buildExternalCommand = '', buildSearchPaths = '' } = this.settings
    return buildExternalCommand.trim() || buildSearchPaths.trim() ? null : JSON.stringify(this.settings)
  }

  /** Whether the last build succeeded with these settings and the files in `source`. */
  async alreadyBuilt(source) {
    const input = this.buildInput()
    if (!this.latest || !input || input !== this.builtWith) return false
    return sameSources(source, this.latest.snapshot).catch(() => false)
  }

  /** Whether a new PDF shows a reader the same as the last one, from the same files. */
  async looksLikeLatest(revision) {
    if (!await this.alreadyBuilt(revision.snapshot)) return false
    const [before, after] = await Promise.all([this.latest, revision].map(async ({ id, pdf }) => pdfLook(await readFile(pdf), id)))
      .catch(() => [])
    return Boolean(before) && before === after
  }

  async build() {
    if (this.building || !this.pending || this.signal.aborted) return
    const { automatic } = this.pending
    this.pending = null
    this.building = true
    const controller = new AbortController()
    this.buildController = controller
    // A file event does not always mean a change: a file can be saved again as it was.
    if (automatic && (await this.alreadyBuilt(this.workspace.path) || this.signal.aborted)) {
      this.building = false
      this.buildController = null
      this.armBuild()
      return
    }
    this.status = 'building'
    const started = Date.now()
    const input = this.buildInput()
    const lint = startLint(this)
    let built = null
    try {
      const result = await buildSnapshot(
        path.join(this.directory, 'revisions'), this.workspace.path, this.root,
        AbortSignal.any([this.signal, controller.signal]), this.settings,
        // Rebuild and Compile always start from scratch, so they can settle any doubt.
        { live: true, last: automatic && this.missedReuse < MAX_MISSED_REUSE ? this.lastBuild : null }
      )
      // A build that finished before the stop arrived keeps its PDF.
      this.stopped = !result.revision && controller.signal.aborted && !this.signal.aborted
      const { issues, error, revision, durationMs, logTail } = this.stopped
        ? { ...result, issues: [], error: 'Build stopped.' }
        : result
      this.issues = issues
      this.error = error
      this.durationMs = durationMs
      this.logTail = logTail
      // A document whose files never settle, or an error that stays, would pay for the attempt on
      // every save. The first build that works after a failed one allows it again.
      if (revision && (result.reused || !automatic || this.completedStatus === 'failed')) this.missedReuse = 0
      else if (result.missedReuse) this.missedReuse += 1
      this.reused = result.reused
      if (revision && await this.looksLikeLatest(revision)) {
        // The page would open a new version, and comments would belong to an older one, for nothing.
        await rm(path.dirname(revision.snapshot), { recursive: true, force: true })
        built = this.latest
      } else if (revision) {
        await writeJson(this.revisionPath(revision.id), revision)
        await writeJson(path.join(this.directory, 'latest.json'), revision)
        this.latest = revision
        // Its files stay as long as it is the latest. A build that is removed above is never kept here.
        this.lastBuild = result.build
        // Serialize with comment and proposal mutations. Cleanup errors must
        // never turn a successful TeX build into a failed preview.
        await this.serialize(() => this.pruneRevisions()).catch((error) => {
          this.watchError = 'Could not clean up older PDF revisions: ' + error.message
        })
        built = revision
      }
      this.builtWith = built && input
      this.status = built ? 'ready' : 'failed'
    } catch (error) {
      this.stopped = controller.signal.aborted && !this.signal.aborted
      this.error = this.stopped ? 'Build stopped.' : error.message
      this.issues = []
      this.durationMs = Date.now() - started
      this.logTail = ''
      this.builtWith = null
      this.status = 'failed'
    } finally {
      this.building = false
      this.buildController = null
      this.completedStatus = this.status
      this.buildNumber += 1
      // Lint finishes in the background and never delays the build state.
      this.lintDone = lint.publish(built)
      if (this.pending?.automatic === false) this.status = 'building'
      this.armBuild()
      this.onBuilt?.()
    }
  }

  revisionPath(id) {
    if (!UUID.test(id)) throw new Error('Unknown PDF revision.')
    return path.join(this.directory, 'revisions', id, 'revision.json')
  }

  async revision(id) {
    const revision = await readJson(this.revisionPath(id), null)
    if (!revision) throw new Error('Unknown PDF revision.')
    return revision
  }

  serialize(callback) {
    this.busy++
    const result = this.mutation.then(callback).finally(() => { this.busy-- })
    this.mutation = result.catch(() => {})
    return result
  }

  syncFor(revision) {
    if (!this.syncing.has(revision.id)) {
      this.syncing.set(revision.id, createSynctex({ synctexPath: revision.synctex, rootDir: path.dirname(revision.root) }))
    }
    return this.syncing.get(revision.id)
  }

  async addComment(input) {
    const { page, rect, revision: id, quads = [] } = input
    const text = typeof input.text === 'string' ? input.text.trim().slice(0, 8000) : ''
    const body = typeof input.body === 'string' ? input.body.trim() : ''
    const validPoint = (point) => point && Number.isFinite(point.x) && Number.isFinite(point.y)
    const corners = ['upperLeft', 'upperRight', 'lowerLeft', 'lowerRight']
    if (!body || body.length > 8000 || !Number.isInteger(page) || page < 1 ||
        !rect || !['x', 'y', 'w', 'h'].every((key) => Number.isFinite(rect[key]) && rect[key] >= 0) ||
        !Array.isArray(quads) || quads.length > 64 ||
        quads.some((quad) => !quad || !corners.every((key) => validPoint(quad[key])))) {
      throw new Error('Select a PDF area and enter a comment.')
    }
    const revision = await this.revision(id)
    const first = quads[0]
    const x = first ? (first.upperLeft.x + first.lowerRight.x) / 2 : rect.x + rect.w / 2
    const y = first ? (first.upperLeft.y + first.lowerRight.y) / 2 : rect.y + rect.h / 2
    const point = await this.syncFor(revision).inverse(page, x, y).catch(() => null)
    const file = point && isInside(revision.snapshot, point.file) ? await realpath(point.file).catch(() => null) : null
    const source = file && isInside(revision.snapshot, file) ? { file: path.relative(revision.snapshot, file), line: point.line } : null
    const comment = { id: randomUUID(), revision: id, page, rect, text, body, source }
    if (quads.length) comment.quads = quads
    const comments = [...this.comments, comment]
    await writeJson(path.join(this.directory, 'comments.json'), comments)
    this.comments = comments
    return comment
  }

  async deleteComment(id) {
    const index = this.comments.findIndex((item) => item.id === id)
    if (index < 0) throw new Conflict('This comment has already been deleted.')
    const proposal = activeProposal(this)
    if (proposal?.comments.includes(id) || proposal?.delivery?.ids?.includes(id) || proposal?.queued?.includes(id)) {
      throw new Conflict('Finish the active review before deleting this comment.')
    }
    const comments = [...this.comments]
    const [comment] = comments.splice(index, 1)
    await writeJson(path.join(this.directory, 'comments.json'), comments)
    this.comments = comments

    // Undo accepts only a server-held copy, so the caller cannot supply a source path.
    const token = randomUUID()
    const duration = 30_000
    this.deletedComments.set(token, { comment, index, expires: Date.now() + duration })
    setTimeout(() => this.deletedComments.delete(token), duration).unref()
    return { token, duration }
  }

  async undoDelete(token) {
    const entry = this.deletedComments.get(token)
    if (!entry || entry.expires <= Date.now()) throw new Conflict('The undo period has ended.')
    const comments = [...this.comments]
    comments.splice(entry.index, 0, entry.comment)
    await writeJson(path.join(this.directory, 'comments.json'), comments)
    this.comments = comments
    this.deletedComments.delete(token)
  }

  async resolveComment(id, resolved) {
    if (typeof resolved !== 'boolean' || !this.comments.some((item) => item.id === id)) {
      throw new Error('Choose a comment to resolve or reopen.')
    }
    const comments = this.comments.map((item) => item.id === id ? { ...item, resolved } : item)
    await writeJson(path.join(this.directory, 'comments.json'), comments)
    this.comments = comments
  }

  async commentSource(id, destination) {
    const comment = this.comments.find((item) => item.id === id)
    if (!comment?.source) throw new Error('This comment has no SyncTeX source location.')
    const original = await this.revision(comment.revision)
    const { file, line } = comment.source
    async function readSource(directory) {
      const filename = await realpath(path.resolve(directory, file)).catch(() => null)
      if (!filename || !isInside(directory, filename)) throw new Error('The source file is no longer available.')
      return readFile(filename, 'utf8')
    }
    const [before, after] = await Promise.all([readSource(original.snapshot), readSource(destination)])
    if (before === after) return { file, line }
    const originalLine = before.split(/\r?\n/)[line - 1]?.trim()
    const lines = after.split(/\r?\n/)
    const match = lines.findIndex((text) => text.trim() === originalLine)
    if (!originalLine || match < 0 || lines.findLastIndex((text) => text.trim() === originalLine) !== match) {
      throw new Error('The original source line could not be uniquely matched. Open the original PDF to review the comment.')
    }
    return { file, line: match + 1 }
  }

  async locateComment(id) {
    const revision = this.latest
    if (!revision) throw new Error('Compile the current document first.')
    const source = await this.commentSource(id, revision.snapshot)
    const point = await this.syncFor(revision).forward(path.join(revision.snapshot, source.file), source.line)
    if (!point || point.line !== source.line || !point.boxes.length) {
      throw new Error('SyncTeX did not find the source line in the latest PDF.')
    }
    return { revision: revision.id, ...point, source }
  }

  async state() {
    return {
      root: this.root, workspace: this.workspace.name, ...this.buildState(), watchError: this.watchError,
      autoCompile: this.settings.autoCompile !== false,
      latest: this.latest?.id, comments: this.comments,
      activeProposal: activeProposal(this)?.id, newCommentIds: newCommentIds(this),
      proposals: [...this.proposals.values()].map(publicProposal)
    }
  }
}
