import nacl from 'tweetnacl'
import { decodeLinkCode, isLinkCodeText } from '../../shared/syncLink'
import { bytesEqual, fromBase64, randomBytes, toBase64 } from '../credentials/crypto'
import type { SyncFetch } from '../platform'

/**
 * Pair a device over the local network with no QR code: the computer opens a "door" for a few
 * minutes, the other device finds it (mDNS, or a quick look around its own network), and both
 * screens show the same six digits. The user checks they match and presses Allow on the
 * computer; the computer then hands over the link code (`shared/syncLink.ts`) encrypted to the
 * joining device, which joins exactly as if it had scanned the QR code.
 *
 * Why the six digits make this safe on a network the user does not control:
 * - The two devices agree on a secret with X25519 (`nacl.box`): nobody listening learns it.
 * - Someone sitting in the middle could swap the public keys, so each side would agree a secret
 *   with the attacker instead. The six digits are a hash of BOTH public keys and both random
 *   values, so a swap shows two different codes – and the user does not press Allow.
 * - The joining device commits to its key (sends a hash of it) before it sees the computer's,
 *   so an attacker cannot try keys until one happens to give matching digits: they get one
 *   guess per attempt, one in a million, and the door shuts after `MAX_ATTEMPTS` tries.
 * - Nothing secret is sent until the user presses Allow, it is sealed to the joining device's
 *   key, and the door closes the moment it is delivered or after `DOOR_OPEN_MS`.
 *
 * The protocol is four JSON calls under `PAIR_PATH`: `hello` (who is there), `start` (the
 * joiner's commitment in; the computer's key and random value out), `reveal` (the joiner's key
 * and random value; both sides now show the code) and `result` (polled until the user decides).
 */

export const PAIR_PORT = 47616
export const PAIR_PATH = '/zenium-pair/'
export const PAIR_PROTOCOL = 1
/** The service the door announces on the local network (`_zenium-pair._tcp.local`). */
export const PAIR_SERVICE = '_zenium-pair._tcp.local'
export const DOOR_OPEN_MS = 5 * 60_000
/** How long one pairing attempt may sit between `start` and the user's answer. */
export const ATTEMPT_MS = 2 * 60_000
export const MAX_ATTEMPTS = 5
export const MAX_PAIR_BODY = 8 * 1024
const NONCE_BYTES = 32
const SAS_LABEL = 'zenium-pair-sas-v1'

const encoder = new TextEncoder()
const decoder = new TextDecoder()

function b64(bytes: Uint8Array): string {
  return toBase64(bytes)
}

function unb64(text: unknown, length?: number): Uint8Array | null {
  if (typeof text !== 'string') return null
  try {
    const bytes = fromBase64(text)
    return length === undefined || bytes.length === length ? bytes : null
  } catch {
    return null
  }
}

async function sha256(...parts: Uint8Array[]): Promise<Uint8Array> {
  const total = parts.reduce((n, p) => n + p.length, 0)
  const joined = new Uint8Array(new ArrayBuffer(total))
  let at = 0
  for (const p of parts) {
    joined.set(p, at)
    at += p.length
  }
  return new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', joined))
}

/** The joiner's commitment to its key and random value. */
export function commitment(publicKey: Uint8Array, nonce: Uint8Array): Promise<Uint8Array> {
  return sha256(encoder.encode('zenium-pair-commit-v1'), publicKey, nonce)
}

/**
 * The six digits both screens show: a hash of both keys and both random values, as `123 456`.
 * The computer's values come first on both sides.
 */
export async function pairingCode(
  hostKey: Uint8Array,
  joinerKey: Uint8Array,
  hostNonce: Uint8Array,
  joinerNonce: Uint8Array
): Promise<string> {
  const digest = await sha256(encoder.encode(SAS_LABEL), hostKey, joinerKey, hostNonce, joinerNonce)
  const n = ((digest[0]! << 24) >>> 0) + (digest[1]! << 16) + (digest[2]! << 8) + digest[3]!
  const digits = String(n % 1_000_000).padStart(6, '0')
  return `${digits.slice(0, 3)} ${digits.slice(3)}`
}

// ---------------------------------------------------------------------------
// The computer's side: the door
// ---------------------------------------------------------------------------

export type DoorState = 'waiting' | 'confirm' | 'sending' | 'done' | 'closed'

export interface DoorView {
  state: DoorState
  /** The joining device's name while it waits for the user (`confirm`). */
  peerName: string | null
  /** The six digits while `confirm`. */
  code: string | null
  /** When the door closes by itself (ms since the epoch). */
  closesAt: number
  /** Why the door closed, when it did: done, timed out, too many tries, or closed by the user. */
  closedBecause: 'paired' | 'timeout' | 'attempts' | 'user' | null
}

export interface DoorOptions {
  /** This device's name, for "Pair with <name>?" on the other side. */
  name: string
  /**
   * The link code to hand over once the user allows (`SyncEngine.linkCode`'s text), or null
   * when there is none to give (the joiner then hears `failed`).
   */
  linkCode: () => Promise<string | null>
  onChange?: (view: DoorView) => void
  now?: () => number
}

interface Attempt {
  session: string
  commit: Uint8Array
  peerName: string
  keys: nacl.BoxKeyPair
  nonce: Uint8Array
  startedAt: number
  /** Set once revealed. */
  peerKey: Uint8Array | null
  code: string | null
  decision: 'pending' | 'allowed' | 'denied'
  sealed: { nonce: string; box: string } | null
}

export interface PairResponse {
  status: number
  body: string
}

const json = (status: number, value: unknown): PairResponse => ({
  status,
  body: JSON.stringify(value)
})

/** The computer's pairing door: answers the four calls, and the user's Allow / Don't allow. */
export class PairingDoor {
  private attempt: Attempt | null = null
  private attempts = 0
  private state: DoorState = 'waiting'
  private closedBecause: DoorView['closedBecause'] = null
  readonly closesAt: number
  private readonly now: () => number

  constructor(private readonly options: DoorOptions) {
    this.now = options.now ?? Date.now
    this.closesAt = this.now() + DOOR_OPEN_MS
  }

  view(): DoorView {
    this.expire()
    const confirm = this.state === 'confirm' && this.attempt?.code
    return {
      state: this.state,
      peerName: confirm ? this.attempt!.peerName : null,
      code: confirm ? this.attempt!.code : null,
      closesAt: this.closesAt,
      closedBecause: this.closedBecause
    }
  }

  get open(): boolean {
    this.expire()
    return this.state !== 'closed' && this.state !== 'done'
  }

  close(because: DoorView['closedBecause'] = 'user'): void {
    if (this.state === 'closed' || this.state === 'done') return
    this.state = because === 'paired' ? 'done' : 'closed'
    this.closedBecause = because
    this.attempt = null
    this.changed()
  }

  /** The user's answer to "Does <peer> show 123 456?". */
  async decide(allow: boolean): Promise<void> {
    this.expire()
    const attempt = this.attempt
    if (this.state !== 'confirm' || !attempt || !attempt.peerKey) return
    if (!allow) {
      attempt.decision = 'denied'
      this.state = 'waiting'
      this.changed()
      return
    }
    attempt.decision = 'allowed'
    this.state = 'sending'
    this.changed()
    let text: string | null = null
    try {
      text = await this.options.linkCode()
    } catch {
      text = null
    }
    if (this.attempt !== attempt) return
    if (!text || !isLinkCodeText(text)) {
      attempt.decision = 'denied'
      this.state = 'waiting'
      this.changed()
      return
    }
    const nonce = nacl.randomBytes(nacl.box.nonceLength)
    const box = nacl.box(encoder.encode(text), nonce, attempt.peerKey, attempt.keys.secretKey)
    attempt.sealed = { nonce: b64(nonce), box: b64(box) }
    this.changed()
  }

  /** One request to `PAIR_PATH<call>`; the body is the request's JSON text. */
  async handle(call: string, body: string): Promise<PairResponse> {
    this.expire()
    if (body.length > MAX_PAIR_BODY) return json(413, { error: 'too-large' })
    let req: Record<string, unknown> = {}
    if (body.trim()) {
      try {
        const parsed = JSON.parse(body) as unknown
        if (parsed && typeof parsed === 'object') req = parsed as Record<string, unknown>
      } catch {
        return json(400, { error: 'bad-json' })
      }
    }
    if (call === 'hello')
      return json(200, {
        app: 'zenium',
        protocol: PAIR_PROTOCOL,
        name: this.options.name,
        open: this.open
      })
    if (!this.open) return json(410, { error: 'closed' })
    switch (call) {
      case 'start':
        return this.start(req)
      case 'reveal':
        return this.reveal(req)
      case 'result':
        return this.result(req)
      default:
        return json(404, { error: 'unknown' })
    }
  }

  private start(req: Record<string, unknown>): PairResponse {
    if (this.attempt && this.state !== 'waiting') return json(409, { error: 'busy' })
    const commit = unb64(req.commit, 32)
    if (!commit) return json(400, { error: 'bad-request' })
    this.attempts += 1
    if (this.attempts > MAX_ATTEMPTS) {
      this.close('attempts')
      return json(429, { error: 'too-many-attempts' })
    }
    const peerName =
      typeof req.name === 'string' && req.name.trim() ? req.name.trim().slice(0, 60) : 'A device'
    const attempt: Attempt = {
      session: b64(randomBytes(16)),
      commit,
      peerName,
      keys: nacl.box.keyPair(),
      nonce: randomBytes(NONCE_BYTES),
      startedAt: this.now(),
      peerKey: null,
      code: null,
      decision: 'pending',
      sealed: null
    }
    this.attempt = attempt
    return json(200, {
      session: attempt.session,
      key: b64(attempt.keys.publicKey),
      nonce: b64(attempt.nonce)
    })
  }

  private async reveal(req: Record<string, unknown>): Promise<PairResponse> {
    const attempt = this.attempt
    if (!attempt || req.session !== attempt.session || attempt.peerKey)
      return json(409, { error: 'no-session' })
    const peerKey = unb64(req.key, nacl.box.publicKeyLength)
    const peerNonce = unb64(req.nonce, NONCE_BYTES)
    if (!peerKey || !peerNonce) return json(400, { error: 'bad-request' })
    if (!bytesEqual(await commitment(peerKey, peerNonce), attempt.commit)) {
      // A key other than the one committed to: the attempt is over (and was counted).
      this.attempt = null
      this.state = 'waiting'
      this.changed()
      return json(403, { error: 'commitment' })
    }
    if (this.attempt !== attempt) return json(409, { error: 'no-session' })
    attempt.peerKey = peerKey
    attempt.code = await pairingCode(attempt.keys.publicKey, peerKey, attempt.nonce, peerNonce)
    this.state = 'confirm'
    this.changed()
    return json(200, { ok: true })
  }

  private result(req: Record<string, unknown>): PairResponse {
    const attempt = this.attempt
    if (!attempt || req.session !== attempt.session) return json(409, { error: 'no-session' })
    // Only the device that revealed the key may ask: the session id crossed the network in the
    // clear, and a bystander who repeated it must not be able to take the answer away (the
    // sealed link code would be useless to them, but the real joiner would never get it).
    if (!attempt.peerKey || !provesKey(req.proof, attempt.session, attempt.peerKey, attempt.keys))
      return json(403, { error: 'proof' })
    if (attempt.decision === 'denied') {
      this.attempt = null
      return json(200, { state: 'denied' })
    }
    if (attempt.sealed) {
      const sealed = attempt.sealed
      this.attempt = null
      this.close('paired')
      return json(200, { state: 'allowed', ...sealed })
    }
    return json(200, { state: 'waiting' })
  }

  private expire(): void {
    if (this.state === 'closed' || this.state === 'done') return
    const now = this.now()
    if (now >= this.closesAt) {
      this.close('timeout')
      return
    }
    if (this.attempt && now - this.attempt.startedAt > ATTEMPT_MS) {
      this.attempt = null
      if (this.state !== 'waiting') {
        this.state = 'waiting'
        this.changed()
      }
    }
  }

  private changed(): void {
    this.options.onChange?.(this.view())
  }
}

/**
 * The joiner's proof that it holds the key it revealed: the session id sealed from its key to
 * the computer's (`nacl.box`), with a fresh nonce each time.
 */
export function sessionProof(
  session: string,
  hostKey: Uint8Array,
  joinerSecret: Uint8Array
): { nonce: string; box: string } {
  const nonce = nacl.randomBytes(nacl.box.nonceLength)
  return {
    nonce: b64(nonce),
    box: b64(nacl.box(encoder.encode(session), nonce, hostKey, joinerSecret))
  }
}

function provesKey(
  proof: unknown,
  session: string,
  peerKey: Uint8Array,
  keys: nacl.BoxKeyPair
): boolean {
  if (!proof || typeof proof !== 'object') return false
  const p = proof as Record<string, unknown>
  const nonce = unb64(p.nonce, nacl.box.nonceLength)
  const box = unb64(p.box)
  if (!nonce || !box || box.length > 256) return false
  const opened = nacl.box.open(box, nonce, peerKey, keys.secretKey)
  return opened !== null && bytesEqual(opened, encoder.encode(session))
}

// ---------------------------------------------------------------------------
// The joining device's side
// ---------------------------------------------------------------------------

export type JoinFailure =
  'unreachable' | 'closed' | 'busy' | 'denied' | 'timeout' | 'tampered' | 'cancelled'

export type JoinResult = { ok: true; linkCode: string } | { ok: false; problem: JoinFailure }

export interface JoinOptions {
  /** The door's base URL (`http://192.168.1.20:47616`). */
  url: string
  /** This device's name, shown on the computer. */
  name: string
  fetch: SyncFetch
  /** The six digits to show the user, once both sides have them. */
  onCode: (code: string) => void
  signal?: AbortSignal
  /** How often the answer is asked for. */
  pollMs?: number
  /** How long to wait for the user's answer on the computer. */
  waitMs?: number
}

async function call(
  fetch: SyncFetch,
  base: string,
  name: string,
  body: unknown,
  signal?: AbortSignal,
  timeoutMs = 8_000
): Promise<{ status: number; data: Record<string, unknown> } | null> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  const onAbort = (): void => controller.abort()
  signal?.addEventListener('abort', onAbort)
  try {
    const response = await fetch(`${base.replace(/\/+$/, '')}${PAIR_PATH}${name}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal,
      cache: 'no-store'
    })
    const text = await response.text()
    if (text.length > MAX_PAIR_BODY * 4) return null
    let data: Record<string, unknown> = {}
    try {
      const parsed = JSON.parse(text) as unknown
      if (parsed && typeof parsed === 'object') data = parsed as Record<string, unknown>
    } catch {
      /* not ours */
    }
    return { status: response.status, data }
  } catch {
    return null
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
  }
}

/** Who answers at `url`: a Zenium door's name and whether it is open, or null. */
export async function hello(
  fetch: SyncFetch,
  url: string,
  signal?: AbortSignal,
  timeoutMs = 1_500
): Promise<{ name: string; open: boolean } | null> {
  const answer = await call(fetch, url, 'hello', {}, signal, timeoutMs)
  if (!answer || answer.status !== 200 || answer.data.app !== 'zenium') return null
  if (typeof answer.data.name !== 'string') return null
  return { name: answer.data.name.slice(0, 60), open: answer.data.open === true }
}

const sleepFor = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    const timer = setTimeout(resolve, ms)
    signal?.addEventListener('abort', () => {
      clearTimeout(timer)
      resolve()
    })
  })

/** Pair with the door at `url`: the link code it hands over, or why not. */
export async function joinDoor(options: JoinOptions): Promise<JoinResult> {
  const { fetch, url, signal } = options
  const keys = nacl.box.keyPair()
  const nonce = randomBytes(NONCE_BYTES)
  const commit = await commitment(keys.publicKey, nonce)
  const started = await call(
    fetch,
    url,
    'start',
    { commit: b64(commit), name: options.name },
    signal
  )
  if (signal?.aborted) return { ok: false, problem: 'cancelled' }
  if (!started) return { ok: false, problem: 'unreachable' }
  if (started.status === 410 || started.status === 429) return { ok: false, problem: 'closed' }
  if (started.status === 409) return { ok: false, problem: 'busy' }
  const session = started.data.session
  const hostKey = unb64(started.data.key, nacl.box.publicKeyLength)
  const hostNonce = unb64(started.data.nonce, NONCE_BYTES)
  if (started.status !== 200 || typeof session !== 'string' || !hostKey || !hostNonce)
    return { ok: false, problem: 'unreachable' }
  const revealed = await call(
    fetch,
    url,
    'reveal',
    { session, key: b64(keys.publicKey), nonce: b64(nonce) },
    signal
  )
  if (signal?.aborted) return { ok: false, problem: 'cancelled' }
  if (!revealed) return { ok: false, problem: 'unreachable' }
  if (revealed.status !== 200)
    return { ok: false, problem: revealed.status === 410 ? 'closed' : 'tampered' }
  options.onCode(await pairingCode(hostKey, keys.publicKey, hostNonce, nonce))
  const deadline = Date.now() + (options.waitMs ?? ATTEMPT_MS)
  const pollMs = options.pollMs ?? 1_000
  while (Date.now() < deadline) {
    if (signal?.aborted) return { ok: false, problem: 'cancelled' }
    const answer = await call(
      fetch,
      url,
      'result',
      { session, proof: sessionProof(session, hostKey, keys.secretKey) },
      signal
    )
    if (signal?.aborted) return { ok: false, problem: 'cancelled' }
    if (answer?.status === 410) return { ok: false, problem: 'closed' }
    if (answer && answer.status === 409) return { ok: false, problem: 'timeout' }
    if (answer && answer.status === 403) return { ok: false, problem: 'tampered' }
    const state = answer?.data.state
    if (state === 'denied') return { ok: false, problem: 'denied' }
    if (state === 'allowed') {
      const boxNonce = unb64(answer!.data.nonce, nacl.box.nonceLength)
      const box = unb64(answer!.data.box)
      if (!boxNonce || !box) return { ok: false, problem: 'tampered' }
      const opened = nacl.box.open(box, boxNonce, hostKey, keys.secretKey)
      if (!opened) return { ok: false, problem: 'tampered' }
      const text = decoder.decode(opened)
      if (!decodeLinkCode(text).ok) return { ok: false, problem: 'tampered' }
      return { ok: true, linkCode: text }
    }
    await sleepFor(pollMs, signal)
  }
  return { ok: false, problem: 'timeout' }
}

// ---------------------------------------------------------------------------
// Finding doors nearby
// ---------------------------------------------------------------------------

export interface NearbyDoor {
  name: string
  url: string
}

/** Private IPv4 addresses only: a door is never looked for on the open internet. */
export function isPrivateIpv4(ip: string): boolean {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip)
  if (!m) return false
  const [a, b] = [Number(m[1]), Number(m[2])]
  if ([m[1], m[2], m[3], m[4]].some((p) => Number(p) > 255)) return false
  return a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31)
}

/**
 * The addresses to knock on: every other address of this device's own /24 networks (the usual
 * home network), private ranges only, at most `maxNetworks` networks.
 */
export function sweepAddresses(own: readonly string[], maxNetworks = 2): string[] {
  const nets = [
    ...new Set(own.filter(isPrivateIpv4).map((ip) => ip.split('.').slice(0, 3).join('.')))
  ]
  const out: string[] = []
  for (const net of nets.slice(0, maxNetworks)) {
    for (let i = 1; i < 255; i++) {
      const ip = `${net}.${i}`
      if (!own.includes(ip)) out.push(ip)
    }
  }
  return out
}

/**
 * Doors open nearby: what mDNS announced (`browse`), and a quick knock on every address of this
 * device's own network – mDNS is often blocked (Windows firewalls, guest networks), the knock
 * still works there. Each is confirmed with `hello`; only open doors are returned.
 */
export async function findDoors(options: {
  fetch: SyncFetch
  addresses: readonly string[]
  browse?: () => Promise<NearbyDoor[]>
  port?: number
  concurrency?: number
  timeoutMs?: number
  signal?: AbortSignal
}): Promise<NearbyDoor[]> {
  const port = options.port ?? PAIR_PORT
  const found = new Map<string, NearbyDoor>()
  const browsed = options.browse ? options.browse().catch((): NearbyDoor[] => []) : null
  const queue = sweepAddresses(options.addresses).map((ip) => `http://${ip}:${port}`)
  const concurrency = options.concurrency ?? 48
  const knock = async (url: string): Promise<void> => {
    const answer = await hello(options.fetch, url, options.signal, options.timeoutMs ?? 1_200)
    if (answer?.open) found.set(url, { name: answer.name, url })
  }
  const workers = Array.from({ length: Math.min(concurrency, queue.length) }, async () => {
    for (;;) {
      if (options.signal?.aborted) return
      const url = queue.shift()
      if (!url) return
      await knock(url)
    }
  })
  await Promise.all(workers)
  for (const door of (await browsed) ?? []) {
    if (found.has(door.url)) continue
    await knock(door.url)
  }
  // One computer may answer at several addresses (mDNS lists each): one row per name, the
  // address on this device's own network first (the knock found those).
  const byName = new Map<string, NearbyDoor>()
  for (const door of found.values()) if (!byName.has(door.name)) byName.set(door.name, door)
  return [...byName.values()].sort(
    (a, b) => a.name.localeCompare(b.name) || a.url.localeCompare(b.url)
  )
}
