import { randomUUID } from 'node:crypto'
import { watch } from 'node:fs'
import { mkdir, readdir, readFile, realpath } from 'node:fs/promises'
import path from 'node:path'
import { buildSnapshot } from './build.mjs'
import { loadDiagnosis } from './diagnose.mjs'
import { isInside, readJson, writeJson } from './files.mjs'
import { activeProposal, loadProposal, publicProposal, reconcileAcceptance } from './proposals.mjs'
import { createSynctex } from './synctex.mjs'

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/

export class Session {
  controller = new AbortController()
  status = 'idle'
  buildNumber = 0
  latest = null
  issues = []
  comments = []
  proposals = new Map()
  syncing = new Map()
  mutation = Promise.resolve()
  pending = null
  building = false
  watching = false

  constructor({ workspace, root, directory, settings = {} }) {
    Object.assign(this, { workspace, root, directory, settings })
  }

  get signal() { return this.controller.signal }

  async open({ build = true } = {}) {
    await mkdir(this.directory, { recursive: true, mode: 0o700 })
    this.comments = await readJson(path.join(this.directory, 'comments.json'), [])
    this.latest = await readJson(path.join(this.directory, 'latest.json'), null)
    this.diagnosis = await loadDiagnosis(this)
    const proposalFolder = path.join(this.directory, 'proposals')
    for (const id of await readdir(proposalFolder).catch(() => [])) {
      if (!UUID.test(id)) continue
      const proposal = await loadProposal(path.join(proposalFolder, id))
      if (proposal) {
        await reconcileAcceptance(this, proposal)
        this.proposals.set(id, proposal)
      }
    }
    if (build) this.ensureBuild()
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
      issues: this.issues, error: this.error ?? null, logTail: this.logTail ?? ''
    }
  }

  close() {
    this.controller.abort()
    clearTimeout(this.timer)
    this.watcher?.close()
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

  async build() {
    if (this.building || !this.pending || this.signal.aborted) return
    this.pending = null
    this.building = true
    this.status = 'building'
    const started = Date.now()
    try {
      const { issues, error, revision, durationMs, logTail } = await buildSnapshot(
        path.join(this.directory, 'revisions'), this.workspace.path, this.root, this.signal, this.settings
      )
      this.issues = issues
      this.error = error
      this.durationMs = durationMs
      this.logTail = logTail
      if (revision) {
        await writeJson(this.revisionPath(revision.id), revision)
        await writeJson(path.join(this.directory, 'latest.json'), revision)
        this.latest = revision
      }
      this.status = revision ? 'ready' : 'failed'
    } catch (error) {
      this.error = error.message
      this.issues = []
      this.durationMs = Date.now() - started
      this.logTail = ''
      this.status = 'failed'
    } finally {
      this.building = false
      this.completedStatus = this.status
      this.buildNumber += 1
      if (this.pending?.automatic === false) this.status = 'building'
      this.armBuild()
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
    const result = this.mutation.then(callback)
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
      activeProposal: activeProposal(this)?.id,
      proposals: await Promise.all([...this.proposals.values()].map(publicProposal))
    }
  }
}
