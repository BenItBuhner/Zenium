import {
  cookieKey,
  isSignInCookie,
  readPortableCookie,
  siteOfCookie,
  type PortableCookie
} from '../../shared/portableCookie'
import { sha1Hex } from './sha1'

/**
 * Sign-ins across devices: the cookies that keep the user signed in to sites, carried from one
 * of their browsers to the others inside the sync folder's end-to-end encryption.
 *
 * Each device writes one document (`<deviceId>.signins.zenpage`, under a key of its own derived
 * from the sync key, `SIGN_INS_KEY_LABEL`): for every site of every container, the cookies it
 * holds there and when that site last changed on any device. A site is the unit – the cookies of
 * `github.com` and its subdomains move together, so a sign-in never arrives half-done – and the
 * newest change of a site wins everywhere, the way the record set's last-writer-wins works.
 *
 * The rules that keep it calm and safe:
 * - What a device held when sign-ins were first turned on is its own: such a site carries time
 *   0, so it never overwrites another device's copy of the same site, while a site the device
 *   lacks arrives whole. A later sign-in (or out) anywhere is a real change and goes everywhere.
 * - Analytics and ad cookies are left out (`isSignInCookie`): they change on every page load,
 *   sign nobody in, and would rewrite the document all day.
 * - Expiry is compared by the day, so a site that slides its session forward on each visit is
 *   not a new sign-in each time.
 * - Signing out of one site (its cookies gone while others stay) signs it out on every device:
 *   the site stays in the document with no cookies (a tombstone, kept `TOMBSTONE_TTL_MS`). A
 *   jar emptied wholesale – "Clear browsing data", clear-on-exit – is NOT carried: the device
 *   forgets those sites and receives them again, rather than signing every device out.
 * - Applying an incoming site adopts its time, so the next round neither republishes it as a
 *   change of this device's nor bounces it back.
 */

export const SIGN_INS_DOC_VERSION = 1
/** The label the sign-ins key is derived under from the sync key (`deriveSubkey`). */
export const SIGN_INS_KEY_LABEL = 'zenium sign-ins v1'
/** How long a signed-out site is remembered, so a device that was away still hears of it. */
export const TOMBSTONE_TTL_MS = 30 * 86_400_000
/** Sites per device document, and cookies per site: what a real profile never reaches. */
export const MAX_SITES = 5_000
export const MAX_COOKIES_PER_SITE = 200
/**
 * A jar reset rather than sign-outs: at least this many sites gone in one look, and at least
 * half of what the device held (`RESET_SHARE`) – or the container emptied of every site.
 */
const RESET_MIN_SITES = 5
const RESET_SHARE = 0.5
const DAY_S = 86_400

/** One site's sign-in in one container, as a device publishes it. `cookies: []` is a sign-out. */
export interface SiteSignIn {
  container: string
  site: string
  /** Wall-clock ms of the site's last change on any device; 0 for a site held since the start. */
  changedAt: number
  cookies: PortableCookie[]
}

export interface SignInsDocument {
  v: typeof SIGN_INS_DOC_VERSION
  sites: SiteSignIn[]
}

/** What this device knows of one site: the fingerprint of its cookies ('' = signed out) and its time. */
export interface SignInState {
  hash: string
  changedAt: number
}

export interface SignInsState {
  /** Whether the jar was read once (the seed): sites found later are new sign-ins. */
  seeded: boolean
  sites: Record<string, SignInState>
}

export function emptySignInsState(): SignInsState {
  return { seeded: false, sites: {} }
}

/** A site's key in the state and the documents. */
export function signInKey(container: string, site: string): string {
  return `${container}|${site}`
}

/** The cookies of a jar this device carries, by site: sign-in cookies only, sorted, capped. */
export function groupJar(
  container: string,
  jar: readonly unknown[],
  now = Date.now()
): Map<string, SiteSignIn> {
  const out = new Map<string, SiteSignIn>()
  for (const raw of jar) {
    const cookie = readPortableCookie(raw, now)
    if (!cookie || !isSignInCookie(cookie)) continue
    const site = siteOfCookie(cookie)
    if (!site) continue
    const key = signInKey(container, site)
    let entry = out.get(key)
    if (!entry) {
      entry = { container, site, changedAt: 0, cookies: [] }
      out.set(key, entry)
    }
    if (entry.cookies.length < MAX_COOKIES_PER_SITE) entry.cookies.push(cookie)
  }
  for (const entry of out.values()) entry.cookies = sortCookies(entry.cookies)
  return out
}

function sortCookies(cookies: PortableCookie[]): PortableCookie[] {
  const seen = new Map<string, PortableCookie>()
  for (const c of cookies) seen.set(cookieKey(c), c)
  return [...seen.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, c]) => c)
}

/** The fingerprint of a site's cookies; '' for none. Expiry counts by the day. */
export function hashCookies(cookies: readonly PortableCookie[]): string {
  if (!cookies.length) return ''
  const canonical = sortCookies([...cookies]).map((c) => [
    c.domain,
    c.path,
    c.name,
    c.value,
    c.secure ? 1 : 0,
    c.httpOnly ? 1 : 0,
    c.sameSite ?? '',
    c.hostOnly ? 1 : 0,
    c.expirationDate === undefined ? -1 : Math.floor(c.expirationDate / DAY_S)
  ])
  return sha1Hex(JSON.stringify(canonical))
}

/** A peer's document as this build reads it; null for anything else. Bad entries are dropped. */
export function readSignInsDocument(raw: unknown, now = Date.now()): SignInsDocument | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  if (r.v !== SIGN_INS_DOC_VERSION || !Array.isArray(r.sites)) return null
  const sites: SiteSignIn[] = []
  for (const s of r.sites.slice(0, MAX_SITES)) {
    if (!s || typeof s !== 'object') continue
    const e = s as Record<string, unknown>
    if (typeof e.container !== 'string' || !e.container || typeof e.site !== 'string' || !e.site)
      continue
    if (typeof e.changedAt !== 'number' || !Number.isFinite(e.changedAt) || e.changedAt < 0)
      continue
    if (!Array.isArray(e.cookies)) continue
    const cookies: PortableCookie[] = []
    for (const c of e.cookies.slice(0, MAX_COOKIES_PER_SITE)) {
      const cookie = readPortableCookie(c, now)
      // A cookie outside its site's domain would let one site's entry plant cookies on another.
      if (cookie && siteOfCookie(cookie) === e.site) cookies.push(cookie)
    }
    // An entry whose cookies all expired on the way is a sign-out only if it said so.
    if (!cookies.length && e.cookies.length) continue
    sites.push({ container: e.container, site: e.site, changedAt: e.changedAt, cookies })
  }
  return { v: SIGN_INS_DOC_VERSION, sites }
}

export interface ReconcileInput {
  /**
   * This device's jar grouped by site (`groupJar` over each container it reads), or null when
   * the host cannot read its jar (the phone: it can set cookies, not list them) – such a device
   * takes sign-ins in and publishes none.
   */
  local: Map<string, SiteSignIn> | null
  state: SignInsState
  /** The other devices' documents. */
  remotes: readonly { deviceId: string; doc: SignInsDocument }[]
  /** The containers that exist here: a site of another container is not applied. */
  containers: ReadonlySet<string>
  /** Whether this host can set cookies. */
  canApply: boolean
  now: number
}

export interface ReconcileResult {
  state: SignInsState
  /** Sites to replace in this device's jar (no cookies: clear the site's sign-in). */
  apply: SiteSignIn[]
  /** This device's document, or null when it publishes none. */
  publish: SignInsDocument | null
}

/** One round: this device's changes noticed, the newest copy of each site taken in, the document built. */
export function reconcile(input: ReconcileInput): ReconcileResult {
  const { local, now } = input
  const sites: Record<string, SignInState> = { ...input.state.sites }
  const seeded = input.state.seeded

  if (local) {
    for (const [key, entry] of local) {
      const hash = hashCookies(entry.cookies)
      const known = sites[key]
      if (!known) sites[key] = { hash, changedAt: seeded ? now : 0 }
      else if (known.hash !== hash) sites[key] = { hash, changedAt: now }
    }
    // Sites that were here and are gone: sign-outs, or a jar reset (see the module note).
    const live = Object.entries(sites).filter(([, s]) => s.hash !== '')
    const gone = live.filter(([key]) => !local.has(key)).map(([key]) => key)
    if (gone.length) {
      const containersGone = new Set<string>()
      for (const [key] of live) containersGone.add(key.slice(0, key.indexOf('|')))
      for (const key of local.keys()) containersGone.delete(key.slice(0, key.indexOf('|')))
      const reset =
        (gone.length >= RESET_MIN_SITES && gone.length >= live.length * RESET_SHARE) ||
        gone.some((key) => containersGone.has(key.slice(0, key.indexOf('|'))))
      for (const key of gone) {
        if (reset) delete sites[key]
        else sites[key] = { hash: '', changedAt: now }
      }
    }
  }
  for (const [key, s] of Object.entries(sites)) {
    if (s.hash === '' && now - s.changedAt > TOMBSTONE_TTL_MS) delete sites[key]
  }

  // The newest copy of each site among the peers.
  const best = new Map<string, { entry: SiteSignIn; deviceId: string }>()
  for (const { deviceId, doc } of input.remotes) {
    for (const entry of doc.sites) {
      if (now - entry.changedAt > TOMBSTONE_TTL_MS && !entry.cookies.length) continue
      const key = signInKey(entry.container, entry.site)
      const prev = best.get(key)
      if (
        !prev ||
        entry.changedAt > prev.entry.changedAt ||
        (entry.changedAt === prev.entry.changedAt && deviceId > prev.deviceId)
      )
        best.set(key, { entry, deviceId })
    }
  }

  const apply: SiteSignIn[] = []
  for (const [key, { entry }] of best) {
    if (!input.canApply || !input.containers.has(entry.container)) continue
    const hash = hashCookies(entry.cookies)
    const known = sites[key]
    if (!known) {
      // A site this device does not hold: take a sign-in, note a sign-out.
      sites[key] = { hash, changedAt: entry.changedAt }
      if (hash !== '') apply.push(entry)
      continue
    }
    if (entry.changedAt <= known.changedAt) continue
    sites[key] = { hash, changedAt: entry.changedAt }
    if (hash !== known.hash) apply.push(entry)
  }

  let publish: SignInsDocument | null = null
  if (local) {
    const out: SiteSignIn[] = []
    for (const key of Object.keys(sites).sort()) {
      const s = sites[key]!
      const bar = key.indexOf('|')
      const container = key.slice(0, bar)
      const site = key.slice(bar + 1)
      if (s.hash === '') {
        out.push({ container, site, changedAt: s.changedAt, cookies: [] })
        continue
      }
      const applied = apply.find((a) => signInKey(a.container, a.site) === key)
      const cookies = applied ? applied.cookies : local.get(key)?.cookies
      if (cookies?.length) out.push({ container, site, changedAt: s.changedAt, cookies })
      if (out.length >= MAX_SITES) break
    }
    publish = { v: SIGN_INS_DOC_VERSION, sites: out }
  }

  return { state: { seeded: seeded || local !== null, sites }, apply, publish }
}

/**
 * After the applied sites landed: the jar read again, and each applied site's fingerprint set
 * to what the engine actually kept (it may refuse a cookie, or store an attribute its own way),
 * under the time the change carried – so the next round sees no change of this device's.
 */
export function settleApplied(
  state: SignInsState,
  applied: readonly SiteSignIn[],
  after: Map<string, SiteSignIn> | null
): SignInsState {
  if (!after || !applied.length) return state
  const sites = { ...state.sites }
  for (const entry of applied) {
    const key = signInKey(entry.container, entry.site)
    const known = sites[key]
    if (!known) continue
    const kept = after.get(key)
    sites[key] = { hash: kept ? hashCookies(kept.cookies) : '', changedAt: known.changedAt }
  }
  return { ...state, sites }
}

/** How many sites a device holds a sign-in for (for the settings row). */
export function signedInSites(state: SignInsState): number {
  return Object.values(state.sites).filter((s) => s.hash !== '').length
}
