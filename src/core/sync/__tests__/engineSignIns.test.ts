import { afterEach, describe, expect, it } from 'vitest'
import type { SiteDataHost } from '../../platform'
import {
  cookieKey,
  cookieOfSite,
  isSignInCookie,
  type PortableCookie
} from '../../../shared/portableCookie'
import { decryptJson, deriveSubkey } from '../crypto'
import { parseDocument, signInsName } from '../documents'
import { SIGN_INS_KEY_LABEL, type SignInsDocument } from '../signIns'
import { device, folderFiles, folderKey, setup, teardown, type Device } from './harness'

/**
 * Sign-in sync between two real engines over one folder: what a desktop and a laptop (or a
 * phone, which can only receive) do once both turn Sign-ins on.
 */

afterEach(teardown)

const YEAR = Math.floor(Date.now() / 1000) + 365 * 86_400

function cookie(domain: string, name: string, value: string): PortableCookie {
  return { name, value, domain, path: '/', secure: true, httpOnly: true, expirationDate: YEAR }
}

/** An engine's cookie jars, per container, in memory; `readable: false` is the phone. */
class FakeJar implements SiteDataHost {
  readonly jars = new Map<string, Map<string, PortableCookie>>()
  private listeners = new Set<() => void>()
  replaced = 0

  constructor(readonly readable = true) {}

  jar(container = 'default'): Map<string, PortableCookie> {
    let jar = this.jars.get(container)
    if (!jar) {
      jar = new Map()
      this.jars.set(container, jar)
    }
    return jar
  }

  put(c: PortableCookie, container = 'default'): void {
    this.jar(container).set(cookieKey(c), c)
    for (const l of this.listeners) l()
  }

  drop(site: string, container = 'default'): void {
    for (const [k, c] of this.jar(container))
      if (cookieOfSite(c, site)) this.jar(container).delete(k)
    for (const l of this.listeners) l()
  }

  values(site: string, container = 'default'): string[] {
    return [...this.jar(container).values()]
      .filter((c) => cookieOfSite(c, site))
      .map((c) => `${c.name}=${c.value}`)
      .sort()
  }

  async cookies(): Promise<never[]> {
    return []
  }
  async storage(): Promise<{ usageBytes: null; quotaBytes: null; origins: string[] }> {
    return { usageBytes: null, quotaBytes: null, origins: [] }
  }
  async clearCookies(): Promise<number> {
    return 0
  }
  async clearStorage(): Promise<void> {
    /* nothing stored */
  }

  get jarCookies(): SiteDataHost['jarCookies'] {
    return this.readable ? async (container) => [...this.jar(container).values()] : undefined
  }

  async replaceSiteCookies(
    container: string,
    site: string,
    cookies: PortableCookie[]
  ): Promise<number> {
    this.replaced += 1
    const jar = this.jar(container)
    for (const [k, c] of jar) if (cookieOfSite(c, site) && isSignInCookie(c)) jar.delete(k)
    for (const c of cookies) jar.set(cookieKey(c), c)
    return cookies.length
  }

  watchCookies(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }
}

async function pair(a: Device, b: Device): Promise<void> {
  await setup(a)
  await setup(b)
  if (b.engine.status().pendingMerge) await b.engine.confirmMerge(true)
}

async function rounds(...ds: Device[]): Promise<void> {
  for (let i = 0; i < 2; i++) {
    for (const d of ds) {
      await d.engine.syncNow()
      expect(d.engine.status().lastError).toBeNull()
    }
  }
}

function withSignIns(name: string, jar: FakeJar): Device {
  const d = device(name, { siteData: jar })
  d.engine.setScope({ signIns: true })
  return d
}

describe('sign-in sync, two engines', () => {
  it('is off by default: nothing about cookies leaves the device', async () => {
    const jarA = new FakeJar()
    jarA.put(cookie('github.com', 'user_session', 'SECRET-A'))
    const a = device('Desk', { siteData: jarA })
    const b = device('Laptop', { siteData: new FakeJar() })
    expect(a.engine.status().scope.signIns).toBe(false)
    await pair(a, b)
    await rounds(a, b)
    expect([...folderFiles('/drive').keys()].some((n) => n.includes('signins'))).toBe(false)
  })

  it('a sign-in on the desktop arrives on the laptop, and the folder holds only ciphertext', async () => {
    const jarA = new FakeJar()
    const jarB = new FakeJar()
    jarA.put(cookie('.github.com', 'logged_in', 'yes'))
    jarA.put(cookie('github.com', 'user_session', 'SECRET-A'))
    jarA.put(cookie('.github.com', '_ga', 'GA1.2.3'))
    const a = withSignIns('Desk', jarA)
    const b = withSignIns('Laptop', jarB)
    await pair(a, b)
    await rounds(a, b)
    expect(jarB.values('github.com')).toEqual(['logged_in=yes', 'user_session=SECRET-A'])
    expect(b.engine.status().signIns.lastReceivedCount).toBe(1)
    // The trackers stayed behind; the folder never saw a value.
    for (const text of folderFiles('/drive').values()) {
      expect(text).not.toContain('SECRET-A')
      expect(text).not.toContain('user_session')
    }
    // The document is sealed under the sign-ins key, not the sync key itself.
    const docText = folderFiles('/drive').get(signInsName(a.engine.status().deviceId))!
    const doc = parseDocument(docText)!
    const syncKey = await folderKey(doc.envelope.salt)
    await expect(decryptJson(syncKey, doc.envelope)).rejects.toThrow()
    const opened = await decryptJson<SignInsDocument>(
      await deriveSubkey(syncKey, SIGN_INS_KEY_LABEL),
      doc.envelope
    )
    expect(opened.sites.map((s) => s.site)).toEqual(['github.com'])
  })

  it('a later sign-in wins on both, a sign-out travels, and quiet rounds write nothing', async () => {
    const jarA = new FakeJar()
    const jarB = new FakeJar()
    jarA.put(cookie('x.com', 'sid', 'one'))
    jarA.put(cookie('y.com', 'sid', 'keep'))
    const a = withSignIns('Desk', jarA)
    const b = withSignIns('Laptop', jarB)
    await pair(a, b)
    await rounds(a, b)
    expect(jarB.values('x.com')).toEqual(['sid=one'])

    // Signed in again on the laptop: the desktop takes it.
    await new Promise((r) => setTimeout(r, 5))
    jarB.put(cookie('x.com', 'sid', 'two'))
    await rounds(b, a)
    expect(jarA.values('x.com')).toEqual(['sid=two'])

    // Quiet: nothing is rewritten and nothing re-applied.
    const before = new Map(folderFiles('/drive'))
    const replaced = jarA.replaced + jarB.replaced
    await rounds(a, b)
    expect(jarA.replaced + jarB.replaced).toBe(replaced)
    for (const [name, text] of folderFiles('/drive')) {
      if (name.includes('signins')) expect(text).toBe(before.get(name))
    }

    // Signed out of x.com on the desktop (y.com stays): the laptop is signed out too.
    await new Promise((r) => setTimeout(r, 5))
    jarA.drop('x.com')
    await rounds(a, b)
    expect(jarB.values('x.com')).toEqual([])
    expect(jarB.values('y.com')).toEqual(['sid=keep'])
  })

  it('a phone (cannot read its jar) receives and publishes nothing', async () => {
    const jarA = new FakeJar()
    const phoneJar = new FakeJar(false)
    jarA.put(cookie('x.com', 'sid', 'one'))
    const a = withSignIns('Desk', jarA)
    const phone = withSignIns('Pixel', phoneJar)
    await pair(a, phone)
    await rounds(a, phone)
    expect(phoneJar.values('x.com')).toEqual(['sid=one'])
    expect(folderFiles('/drive').has(signInsName(phone.engine.status().deviceId))).toBe(false)
    expect(phone.engine.status().signIns.canPublish).toBe(false)
  })

  it('a device with sign-ins off takes nothing in; turning it off removes its document', async () => {
    const jarA = new FakeJar()
    const jarB = new FakeJar()
    jarA.put(cookie('x.com', 'sid', 'one'))
    const a = withSignIns('Desk', jarA)
    const b = device('Laptop', { siteData: jarB })
    await pair(a, b)
    await rounds(a, b)
    expect(jarB.values('x.com')).toEqual([])
    const own = signInsName(a.engine.status().deviceId)
    expect(folderFiles('/drive').has(own)).toBe(true)
    a.engine.setScope({ signIns: false })
    await rounds(a)
    expect(folderFiles('/drive').has(own)).toBe(false)
  })

  it('a cookie change brings a round on its own', async () => {
    const jarA = new FakeJar()
    const a = withSignIns('Desk', jarA)
    await setup(a)
    await a.engine.syncNow()
    const own = signInsName(a.engine.status().deviceId)
    const before = folderFiles('/drive').get(own)
    jarA.put(cookie('z.com', 'sid', 'new'))
    // SIGN_IN_PUSH_MS is a few seconds; the test drives the timer.
    await new Promise((r) => setTimeout(r, 6_300))
    expect(folderFiles('/drive').get(own)).not.toBe(before)
  }, 10_000)
})
