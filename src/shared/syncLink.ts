import type { WebDavSyncCredentials } from './types'

/**
 * Link a device with a code (Firefox's "Connect another device", without the account): a device
 * that syncs shows a QR code, and the phone that scans it – or a computer that pastes it – joins
 * the same encrypted sync folder with no passphrase to type and no account to make.
 *
 * The code carries everything joining needs, so it is a secret: the sync key and its salt (the
 * passphrase never leaves the device; the key it derived does, inside the code), and how to
 * reach the folder:
 *
 * - `hub`: this computer's own sync point on the local network (`main/sync/hub.ts`), a small
 *   WebDAV server over the sync folder, reached at one of `urls` with the access token. The
 *   joining device syncs through it with the WebDAV transport whenever both are on the same
 *   network and Zenium runs on the computer; everything in it is end-to-end encrypted already.
 * - `webdav`: the WebDAV server this device syncs through, with its app password.
 *
 * Text form: `zenium-link:1:` and the JSON as base64url, so a QR code and a pasted line carry
 * the same thing and a code from a later version is recognised as one and refused clearly.
 */

export const LINK_CODE_PREFIX = 'zenium-link:'
export const LINK_CODE_VERSION = 1
/** The user name the hub takes with its token (Basic auth): fixed, the token is the secret. */
export const HUB_USERNAME = 'zenium'
/** The port the hub asks for first, so a phone's saved address survives a restart of the computer's app. */
export const HUB_DEFAULT_PORT = 47615

export type LinkVia =
  | { kind: 'hub'; urls: string[]; token: string }
  | { kind: 'webdav'; url: string; username: string; folder: string; password: string }

export interface LinkCode {
  /** The linking device's name, for "Link with <name>?". */
  name: string
  /** Base64 sync key (32 bytes) and the salt it was derived with. */
  key: string
  salt: string
  via: LinkVia
}

export type LinkCodeProblem = 'not-a-code' | 'newer-version' | 'damaged'

export function encodeLinkCode(code: LinkCode): string {
  const json = JSON.stringify({ v: LINK_CODE_VERSION, ...code })
  return `${LINK_CODE_PREFIX}${LINK_CODE_VERSION}:${toBase64Url(new TextEncoder().encode(json))}`
}

/** Looks like a link code (the prefix), whatever is after it: a scan routes it to Sync, not to a search. */
export function isLinkCodeText(text: string): boolean {
  return text.trim().toLowerCase().startsWith(LINK_CODE_PREFIX)
}

export function decodeLinkCode(
  text: string
): { ok: true; code: LinkCode } | { ok: false; problem: LinkCodeProblem } {
  const trimmed = text.trim().replace(/\s+/g, '')
  if (!trimmed.toLowerCase().startsWith(LINK_CODE_PREFIX))
    return { ok: false, problem: 'not-a-code' }
  const rest = trimmed.slice(LINK_CODE_PREFIX.length)
  const colon = rest.indexOf(':')
  const version = Number(rest.slice(0, colon))
  if (colon <= 0 || !Number.isInteger(version)) return { ok: false, problem: 'damaged' }
  if (version > LINK_CODE_VERSION) return { ok: false, problem: 'newer-version' }
  let raw: unknown
  try {
    raw = JSON.parse(new TextDecoder().decode(fromBase64Url(rest.slice(colon + 1))))
  } catch {
    return { ok: false, problem: 'damaged' }
  }
  const code = readLinkCode(raw)
  return code ? { ok: true, code } : { ok: false, problem: 'damaged' }
}

function readLinkCode(raw: unknown): LinkCode | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const name = typeof r.name === 'string' ? r.name.slice(0, 120) : ''
  if (typeof r.key !== 'string' || typeof r.salt !== 'string') return null
  try {
    if (fromBase64(r.key).length !== 32 || fromBase64(r.salt).length === 0) return null
  } catch {
    return null
  }
  const via = r.via as Record<string, unknown> | undefined
  if (!via || typeof via !== 'object') return null
  if (via.kind === 'hub') {
    const urls = Array.isArray(via.urls)
      ? via.urls.filter((u): u is string => typeof u === 'string' && /^https?:\/\//i.test(u))
      : []
    if (!urls.length || typeof via.token !== 'string' || via.token.length < 16) return null
    return {
      name,
      key: r.key,
      salt: r.salt,
      via: { kind: 'hub', urls: urls.slice(0, 8), token: via.token }
    }
  }
  if (via.kind === 'webdav') {
    const { url, username, folder, password } = via
    if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) return null
    if (typeof username !== 'string' || typeof password !== 'string') return null
    return {
      name,
      key: r.key,
      salt: r.salt,
      via: {
        kind: 'webdav',
        url,
        username,
        folder: typeof folder === 'string' ? folder : '',
        password
      }
    }
  }
  return null
}

/** The WebDAV credentials a joining device tries, one per address the code names. */
export function linkCandidates(via: LinkVia): WebDavSyncCredentials[] {
  if (via.kind === 'webdav')
    return [{ url: via.url, username: via.username, folder: via.folder, password: via.password }]
  return via.urls.map((url) => ({ url, username: HUB_USERNAME, folder: '', password: via.token }))
}

/**
 * The addresses a hub on `port` can be reached at from the same network, best first: private
 * IPv4 ranges (home and office networks) before anything else, link-local and loopback left out
 * – a phone never reaches those.
 */
export function hubUrls(addresses: readonly string[], port: number): string[] {
  const rank = (ip: string): number =>
    ip.startsWith('192.168.')
      ? 0
      : ip.startsWith('10.')
        ? 1
        : /^172\.(1[6-9]|2\d|3[01])\./.test(ip)
          ? 2
          : 3
  return [...new Set(addresses)]
    .filter(
      (ip) =>
        /^\d{1,3}(\.\d{1,3}){3}$/.test(ip) && !ip.startsWith('127.') && !ip.startsWith('169.254.')
    )
    .sort((a, b) => rank(a) - rank(b))
    .map((ip) => `http://${ip}:${port}/`)
}

/** A random token for the hub (32 bytes, base64url). */
export function newHubToken(): string {
  const bytes = new Uint8Array(32)
  globalThis.crypto.getRandomValues(bytes)
  return toBase64Url(bytes)
}

function toBase64Url(bytes: Uint8Array): string {
  return toBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function fromBase64Url(text: string): Uint8Array {
  const b64 = text.replace(/-/g, '+').replace(/_/g, '/')
  return fromBase64(b64 + '='.repeat((4 - (b64.length % 4)) % 4))
}

function toBase64(bytes: Uint8Array): string {
  let binary = ''
  for (let i = 0; i < bytes.length; i += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(binary)
}

function fromBase64(text: string): Uint8Array {
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(text) || text.length % 4 !== 0)
    throw new Error('malformed base64')
  const binary = atob(text)
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i)
  return out
}
