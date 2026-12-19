import { randomBytes } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { createServer } from 'node:http'
import { pipeline } from 'node:stream/promises'
import { acceptProposal, activeProposal, cleanupProposal, collectProposal, Conflict, discardProposal, discussProposal, reconcileAcceptance, startProposal } from './proposals.mjs'
import { reviewWorktrees } from './review-worktree.mjs'

const assets = new Map([
  ['', ['index.html', 'text/html; charset=utf-8']],
  ['embedpdf-review', ['embedpdf-review.html', 'text/html; charset=utf-8']],
  ['embedpdf-review.js', ['embedpdf-review.js', 'text/javascript; charset=utf-8']],
  ['embedpdf-review.css', ['embedpdf-review.css', 'text/css; charset=utf-8']],
  ['review.js', ['review.js', 'text/javascript; charset=utf-8']],
  ['viewer.js', ['viewer.js', 'text/javascript; charset=utf-8']],
  ['style.css', ['style.css', 'text/css; charset=utf-8']],
  ...['pdf.min.mjs', 'pdf.worker.min.mjs'].map((name) => [
    'vendor/pdfjs/' + name, ['vendor/pdfjs/' + name, 'text/javascript; charset=utf-8']
  ])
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

async function body(request) {
  const chunks = []
  let size = 0
  for await (const chunk of request) {
    size += chunk.length
    if (size > 32 * 1024) throw new Error('The request is too large.')
    chunks.push(chunk)
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

export async function startServer(host, { openSource, review = reviewWorktrees() } = {}) {
  const sessions = new Map()
  let origin
  const server = createServer({ requestTimeout: 15_000, headersTimeout: 10_000 }, (request, response) => {
    response.setHeader('Cache-Control', 'no-store')
    response.setHeader('Referrer-Policy', 'no-referrer')
    response.setHeader('X-Content-Type-Options', 'nosniff')
    response.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
    const embedPdf = /^\/[^/]+\/(embedpdf-review(?:\?|$)|embedpdf-sdk\/)/.test(request.url)
    const scripts = embedPdf ? "script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; " : ''
    response.setHeader('Content-Security-Policy', `default-src 'self'; ${scripts}style-src 'self' 'unsafe-inline'; font-src 'self' blob: data:; img-src 'self' blob: data:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'`)
    void handle(request, response).catch((error) => {
      if (response.headersSent || response.destroyed) return
      json(response, error instanceof Conflict ? 409 : 400, { error: error.message })
    })
  })

  async function handle(request, response) {
    if (request.headers.host !== new URL(origin).host) return json(response, 404, { error: 'Review session unavailable.' })
    const [, key, ...parts] = new URL(request.url, origin).pathname.split('/')
    const session = sessions.get(key)
    if (!session) return json(response, 404, { error: 'Review session unavailable.' })
    const route = parts.join('/')
    if (request.method === 'GET') {
      if (route === '' || route === 'embedpdf-review') session.ensureBuild()
      const asset = assets.get(route)
      if (asset) return sendFile(response, new URL('../browser/' + asset[0], import.meta.url), asset[1])
      const sdk = /^embedpdf-sdk\/((?:[\w-]+\/)*[\w.-]+\.(js|wasm|json))$/.exec(route)
      if (sdk) {
        const file = new URL('../node_modules/@embedpdf/viewer/dist/' + sdk[1], import.meta.url)
        if (!(await stat(file).catch(() => null))?.isFile()) {
          return json(response, 404, { error: 'EmbedPDF asset unavailable. Run npm ci in the plugin folder.' })
        }
        return sendFile(response, file, sdkTypes[sdk[2]])
      }
      if (route === 'state') return json(response, 200, await session.state())
      if (route === 'review-agents') return json(response, 200, await review.list(session.workspace))
      if (parts[0] === 'pdf' && parts.length === 2) {
        return sendFile(response, (await session.revision(parts[1])).pdf, 'application/pdf')
      }
      if (parts[0] === 'proposal-pdf' && parts.length === 3) {
        const proposal = session.proposals.get(parts[1])
        const capture = proposal?.captures?.find((item) => item.capture.id === parts[2])?.capture ?? proposal?.capture
        if (capture?.id === parts[2]) return sendFile(response, capture.pdf, 'application/pdf')
      }
      if (parts[0] === 'proposal-patch' && parts.length === 3) {
        const proposal = session.proposals.get(parts[1])
        const frozen = proposal?.captures?.find((item) => item.capture.id === parts[2]) ?? proposal
        if (frozen?.capture?.id === parts[2]) {
          response.setHeader('Content-Disposition', 'attachment; filename="proposal.patch"')
          return sendFile(response, frozen.patch, 'application/octet-stream')
        }
      }
      return json(response, 404, { error: 'Unknown review resource.' })
    }
    if (request.method !== 'POST' || request.headers.origin !== origin ||
        request.headers['content-type'] !== 'application/json') {
      return json(response, 403, { error: 'Request refused.' })
    }
    const input = await body(request)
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
      } else if (route === 'send') {
        const selected = Array.isArray(input.ids) ? new Set(input.ids) : new Set()
        const comments = session.comments.filter(({ id }) => selected.has(id))
        if (!comments.length || comments.length > 20 || new Set(comments.map(({ revision }) => revision)).size !== 1) {
          throw new Error('Select up to 20 comments from one PDF revision.')
        }
        const agent = input.agent ?? activeProposal(session)?.agent
        if (typeof agent !== 'string' || !/^[a-z][a-z0-9-]{0,40}$/.test(agent)) {
          throw new Error('Enter an Orca agent name.')
        }
        const proposal = await startProposal(session, comments, agent, review)
        return json(response, 200, { ok: true, id: proposal.id, status: proposal.status })
      } else if (['collect', 'accept', 'discard', 'discuss', 'cleanup', 'recheck-acceptance'].includes(route)) {
        const proposal = session.proposals.get(input.id)
        if (!proposal) throw new Error('Unknown proposal.')
        if (route === 'collect') await collectProposal(session, proposal, review)
        else if (route === 'accept') await acceptProposal(session, proposal, input.capture, review)
        else if (route === 'discard') await discardProposal(session, proposal, review)
        else if (route === 'cleanup') await cleanupProposal(session, proposal, review, { confirmAbsent: input.confirmAbsent === true })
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
      sessions.set(key, session)
      return `${origin}/${key}/`
    },
    close() {
      server.close()
      server.closeAllConnections()
    }
  }
}
