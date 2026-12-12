import type { SiteCookie } from '@shared/siteInfo'
import type {
  ReplaceSiteCookiesOptions,
  SiteDataHost,
  SiteDataOriginReading,
  SiteStorageReading
} from '@core/platform'
import type { Bridge } from './bridge'
import {
  cookieKey,
  cookieOfSite,
  cookieSetUrl,
  isSignInCookie,
  parseCookieInfoLine,
  setCookieHeader,
  type PortableCookie
} from '@shared/portableCookie'

/** What Kotlin's `site.cookies` answers for one cookie (see `CookieJar.Classified`). */
export interface NativeCookie {
  name: string
  domain: string
  secure: boolean | null
  size: number
}

/** What Kotlin's `site.listOrigins` answers for one origin (`SiteData.listOrigins`). */
export interface NativeOriginReading {
  origin: string
  cookies: number
  usageBytes: number | null
}

/**
 * Cookies and storage per site, read from the container's WebView profile. Kotlin can only infer
 * cookie attributes from the jar's answers for related URLs, so path and expiry stay unknown and
 * HttpOnly is left for the core to work out from the page's own `document.cookie`. WebView's
 * jar cannot be enumerated either: the site-data viewer's origins are the quota manager's
 * (`WebStorage.getOrigins`, with their usage) and the ones the core probes for cookies.
 */
export class AndroidSiteData implements SiteDataHost {
  constructor(private readonly bridge: Bridge) {}

  async listOrigins(containerId: string, probe: string[]): Promise<SiteDataOriginReading[]> {
    const raw = await this.bridge.call<NativeOriginReading[] | null>('site.listOrigins', {
      containerId,
      probe
    })
    return (Array.isArray(raw) ? raw : []).flatMap((entry) => {
      const reading = originReadingFromNative(entry)
      return reading ? [reading] : []
    })
  }

  async cookies(containerId: string, url: string): Promise<SiteCookie[]> {
    const raw = await this.bridge.call<NativeCookie[] | null>('site.cookies', { containerId, url })
    return (Array.isArray(raw) ? raw : []).map(cookieFromNative)
  }

  async storage(containerId: string, site: string): Promise<SiteStorageReading> {
    const raw = await this.bridge.call<{
      usageBytes?: number | null
      quotaBytes?: number | null
      origins?: string[]
    } | null>('site.storage', { containerId, site })
    return {
      usageBytes: typeof raw?.usageBytes === 'number' ? raw.usageBytes : null,
      quotaBytes: typeof raw?.quotaBytes === 'number' ? raw.quotaBytes : null,
      origins: Array.isArray(raw?.origins) ? raw.origins.map(String) : []
    }
  }

  async clearCookies(containerId: string, url: string): Promise<number> {
    const raw = await this.bridge.call<{ removed?: number } | null>('site.clearCookies', {
      containerId,
      url
    })
    return typeof raw?.removed === 'number' ? raw.removed : 0
  }

  async clearStorage(containerId: string, site: string, origins: string[]): Promise<void> {
    await this.bridge.call('site.clearStorage', { containerId, site, origins })
  }

  /**
   * The cookies each of `hosts` receives, attributes and values included (WebView's
   * `CookieManagerCompat.getCookieInfo`, `site.cookieInfo`), for sign-in sync on a jar that
   * cannot be listed whole. Null where this WebView lacks the feature: the phone then only takes
   * sign-ins in.
   */
  async probeCookies(containerId: string, hosts: string[]): Promise<PortableCookie[] | null> {
    if (!hosts.length) return []
    const raw = await this.bridge.call<{ host?: unknown; lines?: unknown }[] | null>(
      'site.cookieInfo',
      { containerId, hosts: hosts.slice(0, MAX_PROBE_HOSTS) }
    )
    if (!Array.isArray(raw)) return null
    const now = Date.now()
    const out = new Map<string, PortableCookie>()
    for (const entry of raw) {
      if (!entry || typeof entry.host !== 'string' || !Array.isArray(entry.lines)) continue
      for (const line of entry.lines) {
        const cookie = typeof line === 'string' ? parseCookieInfoLine(line, entry.host, now) : null
        if (cookie) out.set(cookieKey(cookie), cookie)
      }
    }
    return [...out.values()]
  }

  /**
   * Sign-ins from another device (`core/sync/signIns.ts`): the site's cookies cleared (each one
   * exactly, under its own domain and path, where the jar can be read by address; otherwise
   * what the site's own address receives), then each set from a `Set-Cookie` header
   * (`CookieManager` takes nothing else). `merge` sets without clearing.
   */
  async replaceSiteCookies(
    containerId: string,
    site: string,
    cookies: PortableCookie[],
    options: ReplaceSiteCookiesOptions = {}
  ): Promise<number> {
    const incoming = cookies.filter((c) => cookieOfSite(c, site))
    if (!options.merge) {
      const hosts = [
        site,
        `www.${site}`,
        ...(options.hosts ?? []),
        ...incoming.map((c) => c.domain)
      ]
        .map((h) => h.replace(/^\.+/, '').toLowerCase())
        .filter((h) => h === site || h.endsWith(`.${site}`))
      const present = await this.probeCookies(containerId, [...new Set(hosts)]).catch(() => null)
      if (present) {
        const wanted = new Set(incoming.map(cookieKey))
        const stale = present.filter(
          (c) => cookieOfSite(c, site) && isSignInCookie(c) && !wanted.has(cookieKey(c))
        )
        if (stale.length)
          await this.bridge.call('site.setCookies', {
            containerId,
            cookies: stale.map((c) => ({ url: cookieSetUrl(c), header: expiredHeader(c) }))
          })
      } else {
        await this.clearCookies(containerId, `https://${site}/`)
      }
    }
    if (!incoming.length) return 0
    const raw = await this.bridge.call<{ set?: number } | null>('site.setCookies', {
      containerId,
      cookies: incoming.map((c) => ({ url: cookieSetUrl(c), header: setCookieHeader(c) }))
    })
    return typeof raw?.set === 'number' ? raw.set : 0
  }
}

/** Addresses asked in one `site.cookieInfo` call. */
const MAX_PROBE_HOSTS = 2_000

/** A `Set-Cookie` header that removes `cookie` (same name, domain and path, expired). */
export function expiredHeader(cookie: PortableCookie): string {
  return setCookieHeader({ ...cookie, value: '', expirationDate: 1 })
}

/** One origin row as the core takes it; null for an entry without an origin. */
export function originReadingFromNative(
  raw: Partial<NativeOriginReading> | null
): SiteDataOriginReading | null {
  if (!raw || typeof raw.origin !== 'string' || !raw.origin) return null
  const cookies =
    typeof raw.cookies === 'number' && Number.isFinite(raw.cookies) ? Math.max(0, raw.cookies) : 0
  const usage =
    typeof raw.usageBytes === 'number' && Number.isFinite(raw.usageBytes)
      ? Math.max(0, raw.usageBytes)
      : null
  return { origin: raw.origin, cookies, usageBytes: usage }
}

export function cookieFromNative(raw: NativeCookie): SiteCookie {
  return {
    name: typeof raw.name === 'string' ? raw.name : '',
    domain: typeof raw.domain === 'string' ? raw.domain : '',
    path: '',
    secure: typeof raw.secure === 'boolean' ? raw.secure : null,
    httpOnly: null,
    session: null,
    size: typeof raw.size === 'number' && Number.isFinite(raw.size) ? Math.max(0, raw.size) : 0
  }
}
