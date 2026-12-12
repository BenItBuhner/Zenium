import { createServer, type IncomingMessage, type Server } from 'node:http'
import { MAX_PAIR_BODY, PAIR_PATH, PAIR_PORT, type PairResponse } from '../../core/sync/pairing'

/**
 * The pairing door's HTTP side (`core/sync/pairing.ts` holds the logic): a tiny server that
 * runs only while the user has "Add a nearby device" open, answers `POST /zenium-pair/<call>`
 * and nothing else, reads at most `MAX_PAIR_BODY` bytes, and closes with the door.
 */

export type PairHandler = (call: string, body: string) => Promise<PairResponse>

export interface PairServer {
  port: number
  stop(): Promise<void>
}

const CALL = /^[a-z]{1,16}$/

/**
 * Whether a request may be from a joining device rather than a web page. Zenium's joiners (the
 * core's `joinDoor` over the host's own HTTP) always POST `application/json` to an address:
 * - a page on another site cannot: that content type needs a CORS preflight, which this server
 *   never answers, so the browser never sends the call (and `no-cors` cannot set it);
 * - a page that rebinds its own name to this computer's address (DNS rebinding) is same-origin
 *   to itself, but its requests carry its name in `Host`: only an address, `localhost` or a
 *   `.local` name is taken.
 * A web page therefore cannot use the door, nor spend its attempts.
 */
export function fromJoiner(req: Pick<IncomingMessage, 'method' | 'headers'>): boolean {
  if (req.method !== 'POST') return false
  const type = String(req.headers['content-type'] ?? '')
    .split(';')[0]!
    .trim()
    .toLowerCase()
  if (type !== 'application/json') return false
  return hostIsAddress(String(req.headers.host ?? ''))
}

/** A `Host` header naming an IP address, `localhost` or an mDNS `.local` name (port allowed). */
export function hostIsAddress(host: string): boolean {
  const h = host.trim().toLowerCase()
  if (!h) return false
  if (/^\[[0-9a-f:.]+\](:\d{1,5})?$/.test(h)) return true
  const name = h.replace(/:\d{1,5}$/, '')
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(name)) return true
  return name === 'localhost' || /^[a-z0-9-]+(\.[a-z0-9-]+)*\.local\.?$/.test(name)
}

function readBody(req: IncomingMessage): Promise<string | null> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = []
    let size = 0
    req.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > MAX_PAIR_BODY) {
        resolve(null)
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', () => resolve(null))
  })
}

export async function startPairServer(
  handler: PairHandler,
  options: { port?: number; host?: string } = {}
): Promise<PairServer> {
  const server = createServer((req, res) => {
    const reply = (status: number, body: string): void => {
      if (res.headersSent) return
      res.writeHead(status, {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff'
      })
      res.end(body)
    }
    let path: string
    try {
      path = new URL(req.url ?? '/', 'http://door').pathname
    } catch {
      reply(404, '{}')
      return
    }
    if (!path.startsWith(PAIR_PATH)) {
      reply(404, '{}')
      return
    }
    if (!fromJoiner(req)) {
      reply(403, '{"error":"forbidden"}')
      return
    }
    const call = path.slice(PAIR_PATH.length)
    if (!CALL.test(call)) {
      reply(404, '{}')
      return
    }
    void readBody(req).then(async (body) => {
      if (body === null) {
        reply(413, '{"error":"too-large"}')
        return
      }
      try {
        const answer = await handler(call, body)
        reply(answer.status, answer.body)
      } catch {
        reply(500, '{}')
      }
    })
  })
  server.requestTimeout = 15_000
  server.headersTimeout = 10_000
  server.maxHeadersCount = 40
  const host = options.host ?? '0.0.0.0'
  const wanted = options.port ?? PAIR_PORT
  const port = await listen(server, wanted, host).catch((error) => {
    if (wanted === 0) throw error
    return listen(server, 0, host)
  })
  return {
    port,
    // Graceful: the answer in flight (the sealed link code itself, the moment the door closes)
    // is still delivered; anything left after a moment is cut.
    stop: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve())
        server.closeIdleConnections?.()
        setTimeout(() => server.closeAllConnections?.(), 1_000).unref?.()
      })
  }
}

function listen(server: Server, port: number, host: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const onError = (error: Error): void => {
      server.off('listening', onListening)
      reject(error)
    }
    const onListening = (): void => {
      server.off('error', onError)
      const address = server.address()
      resolve(typeof address === 'object' && address ? address.port : port)
    }
    server.once('error', onError)
    server.once('listening', onListening)
    server.listen(port, host)
  })
}
