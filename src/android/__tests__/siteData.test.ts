import { describe, expect, it } from 'vitest'
import type { Bridge } from '../bridge'
import { AndroidSiteData, cookieFromNative, originReadingFromNative } from '../siteData'
import { AndroidTabView } from '../views'

/** A bridge that records calls and answers each method from `answers`. */
function fakeBridge(answers: Record<string, unknown> = {}): {
  bridge: Bridge
  calls: Array<{ method: string; args: unknown }>
} {
  const calls: Array<{ method: string; args: unknown }> = []
  const bridge = {
    call: async (method: string, args: unknown) => {
      calls.push({ method, args })
      return answers[method] ?? null
    },
    send: (method: string, args: unknown) => {
      calls.push({ method, args })
    }
  } as unknown as Bridge
  return { bridge, calls }
}

describe('AndroidSiteData', () => {
  it('asks Kotlin for the cookies of a page and shapes its answer', async () => {
    const { bridge, calls } = fakeBridge({
      'site.cookies': [
        { name: 'AEC', domain: '.google.com', secure: true, size: 9 },
        { name: 'host_only', domain: 'www.google.com', secure: false, size: 12 },
        // A reading Kotlin could not classify keeps the unknowns unknown.
        { name: 'odd', domain: null, secure: null, size: 'x' }
      ]
    })
    const cookies = await new AndroidSiteData(bridge).cookies(
      'default',
      'https://www.google.com/search'
    )
    expect(calls[0]).toEqual({
      method: 'site.cookies',
      args: { containerId: 'default', url: 'https://www.google.com/search' }
    })
    expect(cookies).toEqual([
      {
        name: 'AEC',
        domain: '.google.com',
        path: '',
        secure: true,
        httpOnly: null,
        session: null,
        size: 9
      },
      {
        name: 'host_only',
        domain: 'www.google.com',
        path: '',
        secure: false,
        httpOnly: null,
        session: null,
        size: 12
      },
      { name: 'odd', domain: '', path: '', secure: null, httpOnly: null, session: null, size: 0 }
    ])
  })

  it('treats a missing or malformed cookie answer as no cookies', async () => {
    const { bridge } = fakeBridge({ 'site.cookies': { not: 'an array' } })
    expect(await new AndroidSiteData(bridge).cookies('default', 'https://a.example/')).toEqual([])
    const none = fakeBridge()
    expect(await new AndroidSiteData(none.bridge).cookies('default', 'https://a.example/')).toEqual(
      []
    )
    expect(cookieFromNative({ name: 'n', domain: 'd', secure: null, size: -3 }).size).toBe(0)
  })

  it('asks Kotlin for the origins with data, probing the ones the core knows of, and shapes its answer', async () => {
    const { bridge, calls } = fakeBridge({
      'site.listOrigins': [
        { origin: 'https://www.google.com', cookies: 4, usageBytes: 20480 },
        { origin: 'https://probe.example', cookies: 1, usageBytes: null },
        // Malformed readings are dropped or defaulted, never thrown.
        { origin: '', cookies: 3, usageBytes: 1 },
        { cookies: 3 },
        { origin: 'https://odd.example', cookies: 'many', usageBytes: -5 }
      ]
    })
    const rows = await new AndroidSiteData(bridge).listOrigins('work', ['https://probe.example'])
    expect(calls[0]).toEqual({
      method: 'site.listOrigins',
      args: { containerId: 'work', probe: ['https://probe.example'] }
    })
    expect(rows).toEqual([
      { origin: 'https://www.google.com', cookies: 4, usageBytes: 20480 },
      { origin: 'https://probe.example', cookies: 1, usageBytes: null },
      { origin: 'https://odd.example', cookies: 0, usageBytes: 0 }
    ])
    expect(await new AndroidSiteData(fakeBridge().bridge).listOrigins('default', [])).toEqual([])
    expect(originReadingFromNative(null)).toBeNull()
    expect(
      originReadingFromNative({ origin: 'https://a.example', cookies: -1, usageBytes: NaN })
    ).toEqual({
      origin: 'https://a.example',
      cookies: 0,
      usageBytes: null
    })
  })

  it('reads storage per site and defaults what Kotlin leaves out', async () => {
    const { bridge, calls } = fakeBridge({
      'site.storage': {
        usageBytes: 2048,
        quotaBytes: null,
        origins: ['https://www.google.com', 'https://accounts.google.com']
      }
    })
    const reading = await new AndroidSiteData(bridge).storage('work', 'google.com')
    expect(calls[0]).toEqual({
      method: 'site.storage',
      args: { containerId: 'work', site: 'google.com' }
    })
    expect(reading).toEqual({
      usageBytes: 2048,
      quotaBytes: null,
      origins: ['https://www.google.com', 'https://accounts.google.com']
    })
    const empty = await new AndroidSiteData(fakeBridge().bridge).storage('work', 'google.com')
    expect(empty).toEqual({ usageBytes: null, quotaBytes: null, origins: [] })
  })

  it('clears cookies and storage through the bridge', async () => {
    const { bridge, calls } = fakeBridge({ 'site.clearCookies': { removed: 4, remaining: 0 } })
    const data = new AndroidSiteData(bridge)
    expect(await data.clearCookies('default', 'https://www.google.com/')).toBe(4)
    await data.clearStorage('default', 'google.com', ['https://www.google.com'])
    expect(calls).toEqual([
      {
        method: 'site.clearCookies',
        args: { containerId: 'default', url: 'https://www.google.com/' }
      },
      {
        method: 'site.clearStorage',
        args: { containerId: 'default', site: 'google.com', origins: ['https://www.google.com'] }
      }
    ])
    expect(await new AndroidSiteData(fakeBridge().bridge).clearCookies('default', 'x')).toBe(0)
  })
})

describe('AndroidTabView.certificate', () => {
  it('shapes the WebView certificate and tolerates its absence', async () => {
    const { bridge, calls } = fakeBridge({
      'view.certificate': {
        subject: 'www.google.com',
        issuer: 'Google Trust Services',
        validFrom: 1_700_000_000_000,
        validTo: 1_710_000_000_000,
        protocol: null
      }
    })
    const view = new AndroidTabView('tab_1', bridge)
    expect(await view.certificate()).toEqual({
      subject: 'www.google.com',
      issuer: 'Google Trust Services',
      validFrom: 1_700_000_000_000,
      validTo: 1_710_000_000_000,
      protocol: null
    })
    expect(calls[0]).toEqual({ method: 'view.certificate', args: { tabId: 'tab_1' } })
    const plain = new AndroidTabView('tab_2', fakeBridge().bridge)
    expect(await plain.certificate()).toBe(null)
    const odd = new AndroidTabView(
      'tab_3',
      fakeBridge({ 'view.certificate': { validTo: 0 } }).bridge
    )
    expect(await odd.certificate()).toEqual({
      subject: '',
      issuer: '',
      validFrom: null,
      validTo: null,
      protocol: null
    })
  })
})

describe('AndroidSiteData and sign-in sync', () => {
  const YEAR_MS = Date.now() + 365 * 86_400_000
  const exp = new Date(YEAR_MS).toUTCString()

  it('reads the jar address by address from getCookieInfo lines, each cookie once', async () => {
    const { bridge, calls } = fakeBridge({
      'site.cookieInfo': [
        {
          host: 'github.com',
          lines: [
            `user_session=S; domain=github.com; path=/; expires=${exp}; secure; httponly`,
            `logged_in=yes; domain=.github.com; path=/; expires=${exp}`
          ]
        },
        {
          host: 'gist.github.com',
          lines: [`logged_in=yes; domain=.github.com; path=/; expires=${exp}`, 'junk']
        }
      ]
    })
    const cookies = await new AndroidSiteData(bridge).probeCookies('default', [
      'github.com',
      'gist.github.com'
    ])
    expect(calls[0]).toEqual({
      method: 'site.cookieInfo',
      args: { containerId: 'default', hosts: ['github.com', 'gist.github.com'] }
    })
    expect(
      cookies!.map((c) => `${c.domain}|${c.name}|${c.hostOnly ? 'host' : 'domain'}`).sort()
    ).toEqual(['.github.com|logged_in|domain', 'github.com|user_session|host'])
  })

  it('answers null where the WebView cannot read attributes', async () => {
    const { bridge } = fakeBridge({})
    expect(await new AndroidSiteData(bridge).probeCookies('default', ['a.com'])).toBeNull()
  })

  it('replaces a site exactly: each stale cookie expired under its own domain and path, the new ones set', async () => {
    const { bridge, calls } = fakeBridge({
      'site.cookieInfo': [
        {
          host: 'x.com',
          lines: [
            `old=1; domain=.x.com; path=/; expires=${exp}; secure`,
            `keep=1; domain=x.com; path=/; expires=${exp}`
          ]
        },
        { host: 'app.x.com', lines: [`deep=1; domain=app.x.com; path=/; expires=${exp}`] }
      ],
      'site.setCookies': { set: 1 }
    })
    const keep = {
      name: 'keep',
      value: 'NEW',
      domain: 'x.com',
      path: '/',
      secure: false,
      httpOnly: false,
      hostOnly: true
    }
    await new AndroidSiteData(bridge).replaceSiteCookies('default', 'x.com', [keep], {
      hosts: ['app.x.com', 'other.org']
    })
    const probe = calls.find((c) => c.method === 'site.cookieInfo')!.args as { hosts: string[] }
    expect(probe.hosts).toEqual(['x.com', 'www.x.com', 'app.x.com'])
    const sets = calls
      .filter((c) => c.method === 'site.setCookies')
      .map((c) => (c.args as { cookies: { url: string; header: string }[] }).cookies)
    expect(sets).toHaveLength(2)
    const expired = sets[0]!.map((c) => c.header).sort()
    expect(expired).toEqual([
      expect.stringMatching(/^deep=; Path=\/; Expires=Thu, 01 Jan 1970/),
      expect.stringMatching(/^old=; Domain=x\.com; Path=\/; Expires=Thu, 01 Jan 1970.*Secure/)
    ])
    expect(sets[1]).toEqual([{ url: 'http://x.com/', header: 'keep=NEW; Path=/' }])
  })

  it('a merge sets without clearing anything', async () => {
    const { bridge, calls } = fakeBridge({ 'site.setCookies': { set: 1 } })
    const c = { name: 'a', value: 'b', domain: '.x.com', path: '/', secure: true, httpOnly: true }
    await new AndroidSiteData(bridge).replaceSiteCookies('default', 'x.com', [c], { merge: true })
    expect(calls.map((x) => x.method)).toEqual(['site.setCookies'])
  })
})
