import { randomBytes } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { createServer } from 'node:http'
import { pipeline } from 'node:stream/promises'
import { acceptProposal, activeProposal, askUnanswered, advanceReview, cleanupProposal, collectProposal, Conflict, newCommentIds, queueComments, discardProposal, discussProposal, frozenProposal, reconcileAcceptance, startProposal } from './proposals.mjs'
import { inlinePreview } from './build.mjs'
import { proposalComparison } from './proposal-comparison.mjs'
import { reviewWorktrees } from './review-worktree.mjs'
import { inverseSync, pdfState } from './pdf-synctex.mjs'

const assets = new Map([
  ['embedpdf-review', ['embedpdf-review.html', 'text/html; charset=utf-8']],
  ['embedpdf-review.js', ['embedpdf-review.js', 'text/javascript; charset=utf-8']],
  ['embedpdf-review.css', ['embedpdf-review.css', 'text/css; charset=utf-8']],
  ['compare-pdfs', ['compare-pdfs.html', 'text/html; charset=utf-8']],
  ['compare-pdfs.js', ['compare-pdfs.js', 'text/javascript; charset=utf-8']],
  ['compare-pdfs.css', ['compare-pdfs.css', 'text/css; charset=utf-8']],
  ['held-view.js', ['held-view.js', 'text/javascript; charset=utf-8']],
  ['pdf-synctex.js', ['pdf-synctex.js', 'text/javascript; charset=utf-8']],
  ['pdf-view.js', ['pdf-view.js', 'text/javascript; charset=utf-8']]
])
const sdkTypes = { js: 'text/javascript; charset=utf-8', wasm: 'application/wasm', json: 'application/json' }

function json(response, status, data) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
  response.end(JSON.stringify(data))
}

async function sendFile(response, file, mime) {
  const { size } = await stat(file)
  response.writeHead(200, { 'Content-Type': mime, 'Content-Length': size })
  await pipeline(createReadStream(file), response)
}

async function body(request, extraBytes = 0) {
  const chunks = []
  let size = 0
  for await (const chunk of request) {
    size += chunk.length
    if (size > 32 * 1024 + extraBytes) throw new Error('The request is too large.')
    chunks.push(chunk)
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

export async function startServer(host, { openSource, review = reviewWorktrees() } = {}) {
  const sessions = new Map()
  const progress = new WeakSet()
  let origin
  const server = createServer({ requestTimeout: 15_000, headersTimeout: 10_000 }, (request, response) => {
    response.setHeader('Cache-Control', 'no-store')
    response.setHeader('Referrer-Policy', 'no-referrer')
    response.setHeader('X-Content-Type-Options', 'nosniff')
    response.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
    const embedPdf = /^\/[^/]+\/(?:(?:embedpdf-review|compare-pdfs)?(?:\?|$)|embedpdf-sdk\/)/.test(request.url)
    const scripts = embedPdf ? "script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; " : ''
    response.setHeader('Content-Security-Policy', `default-src 'self'; ${scripts}style-src 'self' 'unsafe-inline'; font-src 'self' blob: data:; img-src 'self' blob: data:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'`)
    void handle(request, response).catch((error) => {
      if (response.headersSent || response.destroyed) return
      json(response, error instanceof Conflict ? 409 : 400, { error: error.message })
    })
  })

  async function handle(request, response) {
    if (request.headers.host !== new URL(origin).host) return json(response, 404, { error: 'Review session unavailable.' })
    const { pathname, searchParams } = new URL(request.url, origin)
    const [, key, ...parts] = pathname.split('/')
    const load = sessions.get(key)
    const session = await load?.()
    if (!session) return json(response, 404, { error: 'Review session unavailable.' })
    session.touch()
    session.busy++
    try {
      return await serve(request, response, session, parts, searchParams)
    } finally {
      session.busy--
    }
  }

  async function serve(request, response, session, parts, searchParams) {
    const route = parts.join('/')
    if (request.method === 'GET') {
      // Keep existing EmbedPDF links working alongside the session root.
      const page = route || 'embedpdf-review'
      if (page === 'embedpdf-review') session.ensureBuild()
      const asset = assets.get(page)
      if (asset) return sendFile(response, new URL('../browser/' + asset[0], import.meta.url), asset[1])
      const sdk = /^embedpdf-sdk\/((?:[\w-]+\/)*[\w.-]+\.(js|wasm|json))$/.exec(route)
      if (sdk) {
        const file = new URL('../browser/vendor/embedpdf/' + sdk[1], import.meta.url)
        if (!(await stat(file).catch(() => null))?.isFile()) {
          return json(response, 404, { error: 'EmbedPDF asset unavailable.' })
        }
        return sendFile(response, file, sdkTypes[sdk[2]])
      }
      if (route === 'state') {
        session.trackPreview(searchParams.get('viewer'), searchParams.get('revision'))
        if (searchParams.has('viewer') && !session.watching) session.ensureBuild()
        return json(response, 200, { ...await session.state(), ...pdfState(session) })
      }
      if (route === 'review-agents') return json(response, 200, await review.list(session.workspace))
      if (parts[0] === 'pdf' && parts.length === 2) {
        return sendFile(response, (await session.revision(parts[1])).pdf, 'application/pdf')
      }
      const [kind, proposalId, captureId, file, hunk] = parts
      if (['proposal-inline', 'proposal-pdf', 'proposal-patch', 'proposal-comparison'].includes(kind)) {
        const proposal = session.proposals.get(proposalId)
        const frozen = frozenProposal(proposal, captureId)
        if (!frozen) return json(response, 404, { error: 'This proposal revision is unavailable.' })
        if (kind === 'proposal-inline' && parts.length === 3) {
          return sendFile(response, await inlinePreview(session, proposal, frozen.capture), 'application/pdf')
        }
        if (kind === 'proposal-pdf' && parts.length === 3) return sendFile(response, frozen.capture.pdf, 'application/pdf')
        if (kind === 'proposal-patch' && parts.length === 3) {
          response.setHeader('Content-Disposition', 'attachment; filename="proposal.patch"')
          return sendFile(response, frozen.patch, 'application/octet-stream')
        }
        if (kind === 'proposal-comparison') {
          if (parts.length === 3) return json(response, 200, await proposalComparison(session, proposal, frozen))
          if (parts.length === 5 && /^\d+$/.test(file) && /^\d+$/.test(hunk)) {
            const change = await proposalComparison(session, proposal, frozen, { file: Number(file), hunk: Number(hunk) })
            if (change) return json(response, 200, change)
          }
        }
      }
      return json(response, 404, { error: 'Unknown review resource.' })
    }
    if (request.method !== 'POST' || request.headers.origin !== origin ||
        request.headers['content-type'] !== 'application/json') {
      return json(response, 403, { error: 'Request refused.' })
    }
    // Allow a serialized UUID per saved comment without raising other routes' limits.
    const input = await body(request, route === 'send' ? session.comments.length * 40 : 0)
    if (route === 'review-progress') {
      if (!progress.has(session)) {
        progress.add(session)
        void session.serialize(() => advanceReview(session, review))
          .catch(() => {})
          .finally(() => progress.delete(session))
      }
      return json(response, 202, { ok: true })
    }
    if (route === 'synctex-inverse' && openSource) return json(response, 200, await inverseSync(session, input, openSource))
    if (route === 'comment-location') return json(response, 200, await session.locateComment(input.id))
    if (route === 'comment-source' && openSource) {
      const source = await session.commentSource(input.id, session.workspace.path)
      return json(response, 200, { ...await openSource(session.workspace, source), source })
    }
    await session.serialize(async () => {
      if (route === 'rebuild') {
        session.schedule(0)
      } else if (route === 'comment') {
        json(response, 200, { ok: true, comment: await session.addComment(input) })
      } else if (route === 'delete-comment') {
        return json(response, 200, await session.deleteComment(input.id))
      } else if (route === 'undo-delete') {
        await session.undoDelete(input.token)
      } else if (route === 'resolve-comment') {
        await session.resolveComment(input.id, input.resolved)
      } else if (route === 'thread-reply') {
        const proposal = activeProposal(session)
        const comment = session.comments.find((item) => item.id === input.comment)
        if (!proposal || proposal.id !== input.proposal || !['ready', 'replied'].includes(proposal.status) ||
            (proposal.capture?.id ?? null) !== input.capture || !comment || comment.resolved ||
            !proposal.comments.includes(comment.id)) {
          throw new Conflict('Refresh the review and choose an open thread in the current proposal.')
        }
        const text = typeof input.body === 'string' ? input.body.trim() : ''
        if (!text || text.length > 8000) throw new Error('Enter a reply of up to 8,000 characters.')
        await startProposal(session, [comment], proposal.agent, review, text)
      } else if (route === 'send') {
        const selected = Array.isArray(input.ids) ? new Set(input.ids) : new Set()
        const comments = session.comments.filter(({ id }) => selected.has(id))
        if (comments.length !== selected.size) throw new Conflict('A selected comment was deleted. Check the selection again.')
        if (comments.some((item) => item.resolved)) throw new Conflict('Reopen resolved comments before sending them.')
        if (!comments.length || new Set(comments.map(({ revision }) => revision)).size !== 1) {
          throw new Error('Select comments from one PDF revision.')
        }
        const active = activeProposal(session)
        if (input.proposal !== undefined && input.proposal !== (active?.id ?? null)) {
          throw new Conflict('The active review changed. Check the comments and send again.')
        }
        if (input.newOnly) {
          const available = new Set(newCommentIds(session))
          if (comments.some(({ id }) => !available.has(id))) throw new Conflict('Some comments were already sent.')
        }
        if (active?.status === 'waiting' && input.queue && input.proposal === active.id) {
          await queueComments(active, comments)
          return json(response, 200, { ok: true, id: active.id, status: 'queued' })
        }
        const agent = input.agent ?? active?.agent
        if (typeof agent !== 'string' || !/^[a-z][a-z0-9-]{0,40}$/.test(agent)) {
          throw new Error('Enter an Orca agent name.')
        }
        const proposal = await startProposal(session, comments, agent, review)
        return json(response, 200, { ok: true, id: proposal.id, status: proposal.status })
      } else if (['collect', 'accept', 'discard', 'discuss', 'cleanup', 'recheck-acceptance', 'ask-unanswered'].includes(route)) {
        const proposal = session.proposals.get(input.id)
        if (!proposal) throw new Error('Unknown proposal.')
        if (route === 'collect') await collectProposal(session, proposal, review)
        else if (route === 'accept') await acceptProposal(session, proposal, input.capture, review)
        else if (route === 'discard') await discardProposal(session, proposal, review)
        else if (route === 'cleanup') {
          await cleanupProposal(session, proposal, review, { confirmAbsent: input.confirmAbsent === true, confirmIdle: input.confirmIdle === true })
        } else if (route === 'ask-unanswered') await askUnanswered(session, proposal, review)
        else if (route === 'recheck-acceptance') await reconcileAcceptance(session, proposal)
        else return json(response, 200, await discussProposal(session, proposal, review, host))
      } else {
        throw new Error('Unknown review action.')
      }
    })
    if (!response.headersSent) json(response, 200, { ok: true })
  }

  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  origin = `http://127.0.0.1:${server.address().port}`
  return {
    register(session) {
      const key = randomBytes(32).toString('base64url')
      sessions.set(key, typeof session === 'function' ? session : () => session)
      return `${origin}/${key}/`
    },
    close() {
      server.close()
      server.closeAllConnections()
    }
  }
}
