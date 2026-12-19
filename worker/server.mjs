import { randomBytes } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { createServer } from 'node:http'
import { pipeline } from 'node:stream/promises'
import { acceptProposal, collectProposal, Conflict, startProposal } from './proposals.mjs'

const assets = new Map([
  ['', ['index.html', 'text/html; charset=utf-8']],
  ['review.js', ['review.js', 'text/javascript; charset=utf-8']],
  ['viewer.js', ['viewer.js', 'text/javascript; charset=utf-8']],
  ['style.css', ['style.css', 'text/css; charset=utf-8']],
  ...['pdf.min.mjs', 'pdf.worker.min.mjs'].map((name) => [
    'vendor/pdfjs/' + name, ['vendor/pdfjs/' + name, 'text/javascript; charset=utf-8']
  ])
])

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

export async function startServer(host) {
  const sessions = new Map()
  let origin
  const server = createServer({ requestTimeout: 15_000, headersTimeout: 10_000 }, (request, response) => {
    response.setHeader('Cache-Control', 'no-store')
    response.setHeader('Referrer-Policy', 'no-referrer')
    response.setHeader('X-Content-Type-Options', 'nosniff')
    response.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
    response.setHeader('Content-Security-Policy', "default-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self' blob: data:; img-src 'self' blob: data:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")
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
      if (route === '') session.ensureBuild()
      const asset = assets.get(route)
      if (asset) return sendFile(response, new URL('../browser/' + asset[0], import.meta.url), asset[1])
      if (route === 'state') return json(response, 200, await session.state())
      if (parts[0] === 'pdf' && parts.length === 2) {
        return sendFile(response, (await session.revision(parts[1])).pdf, 'application/pdf')
      }
      if (parts[0] === 'proposal-pdf' && parts.length === 3) {
        const capture = session.proposals.get(parts[1])?.capture
        if (capture?.id === parts[2]) return sendFile(response, capture.pdf, 'application/pdf')
      }
      if (parts[0] === 'proposal-patch' && parts.length === 3) {
        const proposal = session.proposals.get(parts[1])
        if (proposal?.capture?.id === parts[2]) {
          response.setHeader('Content-Disposition', 'attachment; filename="proposal.patch"')
          return sendFile(response, proposal.patch, 'application/octet-stream')
        }
      }
      return json(response, 404, { error: 'Unknown review resource.' })
    }
    if (request.method !== 'POST' || request.headers.origin !== origin ||
        request.headers['content-type'] !== 'application/json') {
      return json(response, 403, { error: 'Request refused.' })
    }
    const input = await body(request)
    await session.serialize(async () => {
      if (route === 'rebuild') {
        session.schedule(0)
      } else if (route === 'comment') {
        await session.addComment(input)
      } else if (route === 'send') {
        const selected = Array.isArray(input.ids) ? new Set(input.ids) : new Set()
        const comments = session.comments.filter(({ id }) => selected.has(id))
        if (!comments.length || comments.length > 20 || new Set(comments.map(({ revision }) => revision)).size !== 1) {
          throw new Error('Select up to 20 comments from one PDF revision.')
        }
        if (typeof input.agent !== 'string' || !/^[a-z][a-z0-9-]{0,40}$/.test(input.agent)) {
          throw new Error('Enter an Orca agent name.')
        }
        const proposal = await startProposal(session, comments, input.agent, host)
        session.proposals.set(proposal.id, proposal)
      } else if (route === 'collect' || route === 'accept') {
        const proposal = session.proposals.get(input.id)
        if (!proposal) throw new Error('Unknown proposal.')
        if (route === 'collect') await collectProposal(session, proposal)
        else await acceptProposal(session, proposal, input.capture)
      } else {
        throw new Error('Unknown review action.')
      }
    })
    json(response, 200, { ok: true })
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
