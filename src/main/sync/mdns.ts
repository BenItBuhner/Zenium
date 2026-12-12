import { createSocket, type RemoteInfo, type Socket } from 'node:dgram'
import { hostname } from 'node:os'
import { PAIR_SERVICE, type NearbyDoor } from '../../core/sync/pairing'

/**
 * Just enough multicast DNS (RFC 6762 / DNS-SD, RFC 6763) for the pairing door: the computer
 * announces `<name>._zenium-pair._tcp.local` while its door is open, and another computer asks
 * who offers `_zenium-pair._tcp.local`. Android's `NsdManager` finds the same announcement.
 *
 * Hand-written rather than a dependency: the door needs one service type, PTR / SRV / TXT / A
 * records and nothing else, and every byte read from the network here goes through the bounds
 * checks below. Anything unexpected in a packet is ignored, never thrown.
 */

export const MDNS_ADDRESS = '224.0.0.251'
export const MDNS_PORT = 5353
const TYPE_A = 1
const TYPE_PTR = 12
const TYPE_TXT = 16
const TYPE_SRV = 33
const TYPE_ANY = 255
const CLASS_IN = 1
const CACHE_FLUSH = 0x8000
const TTL = 120

// ---------------------------------------------------------------------------
// Encoding
// ---------------------------------------------------------------------------

function encodeName(name: string): Buffer {
  const parts: Buffer[] = []
  for (const label of name.split('.').filter(Boolean)) {
    const bytes = Buffer.from(label, 'utf8').subarray(0, 63)
    parts.push(Buffer.from([bytes.length]), bytes)
  }
  parts.push(Buffer.from([0]))
  return Buffer.concat(parts)
}

function record(name: string, type: number, cls: number, ttl: number, data: Buffer): Buffer {
  const head = Buffer.alloc(10)
  head.writeUInt16BE(type, 0)
  head.writeUInt16BE(cls, 2)
  head.writeUInt32BE(ttl, 4)
  head.writeUInt16BE(data.length, 8)
  return Buffer.concat([encodeName(name), head, data])
}

function header(id: number, flags: number, qd: number, an: number): Buffer {
  const h = Buffer.alloc(12)
  h.writeUInt16BE(id, 0)
  h.writeUInt16BE(flags, 2)
  h.writeUInt16BE(qd, 4)
  h.writeUInt16BE(an, 6)
  return h
}

/** A query for the door's service type. */
export function encodeQuery(service = PAIR_SERVICE): Buffer {
  const q = Buffer.alloc(4)
  q.writeUInt16BE(TYPE_PTR, 0)
  q.writeUInt16BE(CLASS_IN, 2)
  return Buffer.concat([header(0, 0, 1, 0), encodeName(service), q])
}

/** A DNS-safe single label for an instance or host name. */
export function safeLabel(text: string, fallback: string): string {
  const cleaned = text
    .replace(/[^\p{L}\p{N} ()_-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 50)
  return cleaned || fallback
}

export interface Announcement {
  /** The door's name (what the other device lists). */
  name: string
  port: number
  addresses: string[]
  service?: string
  /** This computer's mDNS host label. */
  host?: string
}

/** The answer to a query for the service: PTR, SRV, TXT and one A per address. */
export function encodeAnnouncement(a: Announcement, id = 0): Buffer {
  const service = a.service ?? PAIR_SERVICE
  const instance = `${safeLabel(a.name, 'Zenium')}.${service}`
  const host = `${safeLabel(a.host ?? hostname(), 'zenium').replace(/[ ()]/g, '-')}.local`
  const srv = Buffer.alloc(6)
  srv.writeUInt16BE(0, 0)
  srv.writeUInt16BE(0, 2)
  srv.writeUInt16BE(a.port, 4)
  const txt = Buffer.concat(
    [`name=${a.name.slice(0, 60)}`, 'v=1'].map((entry) => {
      const bytes = Buffer.from(entry, 'utf8').subarray(0, 255)
      return Buffer.concat([Buffer.from([bytes.length]), bytes])
    })
  )
  const answers = [
    record(service, TYPE_PTR, CLASS_IN, TTL, encodeName(instance)),
    record(instance, TYPE_SRV, CLASS_IN | CACHE_FLUSH, TTL, Buffer.concat([srv, encodeName(host)])),
    record(instance, TYPE_TXT, CLASS_IN | CACHE_FLUSH, TTL, txt),
    ...a.addresses
      .filter((ip) => /^\d{1,3}(\.\d{1,3}){3}$/.test(ip))
      .map((ip) =>
        record(host, TYPE_A, CLASS_IN | CACHE_FLUSH, TTL, Buffer.from(ip.split('.').map(Number)))
      )
  ]
  return Buffer.concat([header(id, 0x8400, 0, answers.length), ...answers])
}

// ---------------------------------------------------------------------------
// Decoding (bounds-checked; a bad packet decodes to null)
// ---------------------------------------------------------------------------

interface DnsRecord {
  name: string
  type: number
  data: Buffer
  /** Where `data` starts in the packet (names inside it point back into the packet). */
  offset: number
}

interface DnsPacket {
  id: number
  response: boolean
  questions: { name: string; type: number }[]
  answers: DnsRecord[]
}

function readName(buf: Buffer, start: number): { name: string; next: number } | null {
  const labels: string[] = []
  let at = start
  let next = -1
  for (let jumps = 0; jumps < 32;) {
    if (at >= buf.length) return null
    const len = buf[at]!
    if (len === 0) {
      if (next < 0) next = at + 1
      return { name: labels.join('.'), next }
    }
    if ((len & 0xc0) === 0xc0) {
      if (at + 1 >= buf.length) return null
      if (next < 0) next = at + 2
      at = ((len & 0x3f) << 8) | buf[at + 1]!
      jumps++
      continue
    }
    if (len > 63 || at + 1 + len > buf.length) return null
    labels.push(buf.toString('utf8', at + 1, at + 1 + len))
    if (labels.length > 64) return null
    at += 1 + len
  }
  return null
}

export function decodePacket(buf: Buffer): DnsPacket | null {
  if (buf.length < 12 || buf.length > 9000) return null
  const id = buf.readUInt16BE(0)
  const flags = buf.readUInt16BE(2)
  const qd = buf.readUInt16BE(4)
  const counts = buf.readUInt16BE(6) + buf.readUInt16BE(8) + buf.readUInt16BE(10)
  if (qd > 64 || counts > 256) return null
  let at = 12
  const questions: DnsPacket['questions'] = []
  for (let i = 0; i < qd; i++) {
    const name = readName(buf, at)
    if (!name || name.next + 4 > buf.length) return null
    questions.push({ name: name.name.toLowerCase(), type: buf.readUInt16BE(name.next) })
    at = name.next + 4
  }
  const answers: DnsRecord[] = []
  for (let i = 0; i < counts; i++) {
    const name = readName(buf, at)
    if (!name || name.next + 10 > buf.length) return null
    const type = buf.readUInt16BE(name.next)
    const length = buf.readUInt16BE(name.next + 8)
    const offset = name.next + 10
    if (offset + length > buf.length) return null
    answers.push({ name: name.name, type, data: buf.subarray(offset, offset + length), offset })
    at = offset + length
  }
  return { id, response: (flags & 0x8000) !== 0, questions, answers }
}

/** Whether a packet asks for the service (a PTR or ANY question for its type). */
export function asksFor(packet: DnsPacket, service = PAIR_SERVICE): boolean {
  return (
    !packet.response &&
    packet.questions.some(
      (q) => q.name === service.toLowerCase() && (q.type === TYPE_PTR || q.type === TYPE_ANY)
    )
  )
}

/** The doors a response announces: each instance's name (TXT `name=`, else its label) and URL. */
export function doorsIn(buf: Buffer, service = PAIR_SERVICE): NearbyDoor[] {
  const packet = decodePacket(buf)
  if (!packet || !packet.response) return []
  const svc = service.toLowerCase()
  const instances = new Set<string>()
  const srv = new Map<string, { port: number; target: string }>()
  const txt = new Map<string, string>()
  const a = new Map<string, string[]>()
  for (const r of packet.answers) {
    const name = r.name.toLowerCase()
    if (r.type === TYPE_PTR && name === svc) {
      const target = readName(buf, r.offset)
      if (target) instances.add(target.name.toLowerCase())
    } else if (r.type === TYPE_SRV && r.data.length >= 7) {
      const target = readName(buf, r.offset + 6)
      if (target) srv.set(name, { port: r.data.readUInt16BE(4), target: target.name.toLowerCase() })
    } else if (r.type === TYPE_TXT) {
      let at = 0
      while (at < r.data.length) {
        const len = r.data[at]!
        const entry = r.data.toString('utf8', at + 1, Math.min(r.data.length, at + 1 + len))
        if (entry.startsWith('name=')) txt.set(name, entry.slice(5))
        at += 1 + len
      }
    } else if (r.type === TYPE_A && r.data.length === 4) {
      const list = a.get(name) ?? []
      list.push([...r.data].join('.'))
      a.set(name, list)
    }
  }
  const out: NearbyDoor[] = []
  for (const instance of instances) {
    if (!instance.endsWith(`.${svc}`)) continue
    const s = srv.get(instance)
    if (!s || !s.port) continue
    const label = instance.slice(0, -(svc.length + 1))
    for (const ip of a.get(s.target) ?? []) {
      out.push({ name: (txt.get(instance) ?? label).slice(0, 60), url: `http://${ip}:${s.port}` })
    }
  }
  return out
}

// ---------------------------------------------------------------------------
// Sockets
// ---------------------------------------------------------------------------

export interface Responder {
  stop(): void
}

/**
 * Answer queries for the service while the door is open: a query from the mDNS port gets a
 * multicast answer, any other (a one-shot query, RFC 6762 §6.7) a unicast one to its sender.
 * Also announces once at the start. A socket that cannot bind (the port held without sharing)
 * leaves the knock-around-the-network as the way to be found.
 */
export function startResponder(
  announcement: () => Announcement,
  options: { port?: number; address?: string; multicast?: boolean } = {}
): Responder {
  const port = options.port ?? MDNS_PORT
  const multicast = options.multicast ?? true
  let socket: Socket | null = createSocket({ type: 'udp4', reuseAddr: true })
  const send = (buf: Buffer, to: { address: string; port: number }): void => {
    socket?.send(buf, to.port, to.address, () => undefined)
  }
  socket.on('error', () => {
    try {
      socket?.close()
    } catch {
      /* already closed */
    }
    socket = null
  })
  socket.on('message', (msg: Buffer, from: RemoteInfo) => {
    const packet = decodePacket(msg)
    if (!packet || !asksFor(packet)) return
    const answer = encodeAnnouncement(announcement(), from.port === port ? 0 : packet.id)
    if (from.port === port && multicast) send(answer, { address: MDNS_ADDRESS, port })
    else send(answer, { address: from.address, port: from.port })
  })
  socket.bind({ port, address: options.address, exclusive: false }, () => {
    if (!socket || !multicast) return
    try {
      socket.addMembership(MDNS_ADDRESS)
      socket.setMulticastTTL(255)
    } catch {
      /* no multicast route: unicast answers still work */
    }
    send(encodeAnnouncement(announcement()), { address: MDNS_ADDRESS, port })
  })
  return {
    stop: () => {
      const s = socket
      socket = null
      try {
        s?.close()
      } catch {
        /* already closed */
      }
    }
  }
}

/** Ask the network who offers the service, and collect answers for `timeoutMs`. */
export function browse(
  timeoutMs: number,
  options: { address?: string; port?: number } = {}
): Promise<NearbyDoor[]> {
  return new Promise((resolve) => {
    const found = new Map<string, NearbyDoor>()
    const socket = createSocket({ type: 'udp4', reuseAddr: true })
    let done = false
    const finish = (): void => {
      if (done) return
      done = true
      try {
        socket.close()
      } catch {
        /* closed */
      }
      resolve([...found.values()])
    }
    socket.on('error', finish)
    socket.on('message', (msg: Buffer) => {
      for (const door of doorsIn(msg)) found.set(door.url, door)
    })
    socket.bind(0, () => {
      try {
        socket.setMulticastTTL(255)
      } catch {
        /* unicast target */
      }
      const query = encodeQuery()
      const target = { address: options.address ?? MDNS_ADDRESS, port: options.port ?? MDNS_PORT }
      socket.send(query, target.port, target.address, () => undefined)
      // A second ask, for a responder that missed the first packet.
      setTimeout(
        () => {
          if (!done) socket.send(query, target.port, target.address, () => undefined)
        },
        Math.min(800, timeoutMs / 2)
      )
    })
    setTimeout(finish, timeoutMs)
  })
}
