import type { ImportDatabase, ImportedCookie } from '../platform'
import { decryptOsCrypt, type ChromiumKeys } from './chromiumLogins'
import { decodeSessionJson } from './sessions'
import { webkitToEpochMs } from './time'

/**
 * The smaller kinds a move from another browser brings: the search engines the user added
 * there, the extensions they installed from a store, and the cookies that keep them signed in.
 */

// ---------------------------------------------------------------------------
// Search engines
// ---------------------------------------------------------------------------

export interface ImportedSearchEngine {
  name: string
  /** `%s` where the terms go. */
  url: string
  /** The shortcut the user typed there, without Zenium's `@`. */
  keyword: string
}

export interface ImportedSearchEngines {
  engines: ImportedSearchEngine[]
  skipped: number
}

/**
 * A Chromium template as Zenium's: `{searchTerms}` becomes `%s`, the input encoding UTF-8, and
 * the `{google:…}` placeholders only Google's own servers understand are dropped. Null when
 * the template has nowhere to put the terms or is not a web address.
 */
export function chromiumTemplate(url: string): string | null {
  if (!/^https?:\/\//i.test(url) || !url.includes('{searchTerms}')) return null
  return url
    .replace(/\{searchTerms\}/g, '%s')
    .replace(/\{inputEncoding\}/g, 'UTF-8')
    .replace(/[?&][^&=?#]+=\{google:[^}]*\}/g, (m) => (m.startsWith('?') ? '?' : ''))
    .replace(/\{google:[^}]*\}/g, '')
    .replace(/\{[^}]*\?\}/g, '')
    .replace(/&{2,}/g, '&')
    .replace(/\?&/, '?')
    .replace(/[?&]$/, '')
}

/**
 * The engines the user made or kept in a Chromium profile's `Web Data` `keywords` table: not the
 * prepopulated ones (`prepopulate_id`), not the starter pack (`@bookmarks`…), and not the site
 * searches Chrome noticed on its own and never had used (`safe_for_autoreplace` and inactive).
 */
export function chromiumSearchEngines(db: ImportDatabase): ImportedSearchEngines {
  const out: ImportedSearchEngines = { engines: [], skipped: 0 }
  for (const row of db.all('SELECT * FROM keywords')) {
    if (Number(row.prepopulate_id ?? 0) !== 0 || Number(row.starter_pack_id ?? 0) !== 0) continue
    const active = row.is_active === undefined ? 0 : Number(row.is_active)
    if (Number(row.safe_for_autoreplace ?? 0) === 1 && active !== 1) continue
    if (active === 2) continue
    const template = chromiumTemplate(typeof row.url === 'string' ? row.url : '')
    const name = typeof row.short_name === 'string' ? row.short_name.trim() : ''
    if (!template || !name) {
      out.skipped += 1
      continue
    }
    const keyword = typeof row.keyword === 'string' ? row.keyword.trim().replace(/^@/, '') : ''
    out.engines.push({ name, url: template, keyword })
  }
  return out
}

interface FirefoxEngine {
  _name?: unknown
  _loadPath?: unknown
  _isAppProvided?: unknown
  _isConfigEngine?: unknown
  _metaData?: { alias?: unknown; hidden?: unknown }
  _definedAliases?: unknown
  _urls?: Array<{
    template?: unknown
    type?: unknown
    params?: Array<{ name?: unknown; value?: unknown }>
  }>
}

/**
 * The engines the user added to a Firefox-family profile (`search.json.mozlz4`): the shipped
 * ones (`[app]`, the config's) are Firefox's own and stay behind.
 */
export function firefoxSearchEngines(bytes: Uint8Array): ImportedSearchEngines {
  const out: ImportedSearchEngines = { engines: [], skipped: 0 }
  const json = decodeSessionJson(bytes) as { engines?: FirefoxEngine[] }
  for (const engine of json.engines ?? []) {
    const loadPath = typeof engine._loadPath === 'string' ? engine._loadPath : ''
    if (engine._isAppProvided || engine._isConfigEngine || loadPath.startsWith('[app]')) continue
    if (engine._metaData?.hidden === true) continue
    const name = typeof engine._name === 'string' ? engine._name.trim() : ''
    const url = (engine._urls ?? []).find(
      (u) => typeof u.template === 'string' && (!u.type || u.type === 'text/html')
    )
    if (!name || !url) {
      out.skipped += 1
      continue
    }
    let template = String(url.template)
    const params = (url.params ?? []).filter(
      (p) => typeof p.name === 'string' && typeof p.value === 'string'
    )
    if (params.length) {
      const query = params
        .map((p) => `${encodeURIComponent(String(p.name))}=${String(p.value)}`)
        .join('&')
      template += (template.includes('?') ? '&' : '?') + query
    }
    const converted = chromiumTemplate(template)
    if (!converted) {
      out.skipped += 1
      continue
    }
    const aliases = Array.isArray(engine._definedAliases) ? engine._definedAliases : []
    const alias =
      typeof engine._metaData?.alias === 'string'
        ? engine._metaData.alias
        : typeof aliases[0] === 'string'
          ? aliases[0]
          : ''
    out.engines.push({ name, url: converted, keyword: alias.trim().replace(/^@/, '') })
  }
  return out
}

// ---------------------------------------------------------------------------
// Extensions
// ---------------------------------------------------------------------------

export type ExtensionStore = 'chrome-web-store' | 'edge-add-ons'

export interface ImportedExtension {
  id: string
  name: string
  store: ExtensionStore
  enabled: boolean
}

export interface ImportedExtensions {
  extensions: ImportedExtension[]
  /** Extensions not from a store Zenium installs from: unpacked, policy-installed, component ones. */
  skipped: number
}

const EDGE_UPDATE_HOST = 'edge.microsoft.com'
/** `ManifestLocation`: 1 internal (a store install), 4 unpacked, 5 component, 10 external component. */
const LOCATION_INTERNAL = 1
const LOCATION_EXTERNAL_PREF = 2
const LOCATION_EXTERNAL_REGISTRY = 3
const LOCATION_EXTERNAL_PREF_DOWNLOAD = 6
const LOCATION_EXTERNAL_POLICY_DOWNLOAD = 7
const LOCATION_UNPACKED = 4

/**
 * The store extensions of a Chromium profile: `extensions.settings` in `Secure Preferences`
 * (where Chrome keeps it since M7x) merged with `Preferences`. A store extension says so with
 * `from_webstore` or an update URL; Edge's point at `edge.microsoft.com`.
 */
export function chromiumExtensions(...preferenceTexts: Array<string | null>): ImportedExtensions {
  const out: ImportedExtensions = { extensions: [], skipped: 0 }
  const settings = new Map<string, Record<string, unknown>>()
  for (const text of preferenceTexts) {
    if (!text) continue
    let json: unknown
    try {
      json = JSON.parse(text)
    } catch {
      continue
    }
    const entries = (json as { extensions?: { settings?: Record<string, unknown> } })?.extensions
      ?.settings
    if (!entries || typeof entries !== 'object') continue
    for (const [id, value] of Object.entries(entries)) {
      if (!value || typeof value !== 'object') continue
      settings.set(id, { ...(settings.get(id) ?? {}), ...(value as Record<string, unknown>) })
    }
  }
  for (const [id, entry] of settings) {
    if (!/^[a-p]{32}$/.test(id)) continue
    const location = Number(entry.location)
    const manifest = (entry.manifest ?? {}) as { name?: unknown; update_url?: unknown }
    const updateUrl = typeof manifest.update_url === 'string' ? manifest.update_url : ''
    const fromStore =
      entry.from_webstore === true ||
      /clients2\.google\.com|chrome\.google\.com|edge\.microsoft\.com/.test(updateUrl)
    const userInstalled = [
      LOCATION_INTERNAL,
      LOCATION_EXTERNAL_PREF,
      LOCATION_EXTERNAL_REGISTRY,
      LOCATION_EXTERNAL_PREF_DOWNLOAD
    ].includes(location)
    if (location === LOCATION_EXTERNAL_POLICY_DOWNLOAD || entry.was_installed_by_default === true)
      continue
    if (!userInstalled) {
      if (location === LOCATION_UNPACKED) out.skipped += 1
      continue
    }
    let name = typeof manifest.name === 'string' ? manifest.name : ''
    // An extension's name may be a message from its own locales; the id is all that is left.
    if (!name || name.startsWith('__MSG_')) name = id
    if (!fromStore) {
      out.skipped += 1
      continue
    }
    const store: ExtensionStore = updateUrl.includes(EDGE_UPDATE_HOST)
      ? 'edge-add-ons'
      : 'chrome-web-store'
    const disabled = Number(entry.state) === 0 || Number(entry.disable_reasons ?? 0) !== 0
    out.extensions.push({ id, name, store, enabled: !disabled })
  }
  out.extensions.sort((a, b) => a.name.localeCompare(b.name))
  return out
}

// ---------------------------------------------------------------------------
// Cookies
// ---------------------------------------------------------------------------

export interface ImportedCookies {
  cookies: ImportedCookie[]
  /** Cookies whose value could not be opened (app-bound `v20`, a keyring that said no). */
  unreadable: number
  /** Expired cookies and rows without a usable host. */
  invalid: number
}

const SAME_SITE: Record<number, ImportedCookie['sameSite']> = {
  [-1]: 'unspecified',
  0: 'no_restriction',
  1: 'lax',
  2: 'strict'
}

/** The `meta` table's version from which a value starts with SHA-256 of its host (Chrome 130+). */
const HOST_DIGEST_VERSION = 24

function cookieUrl(host: string, path: string, secure: boolean): string {
  const bare = host.replace(/^\./, '')
  return `${secure ? 'https' : 'http'}://${bare}${path.startsWith('/') ? path : '/'}`
}

function blobOf(value: unknown): Uint8Array | null {
  if (value instanceof Uint8Array) return value
  if (value instanceof ArrayBuffer) return new Uint8Array(value)
  return null
}

/**
 * A Chromium profile's `Cookies` database, values opened with the profile's keys. Expired and
 * session cookies are left out: a session cookie ended with the browser's session.
 */
export async function chromiumCookies(
  db: ImportDatabase,
  keys: ChromiumKeys,
  nowMs: number = Date.now()
): Promise<ImportedCookies> {
  const out: ImportedCookies = { cookies: [], unreadable: 0, invalid: 0 }
  let version = 0
  try {
    const meta = db.all("SELECT value FROM meta WHERE key = 'version'")
    version = Number(meta[0]?.value ?? 0)
  } catch {
    // No meta table: an old profile, no host digest either.
  }
  for (const row of db.all('SELECT * FROM cookies')) {
    const host = typeof row.host_key === 'string' ? row.host_key : ''
    const name = typeof row.name === 'string' ? row.name : ''
    if (!host || !/^[.a-z0-9-]+$/i.test(host.replace(/^\./, ''))) {
      out.invalid += 1
      continue
    }
    const persistent = Number(row.is_persistent ?? row.has_expires ?? 1) === 1
    const expiresMs = webkitToEpochMs(row.expires_utc, Number.MAX_SAFE_INTEGER)
    if (!persistent || !expiresMs || expiresMs <= nowMs) {
      out.invalid += 1
      continue
    }
    let value = typeof row.value === 'string' ? row.value : ''
    const sealed = blobOf(row.encrypted_value)
    if (!value && sealed && sealed.length > 0) {
      const opened = await decryptOsCrypt(sealed, keys)
      if (!opened) {
        out.unreadable += 1
        continue
      }
      const body =
        version >= HOST_DIGEST_VERSION && opened.length >= 32 ? opened.subarray(32) : opened
      value = new TextDecoder().decode(body)
    }
    const path = typeof row.path === 'string' && row.path ? row.path : '/'
    const secure = Number(row.is_secure) === 1
    const cookie: ImportedCookie = {
      url: cookieUrl(host, path, secure),
      name,
      value,
      path,
      secure,
      httpOnly: Number(row.is_httponly) === 1,
      sameSite: SAME_SITE[Number(row.samesite)] ?? 'unspecified',
      expirationDate: Math.floor(expiresMs / 1000)
    }
    if (host.startsWith('.')) cookie.domain = host
    out.cookies.push(cookie)
  }
  return out
}

/** `nsICookie.sameSite`: 0 none, 1 lax, 2 strict (256 marks the unset default in newer builds). */
const FIREFOX_SAME_SITE: Record<number, ImportedCookie['sameSite']> = {
  0: 'no_restriction',
  1: 'lax',
  2: 'strict'
}

/**
 * A Firefox-family `cookies.sqlite`: values are stored in the clear. Containers' cookies
 * (`originAttributes` with a `userContextId`) and private ones stay behind; expiry is in seconds
 * (milliseconds in Firefox 133+, told apart by size).
 */
export function firefoxCookies(db: ImportDatabase, nowMs: number = Date.now()): ImportedCookies {
  const out: ImportedCookies = { cookies: [], unreadable: 0, invalid: 0 }
  for (const row of db.all('SELECT * FROM moz_cookies')) {
    const attrs = typeof row.originAttributes === 'string' ? row.originAttributes : ''
    if (attrs.includes('userContextId') || attrs.includes('privateBrowsingId')) continue
    const host = typeof row.host === 'string' ? row.host : ''
    if (!host || !/^[.a-z0-9-]+$/i.test(host.replace(/^\./, ''))) {
      out.invalid += 1
      continue
    }
    let expiry = Number(row.expiry)
    if (expiry > 1e11) expiry = Math.floor(expiry / 1000)
    if (!Number.isFinite(expiry) || expiry * 1000 <= nowMs) {
      out.invalid += 1
      continue
    }
    const path = typeof row.path === 'string' && row.path ? row.path : '/'
    const secure = Number(row.isSecure) === 1
    const cookie: ImportedCookie = {
      url: cookieUrl(host, path, secure),
      name: typeof row.name === 'string' ? row.name : '',
      value: typeof row.value === 'string' ? row.value : '',
      path,
      secure,
      httpOnly: Number(row.isHttpOnly) === 1,
      sameSite: FIREFOX_SAME_SITE[Number(row.sameSite)] ?? 'unspecified',
      expirationDate: expiry
    }
    if (host.startsWith('.')) cookie.domain = host
    out.cookies.push(cookie)
  }
  return out
}
