import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { promises as fs } from 'node:fs'
import { networkInterfaces } from 'node:os'
import { join } from 'node:path'
import { timingSafeEqual, createHash } from 'node:crypto'
import { SYNC_DIR_NAME } from '../../core/sync/transport'
import { HUB_USERNAME } from '../../shared/syncLink'

/**
 * This computer as the home sync point for the user's other devices (`core/sync/pairing.ts`):
 * a small WebDAV server over the sync folder, on the local network, so a phone that scanned the
 * link code syncs through the computer with no cloud drive and no account. It speaks exactly
 * the subset `core/sync/webdav.ts` uses – PROPFIND (Depth 0 / 1), GET with ETags, PUT,
 * MOVE (within the folder), DELETE, MKCOL – and nothing else.
 *
 * The folder holds only AES-GCM ciphertext; the token (Basic auth, user `zenium`) keeps other
 * devices on the network from listing, overwriting or deleting it. Only `/` and
 * `/zenium-sync/<name>` exist, names in the sync engine's alphabet: no path reaches outside the
 * folder. Bodies are capped (`MAX_BODY`).
 */

const MAX_BODY = 16 * 1024 * 1024
const NAME = /^[A-Za-z0-9._-]{1,240}$/

export interface HubOptions {
  /** The folder whose `zenium-sync` directory is served (the folder transport's root). */
  root: string
  token: string
  /** The port to ask for; 0 or a busy port falls back to any free one. */
  port: number
  /** Bind address; the whole network by default. Tests pass 127.0.0.1. */
  host?: string
}

export interface HubRunning {
  port: number
  stop(): Promise<void>
}

export async function startHub(options: HubOptions): Promise<HubRunning> {
  const expected = Buffer.from(
    `Basic ${Buffer.from(`${HUB_USERNAME}:${options.token}`).toString('base64')}`
  )
  const dir = join(options.root, SYNC_DIR_NAME)
  const server = createServer((req, res) => {
    void handle(req, res, dir, expected).catch(() => {
      if (!res.headersSent) res.writeHead(500)
      res.end()
    })
  })
  server.requestTimeout = 30_000
  server.headersTimeout = 15_000
  const port = await listen(server, options.port, options.host ?? '0.0.0.0').catch((error) => {
    if (options.port === 0) throw error
    return listen(server, 0, options.host ?? '0.0.0.0')
  })
  return {
    port,
    stop: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve())
        server.closeAllConnections?.()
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

/** This computer's IPv4 addresses on its networks (`hubUrls` ranks and filters them). */
export function localAddresses(): string[] {
  const out: string[] = []
  for (const list of Object.values(networkInterfaces())) {
    for (const entry of list ?? []) {
      if (entry.family === 'IPv4' && !entry.internal) out.push(entry.address)
    }
  }
  return out
}

function authorized(req: IncomingMessage, expected: Buffer): boolean {
  const given = Buffer.from(req.headers.authorization ?? '')
  return given.length === expected.length && timingSafeEqual(given, expected)
}

/** `/`, `/zenium-sync/` or `/zenium-sync/<name>`; null for anything else. */
function route(
  url: string | undefined
): { kind: 'root' } | { kind: 'dir' } | { kind: 'doc'; name: string } | null {
  let path: string
  try {
    path = decodeURIComponent(new URL(url ?? '/', 'http://hub').pathname)
  } catch {
    return null
  }
  if (path === '/' || path === '') return { kind: 'root' }
  const parts = path.split('/').filter(Boolean)
  if (parts[0] !== SYNC_DIR_NAME) return null
  if (parts.length === 1) return { kind: 'dir' }
  if (parts.length === 2 && NAME.test(parts[1]!) && parts[1] !== '.' && parts[1] !== '..')
    return { kind: 'doc', name: parts[1]! }
  return null
}

async function handle(
  req: IncomingMessage,
  res: ServerResponse,
  dir: string,
  expected: Buffer
): Promise<void> {
  if (!authorized(req, expected)) {
    await drain(req)
    res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="Zenium"' })
    res.end()
    return
  }
  const target = route(req.url)
  const method = (req.method ?? 'GET').toUpperCase()
  if (!target) {
    await drain(req)
    return end(res, 404)
  }
  switch (method) {
    case 'PROPFIND': {
      await drain(req)
      const depth = req.headers.depth === '0' ? 0 : 1
      if (target.kind === 'root') {
        return multistatus(res, [collection('/')])
      }
      if (target.kind === 'dir') {
        if (!(await isDir(dir))) return end(res, 404)
        const entries = [collection(`/${SYNC_DIR_NAME}/`)]
        if (depth === 1) {
          for (const name of await fs.readdir(dir)) {
            if (!NAME.test(name)) continue
            const stat = await fs.stat(join(dir, name)).catch(() => null)
            if (stat?.isFile()) entries.push(file(name, stat.size, stat.mtimeMs))
          }
        }
        return multistatus(res, entries)
      }
      const stat = await fs.stat(join(dir, target.name)).catch(() => null)
      if (!stat?.isFile()) return end(res, 404)
      return multistatus(res, [file(target.name, stat.size, stat.mtimeMs)])
    }
    case 'MKCOL': {
      await drain(req)
      if (target.kind !== 'dir') return end(res, target.kind === 'root' ? 405 : 409)
      if (await isDir(dir)) return end(res, 405)
      await fs.mkdir(dir, { recursive: true })
      return end(res, 201)
    }
    case 'GET':
    case 'HEAD': {
      await drain(req)
      if (target.kind !== 'doc') return end(res, target.kind === 'root' ? 200 : 405)
      const path = join(dir, target.name)
      const stat = await fs.stat(path).catch(() => null)
      if (!stat?.isFile()) return end(res, 404)
      const tag = etag(stat.size, stat.mtimeMs)
      if (req.headers['if-none-match'] === tag) {
        res.writeHead(304, { ETag: tag })
        res.end()
        return
      }
      const body = await fs.readFile(path)
      res.writeHead(200, {
        ETag: tag,
        'Content-Type': 'application/octet-stream',
        'Content-Length': String(body.length),
        'Cache-Control': 'no-store'
      })
      res.end(method === 'HEAD' ? undefined : body)
      return
    }
    case 'PUT': {
      if (target.kind !== 'doc') {
        await drain(req)
        return end(res, 405)
      }
      if (!(await isDir(dir))) {
        await drain(req)
        return end(res, 409)
      }
      const body = await readBody(req)
      if (!body) return end(res, 413)
      const path = join(dir, target.name)
      const ifMatch = req.headers['if-match']
      if (ifMatch) {
        const stat = await fs.stat(path).catch(() => null)
        if (!stat || etag(stat.size, stat.mtimeMs) !== ifMatch) return end(res, 412)
      }
      const existed = await fs.stat(path).then(
        () => true,
        () => false
      )
      const tmp = `${path}.hub-${process.pid}-${Math.random().toString(36).slice(2, 8)}`
      await fs.writeFile(tmp, body)
      await fs.rename(tmp, path)
      const stat = await fs.stat(path)
      res.writeHead(existed ? 204 : 201, { ETag: etag(stat.size, stat.mtimeMs) })
      res.end()
      return
    }
    case 'MOVE': {
      await drain(req)
      if (target.kind !== 'doc') return end(res, 403)
      const destination = route(destinationPath(req.headers.destination))
      if (!destination || destination.kind !== 'doc') return end(res, 403)
      const from = join(dir, target.name)
      if (
        !(await fs.stat(from).then(
          (s) => s.isFile(),
          () => false
        ))
      )
        return end(res, 404)
      const to = join(dir, destination.name)
      const existed = await fs.stat(to).then(
        () => true,
        () => false
      )
      if (existed && String(req.headers.overwrite ?? 'T').toUpperCase() === 'F')
        return end(res, 412)
      await fs.rename(from, to)
      return end(res, existed ? 204 : 201)
    }
    case 'DELETE': {
      await drain(req)
      if (target.kind === 'root') return end(res, 403)
      if (target.kind === 'dir') {
        if (!(await isDir(dir))) return end(res, 404)
        await fs.rm(dir, { recursive: true, force: true })
        return end(res, 204)
      }
      const path = join(dir, target.name)
      if (
        !(await fs.stat(path).then(
          () => true,
          () => false
        ))
      )
        return end(res, 404)
      await fs.rm(path, { force: true })
      return end(res, 204)
    }
    case 'OPTIONS':
      await drain(req)
      res.writeHead(200, {
        DAV: '1',
        Allow: 'OPTIONS, PROPFIND, GET, HEAD, PUT, MOVE, DELETE, MKCOL'
      })
      res.end()
      return
    default:
      await drain(req)
      return end(res, 405)
  }
}

function destinationPath(header: string | string[] | undefined): string | undefined {
  const value = Array.isArray(header) ? header[0] : header
  if (!value) return undefined
  try {
    return new URL(value, 'http://hub').pathname
  } catch {
    return undefined
  }
}

function end(res: ServerResponse, status: number): void {
  res.writeHead(status)
  res.end()
}

async function isDir(path: string): Promise<boolean> {
  return fs.stat(path).then(
    (s) => s.isDirectory(),
    () => false
  )
}

function etag(size: number, mtimeMs: number): string {
  return `"${createHash('sha1').update(`${size}:${mtimeMs}`).digest('hex').slice(0, 20)}"`
}

function collection(href: string): string {
  return (
    `<d:response><d:href>${href}</d:href><d:propstat><d:prop>` +
    `<d:resourcetype><d:collection/></d:resourcetype>` +
    `</d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`
  )
}

function file(name: string, size: number, mtimeMs: number): string {
  return (
    `<d:response><d:href>/${SYNC_DIR_NAME}/${encodeURIComponent(name)}</d:href><d:propstat><d:prop>` +
    `<d:resourcetype/><d:getetag>${etag(size, mtimeMs).replace(/"/g, '&quot;')}</d:getetag>` +
    `<d:getcontentlength>${size}</d:getcontentlength>` +
    `<d:getlastmodified>${new Date(mtimeMs).toUTCString()}</d:getlastmodified>` +
    `</d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`
  )
}

function multistatus(res: ServerResponse, responses: string[]): void {
  const body =
    '<?xml version="1.0" encoding="utf-8"?><d:multistatus xmlns:d="DAV:">' +
    responses.join('') +
    '</d:multistatus>'
  res.writeHead(207, {
    'Content-Type': 'application/xml; charset=utf-8',
    'Content-Length': String(Buffer.byteLength(body))
  })
  res.end(body)
}

/** The request body, or null past `MAX_BODY` (the rest is drained, not kept). */
async function readBody(req: IncomingMessage): Promise<Buffer | null> {
  const chunks: Buffer[] = []
  let size = 0
  let over = false
  for await (const chunk of req) {
    size += (chunk as Buffer).length
    if (size > MAX_BODY) over = true
    if (!over) chunks.push(chunk as Buffer)
  }
  return over ? null : Buffer.concat(chunks)
}

async function drain(req: IncomingMessage): Promise<void> {
  if (req.readableEnded) return
  let size = 0
  for await (const chunk of req) {
    size += (chunk as Buffer).length
    if (size > MAX_BODY) break
  }
}
