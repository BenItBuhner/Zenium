import nacl from 'tweetnacl'
import type { SecretStore } from '../platform'
import { decryptJson, encryptJson, isEnvelope } from '../sync/crypto'
import { readPortableCookie, siteOfCookie, type PortableCookie } from '../../shared/portableCookie'

/**
 * An agent carrying a sign-in from one of the user's browsers to another (`zen_signins`).
 *
 * The agent never sees a cookie: it asks one browser to export a site's sign-in as a sealed
 * bundle, carries the text, and asks another browser to import it. Two ways to seal:
 * - to the user's devices (`zsi1.`): under a key derived from the sync key, so any browser in
 *   the user's sync – and only those – can open it. The usual case.
 * - to one browser's own key (`zsi1k.`): an X25519 key pair that browser keeps in its secret
 *   store, for a browser outside the sync (the agent asks it for its public key first).
 *
 * A bundle names its site and container, is refused after `BUNDLE_TTL_MS`, and on import only
 * cookies of that site are set, so a copy left in an agent's context is useless soon after and
 * cannot plant cookies on another site.
 */

export const DEVICES_PREFIX = 'zsi1.'
export const KEY_PREFIX = 'zsi1k.'
export const BUNDLE_TTL_MS = 10 * 60_000
/** The label the bundle key is derived under from the sync key (`deriveSubkey`). */
export const BUNDLE_KEY_LABEL = 'zenium agent sign-in bundles v1'
export const DEVICE_KEY_SECRET = 'agents.signInKey'

export interface SignInBundle {
  site: string
  container: string
  createdAt: number
  /** The exporting browser's name, for the importing side's notice. */
  from: string
  cookies: PortableCookie[]
}

export type OpenFailure = 'malformed' | 'not-for-this-device' | 'expired'
export type OpenResult =
  /** `sealedTo`: whose key opened it – the user's devices' (only they can seal one) or this browser's own (anyone can). */
  | { ok: true; bundle: SignInBundle; sealedTo: 'devices' | 'key' }
  | { ok: false; reason: OpenFailure }

const encoder = new TextEncoder()
const decoder = new TextDecoder()

function b64url(bytes: Uint8Array): string {
  let s = ''
  for (const b of bytes) s += String.fromCharCode(b)
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function unb64url(text: string): Uint8Array {
  const b64 = text.replace(/-/g, '+').replace(/_/g, '/')
  const s = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4))
  const out = new Uint8Array(s.length)
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i)
  return out
}

/** This browser's key pair for bundles sealed to it, made and stored on first use (never at startup). */
export async function deviceKey(secrets: SecretStore): Promise<nacl.BoxKeyPair> {
  const stored = await secrets.get(DEVICE_KEY_SECRET)
  if (stored) {
    try {
      const secretKey = unb64url(stored)
      if (secretKey.length === nacl.box.secretKeyLength)
        return nacl.box.keyPair.fromSecretKey(secretKey)
    } catch {
      /* unreadable: a new one below */
    }
  }
  const pair = nacl.box.keyPair()
  await secrets.set(DEVICE_KEY_SECRET, b64url(pair.secretKey))
  return pair
}

export function publicKeyText(pair: nacl.BoxKeyPair): string {
  return b64url(pair.publicKey)
}

export function readPublicKey(text: string): Uint8Array | null {
  try {
    const key = unb64url(text.trim())
    return key.length === nacl.box.publicKeyLength ? key : null
  } catch {
    return null
  }
}

/** Sealed to every device of the user's sync (`key`: the bundle key derived from the sync key). */
export async function sealToDevices(bundle: SignInBundle, key: Uint8Array): Promise<string> {
  const envelope = await encryptJson(key, '', bundle)
  return `${DEVICES_PREFIX}${b64url(encoder.encode(JSON.stringify(envelope)))}`
}

/** Sealed to one browser's public key, from a one-time key pair. */
export function sealToKey(bundle: SignInBundle, recipient: Uint8Array): string {
  const once = nacl.box.keyPair()
  const nonce = nacl.randomBytes(nacl.box.nonceLength)
  const box = nacl.box(encoder.encode(JSON.stringify(bundle)), nonce, recipient, once.secretKey)
  return `${KEY_PREFIX}${b64url(once.publicKey)}.${b64url(nonce)}.${b64url(box)}`
}

/**
 * Open a bundle with whichever key it needs: `devicesKey` (null when this browser is not in a
 * sync) or this browser's own key pair (`ownKey`, read from the store only for a `zsi1k.` bundle).
 */
export async function openBundle(
  text: string,
  keys: { devicesKey: Uint8Array | null; ownKey: () => Promise<nacl.BoxKeyPair | null> },
  now = Date.now()
): Promise<OpenResult> {
  const t = text.trim()
  let raw: unknown
  let sealedTo: 'devices' | 'key' = 'devices'
  if (t.startsWith(DEVICES_PREFIX)) {
    if (!keys.devicesKey) return { ok: false, reason: 'not-for-this-device' }
    let envelope: unknown
    try {
      envelope = JSON.parse(decoder.decode(unb64url(t.slice(DEVICES_PREFIX.length))))
    } catch {
      return { ok: false, reason: 'malformed' }
    }
    if (!isEnvelope(envelope)) return { ok: false, reason: 'malformed' }
    try {
      raw = await decryptJson(keys.devicesKey, envelope)
    } catch {
      return { ok: false, reason: 'not-for-this-device' }
    }
  } else if (t.startsWith(KEY_PREFIX)) {
    sealedTo = 'key'
    const parts = t.slice(KEY_PREFIX.length).split('.')
    if (parts.length !== 3) return { ok: false, reason: 'malformed' }
    const own = await keys.ownKey()
    if (!own) return { ok: false, reason: 'not-for-this-device' }
    let plain: Uint8Array | null
    try {
      const [sender, nonce, box] = parts.map(unb64url) as [Uint8Array, Uint8Array, Uint8Array]
      plain = nacl.box.open(box, nonce, sender, own.secretKey)
    } catch {
      return { ok: false, reason: 'malformed' }
    }
    if (!plain) return { ok: false, reason: 'not-for-this-device' }
    try {
      raw = JSON.parse(decoder.decode(plain))
    } catch {
      return { ok: false, reason: 'malformed' }
    }
  } else {
    return { ok: false, reason: 'malformed' }
  }
  const bundle = readBundle(raw, now)
  if (!bundle) return { ok: false, reason: 'malformed' }
  if (!(now - bundle.createdAt <= BUNDLE_TTL_MS && bundle.createdAt <= now + 60_000))
    return { ok: false, reason: 'expired' }
  return { ok: true, bundle, sealedTo }
}

function readBundle(raw: unknown, now: number): SignInBundle | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  if (typeof r.site !== 'string' || !r.site || typeof r.container !== 'string') return null
  if (typeof r.createdAt !== 'number' || !Array.isArray(r.cookies)) return null
  const cookies: PortableCookie[] = []
  for (const c of r.cookies.slice(0, 200)) {
    const cookie = readPortableCookie(c, now)
    // Only the named site's cookies: a bundle cannot plant cookies on another site.
    if (cookie && siteOfCookie(cookie) === r.site) cookies.push(cookie)
  }
  return {
    site: r.site,
    container: r.container,
    createdAt: r.createdAt,
    from: typeof r.from === 'string' ? r.from.slice(0, 80) : '',
    cookies
  }
}
