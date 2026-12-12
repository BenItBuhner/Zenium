import { getDomain } from './url'

/**
 * A cookie as it moves between two of the user's browsers: everything an engine needs to set it
 * again elsewhere. It only ever leaves a device inside end-to-end encryption: the sync folder's
 * sign-ins document (`core/sync/signIns.ts`) or a bundle an agent carries
 * (`core/agent/signInTransfer.ts`).
 */
export interface PortableCookie {
  name: string
  value: string
  /** The cookie's domain; a leading dot marks a domain cookie. */
  domain: string
  path: string
  secure: boolean
  httpOnly: boolean
  sameSite?: 'unspecified' | 'no_restriction' | 'lax' | 'strict'
  /** Whole seconds since the epoch; absent for a session cookie. */
  expirationDate?: number
  /** Set only on the host that set it (no `Domain` attribute). */
  hostOnly?: boolean
}

/** The longest value carried: a cookie past it is not a sign-in an engine would take back anyway. */
export const MAX_COOKIE_VALUE = 4096

const SAME_SITE = new Set(['unspecified', 'no_restriction', 'lax', 'strict'])

/**
 * What no cookie name, value or path may hold: a `;` (it would end the pair and start an
 * attribute of the sender's choosing in a `Set-Cookie` header, such as `Domain=` or `Path=`) or
 * a control character (a line break would end the header). Engines refuse such cookies anyway;
 * refusing them here keeps a peer's document or a bundle from writing a header of its own.
 */
const UNSAFE = {
  test(text: string): boolean {
    for (let i = 0; i < text.length; i++) {
      const code = text.charCodeAt(i)
      if (code < 0x20 || code === 0x7f || code === 0x3b) return true
    }
    return false
  }
}

/**
 * Names of analytics and advertising cookies: they change on every page load and sign nobody in,
 * so syncing them would only rewrite the sign-ins document all day (and spread tracking ids).
 */
const TRACKER_NAME =
  /^(_ga($|_)|_gid$|_gat|__utm[a-z]|_gcl_|_fbp$|_fbc$|_uetsid$|_uetvid$|_clck$|_clsk$|_hj|ajs_|mp_|amp_|_pk_|__hs|hubspotutk$|__gads$|__gpi$|__eoi$|_tt_|_ttp$|_scid|_rdt_|_pin_unauth$|IDE$|test_cookie$|__cf_bm$|_cfuvid$|cf_clearance$)/i

/** Whether the cookie belongs to `site` (a registrable domain such as `github.com`). */
export function cookieOfSite(cookie: Pick<PortableCookie, 'domain'>, site: string): boolean {
  const domain = cookie.domain.replace(/^\./, '').toLowerCase()
  const s = site.replace(/^\./, '').toLowerCase()
  return domain === s || domain.endsWith(`.${s}`)
}

/** The registrable domain a cookie counts toward (`.mail.google.com` → `google.com`). */
export function siteOfCookie(cookie: Pick<PortableCookie, 'domain'>): string {
  const host = cookie.domain.replace(/^\.+/, '').toLowerCase()
  if (!host) return ''
  return getDomain(`https://${host}/`)
}

/** A site as an agent or a person may name it – `github.com`, `https://github.com/x`, `.github.com` – or null. */
export function normalizeSite(input: string): string | null {
  let s = input.trim().toLowerCase()
  if (!s) return null
  try {
    if (s.includes('://')) s = new URL(s).hostname
  } catch {
    return null
  }
  s = s.replace(/^\.+/, '').replace(/\/.*$/, '').replace(/:\d+$/, '')
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(s)) return null
  return getDomain(`https://${s}/`) || null
}

/**
 * A cookie read from anywhere (an engine, a peer's document, an agent's bundle) in the one
 * shape every device writes, or null when it is not a cookie worth carrying: no name or domain,
 * expired, a value too long, an attribute of the wrong type. Expiry is cut to whole seconds, so
 * two engines that store fractions differently agree on the same cookie.
 */
export function readPortableCookie(raw: unknown, nowMs = Date.now()): PortableCookie | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  if (typeof r.name !== 'string' || typeof r.value !== 'string' || typeof r.domain !== 'string')
    return null
  const domain = r.domain.trim().toLowerCase()
  if (!domain || !/^\.?[a-z0-9.-]+$/.test(domain) || domain.replace(/^\./, '') === '') return null
  if (r.value.length > MAX_COOKIE_VALUE || r.name.length > 256) return null
  if (UNSAFE.test(r.name) || UNSAFE.test(r.value) || r.name.includes('=')) return null
  const path =
    typeof r.path === 'string' && r.path.startsWith('/') && r.path.length <= 1024 ? r.path : '/'
  if (UNSAFE.test(path)) return null
  const out: PortableCookie = {
    name: r.name,
    value: r.value,
    domain,
    path,
    secure: r.secure === true,
    httpOnly: r.httpOnly === true
  }
  if (typeof r.sameSite === 'string' && SAME_SITE.has(r.sameSite))
    out.sameSite = r.sameSite as PortableCookie['sameSite']
  if (typeof r.expirationDate === 'number' && Number.isFinite(r.expirationDate)) {
    const seconds = Math.floor(r.expirationDate)
    if (seconds * 1000 <= nowMs) return null
    out.expirationDate = seconds
  }
  if (r.hostOnly === true) out.hostOnly = true
  return out
}

/** Whether the cookie is one that signs someone in, as far as a name can say: trackers are not. */
export function isSignInCookie(cookie: Pick<PortableCookie, 'name'>): boolean {
  return !TRACKER_NAME.test(cookie.name)
}

/** The jar's identity of a cookie: two with the same key replace each other. */
export function cookieKey(cookie: Pick<PortableCookie, 'name' | 'domain' | 'path'>): string {
  return `${cookie.domain}\u0000${cookie.path}\u0000${cookie.name}`
}

/** The URL an engine sets the cookie through (`cookies.set({ url })`). */
export function cookieSetUrl(cookie: Pick<PortableCookie, 'domain' | 'path' | 'secure'>): string {
  const host = cookie.domain.replace(/^\.+/, '')
  return `${cookie.secure ? 'https' : 'http'}://${host}${cookie.path || '/'}`
}

/**
 * The `Set-Cookie` header form of a cookie, for an engine that takes only that (Android's
 * `CookieManager.setCookie(url, header)`).
 */
export function setCookieHeader(cookie: PortableCookie): string {
  const parts = [`${cookie.name}=${cookie.value}`]
  if (!cookie.hostOnly) parts.push(`Domain=${cookie.domain.replace(/^\.+/, '')}`)
  parts.push(`Path=${cookie.path || '/'}`)
  if (cookie.expirationDate !== undefined)
    parts.push(`Expires=${new Date(cookie.expirationDate * 1000).toUTCString()}`)
  if (cookie.secure) parts.push('Secure')
  if (cookie.httpOnly) parts.push('HttpOnly')
  if (cookie.sameSite === 'lax') parts.push('SameSite=Lax')
  else if (cookie.sameSite === 'strict') parts.push('SameSite=Strict')
  else if (cookie.sameSite === 'no_restriction') parts.push('SameSite=None')
  return parts.join('; ')
}

/**
 * One line of Android WebView's `CookieManagerCompat.getCookieInfo` – Chromium's
 * `CanonicalCookie::BuildCookieAttributesLine`: `name=value; domain=.x.com; path=/; expires=…;
 * secure; httponly; samesite=lax` – as a cookie, or null. Chromium writes the cookie's own
 * domain: with a leading dot for a domain cookie, without one for a host-only cookie. A line
 * without a domain is host-only on `host` (the address it was read from). Partitioned cookies
 * are left out: they belong to an embedding site, not to a sign-in.
 */
export function parseCookieInfoLine(
  line: string,
  host: string,
  nowMs = Date.now()
): PortableCookie | null {
  if (typeof line !== 'string' || line.length > MAX_COOKIE_VALUE + 2048) return null
  const parts = line.split(';')
  const pair = parts.shift() ?? ''
  const eq = pair.indexOf('=')
  // Chromium writes a nameless cookie as its bare value: nothing a sign-in is made of.
  if (eq <= 0) return null
  const raw: Record<string, unknown> = {
    name: pair.slice(0, eq).trim(),
    value: pair.slice(eq + 1).trim(),
    path: '/',
    secure: false,
    httpOnly: false
  }
  let domain: string | null = null
  for (const part of parts) {
    const at = part.indexOf('=')
    const key = (at < 0 ? part : part.slice(0, at)).trim().toLowerCase()
    const val = at < 0 ? '' : part.slice(at + 1).trim()
    if (key === 'domain') domain = val.toLowerCase()
    else if (key === 'path') raw.path = val
    else if (key === 'expires') {
      const ms = Date.parse(val)
      if (Number.isFinite(ms)) raw.expirationDate = Math.floor(ms / 1000)
    } else if (key === 'secure') raw.secure = true
    else if (key === 'httponly') raw.httpOnly = true
    else if (key === 'partitioned') return null
    else if (key === 'samesite') {
      const v = val.toLowerCase()
      raw.sameSite =
        v === 'none'
          ? 'no_restriction'
          : v === 'lax'
            ? 'lax'
            : v === 'strict'
              ? 'strict'
              : 'unspecified'
    }
  }
  const pageHost = host.trim().toLowerCase().replace(/^\.+/, '')
  if (domain && domain.startsWith('.')) {
    raw.domain = domain
  } else {
    raw.domain = domain || pageHost
    raw.hostOnly = true
  }
  const cookie = readPortableCookie(raw, nowMs)
  if (!cookie) return null
  // Only cookies that this address receives: a host-only cookie of the host itself, or a domain
  // cookie of the host or one of its parents.
  const bare = cookie.domain.replace(/^\./, '')
  if (cookie.hostOnly ? bare !== pageHost : !(pageHost === bare || pageHost.endsWith(`.${bare}`)))
    return null
  return cookie
}
