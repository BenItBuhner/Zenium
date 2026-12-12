import { describe, expect, it } from 'vitest'
import type { PortableCookie } from '../../../shared/portableCookie'
import {
  isSignInCookie,
  normalizeSite,
  parseCookieInfoLine,
  readPortableCookie,
  setCookieHeader,
  siteOfCookie
} from '../../../shared/portableCookie'
import {
  MAX_CLOCK_AHEAD_MS,
  PARTIAL_DOC_VERSION,
  TOMBSTONE_TTL_MS,
  emptySignInsState,
  probeHosts,
  rememberHosts,
  groupJar,
  hashCookies,
  readSignInsDocument,
  reconcile,
  settleApplied,
  signInKey,
  type SignInsDocument,
  type SignInsState,
  type SiteSignIn
} from '../signIns'

const NOW = Date.UTC(2026, 11, 12, 12, 0, 0)
const YEAR = Math.floor(NOW / 1000) + 365 * 86_400

function cookie(
  domain: string,
  name: string,
  value: string,
  extra: Partial<PortableCookie> = {}
): PortableCookie {
  return {
    name,
    value,
    domain,
    path: '/',
    secure: true,
    httpOnly: true,
    expirationDate: YEAR,
    ...extra
  }
}

function jar(...cookies: PortableCookie[]): Map<string, SiteSignIn> {
  return groupJar('default', cookies, NOW)
}

const DEFAULT = new Set(['default'])

function round(
  local: Map<string, SiteSignIn> | null,
  state: SignInsState,
  remotes: { deviceId: string; doc: SignInsDocument }[] = [],
  now = NOW,
  canApply = true
): ReturnType<typeof reconcile> {
  return reconcile({ local, state, remotes, containers: DEFAULT, canApply, now })
}

describe('portable cookies', () => {
  it('reads only well-formed, unexpired cookies, expiry cut to whole seconds', () => {
    expect(readPortableCookie({ name: 'a', value: 'b', domain: '' })).toBeNull()
    expect(
      readPortableCookie(
        { name: 'a', value: 'b', domain: 'x.com', expirationDate: NOW / 1000 - 5 },
        NOW
      )
    ).toBeNull()
    expect(readPortableCookie({ name: 'a', value: 'x'.repeat(5000), domain: 'x.com' })).toBeNull()
    expect(readPortableCookie({ name: 'a', value: 'b', domain: 'evil.com/path' })).toBeNull()
    const c = readPortableCookie(
      {
        name: 'a',
        value: 'b',
        domain: '.X.com',
        path: 'nope',
        expirationDate: YEAR + 0.75,
        sameSite: 'bogus'
      },
      NOW
    )
    expect(c).toEqual({
      name: 'a',
      value: 'b',
      domain: '.x.com',
      path: '/',
      secure: false,
      httpOnly: false,
      expirationDate: YEAR
    })
  })

  it('groups subdomains under the registrable site and leaves trackers out', () => {
    expect(siteOfCookie({ domain: '.mail.google.com' })).toBe('google.com')
    expect(siteOfCookie({ domain: 'www.bbc.co.uk' })).toBe('bbc.co.uk')
    expect(isSignInCookie({ name: '_ga' })).toBe(false)
    expect(isSignInCookie({ name: '_ga_ABC123' })).toBe(false)
    expect(isSignInCookie({ name: 'user_session' })).toBe(true)
    const grouped = jar(
      cookie('.github.com', 'logged_in', 'yes'),
      cookie('github.com', 'user_session', 's1', { hostOnly: true }),
      cookie('.github.com', '_ga', 'GA1.1.1'),
      cookie('api.github.com', 'x', '1')
    )
    expect([...grouped.keys()]).toEqual([signInKey('default', 'github.com')])
    expect(
      grouped
        .get('default|github.com')!
        .cookies.map((c) => c.name)
        .sort()
    ).toEqual(['logged_in', 'user_session', 'x'])
  })

  it('normalises sites as an agent might write them', () => {
    expect(normalizeSite('https://www.github.com/login')).toBe('github.com')
    expect(normalizeSite('.accounts.google.com')).toBe('google.com')
    expect(normalizeSite('not a site')).toBeNull()
  })

  it('writes a Set-Cookie header for an engine that takes only that', () => {
    expect(setCookieHeader(cookie('.x.com', 'sid', 'v', { sameSite: 'lax' }))).toBe(
      `sid=v; Domain=x.com; Path=/; Expires=${new Date(YEAR * 1000).toUTCString()}; Secure; HttpOnly; SameSite=Lax`
    )
    expect(
      setCookieHeader(cookie('x.com', 'sid', 'v', { hostOnly: true, expirationDate: undefined }))
    ).toBe('sid=v; Path=/; Secure; HttpOnly')
  })

  it('hashes by the day: a session that slides its expiry forward is no change', () => {
    const a = [cookie('x.com', 's', '1', { expirationDate: YEAR })]
    const b = [cookie('x.com', 's', '1', { expirationDate: YEAR + 60 })]
    const c = [cookie('x.com', 's', '2', { expirationDate: YEAR })]
    expect(hashCookies(a)).toBe(hashCookies(b))
    expect(hashCookies(a)).not.toBe(hashCookies(c))
    expect(hashCookies([])).toBe('')
  })
})

describe('reconcile', () => {
  it('seeds what a device already held at time 0, and publishes it', () => {
    const r = round(jar(cookie('x.com', 's', '1')), emptySignInsState())
    expect(r.state.seeded).toBe(true)
    expect(r.state.sites['default|x.com']!.changedAt).toBe(0)
    expect(r.publish!.sites).toHaveLength(1)
    expect(r.apply).toEqual([])
  })

  it('a new device receives every site it lacks, and keeps its own copy of a site both held at the start', () => {
    const a = round(jar(cookie('x.com', 's', 'A'), cookie('y.com', 's', 'A')), emptySignInsState())
    const b = round(jar(cookie('x.com', 's', 'B')), emptySignInsState(), [
      { deviceId: 'a', doc: a.publish! }
    ])
    expect(b.apply.map((e) => e.site)).toEqual(['y.com'])
    expect(b.publish!.sites.find((e) => e.site === 'x.com')!.cookies[0]!.value).toBe('B')
  })

  it('a later sign-in anywhere wins everywhere, and is not bounced back', () => {
    let a = round(jar(cookie('x.com', 's', 'old')), emptySignInsState())
    let b = round(jar(cookie('x.com', 's', 'old')), emptySignInsState())
    // A signs in again.
    a = round(jar(cookie('x.com', 's', 'new')), a.state, [], NOW + 1000)
    expect(a.state.sites['default|x.com']!.changedAt).toBe(NOW + 1000)
    b = round(
      jar(cookie('x.com', 's', 'old')),
      b.state,
      [{ deviceId: 'a', doc: a.publish! }],
      NOW + 2000
    )
    expect(b.apply).toHaveLength(1)
    expect(b.apply[0]!.cookies[0]!.value).toBe('new')
    // B's jar now holds the new cookie: settle, then the next round is quiet on both sides.
    const settled = settleApplied(b.state, b.apply, jar(cookie('x.com', 's', 'new')))
    const b2 = round(
      jar(cookie('x.com', 's', 'new')),
      settled,
      [{ deviceId: 'a', doc: a.publish! }],
      NOW + 3000
    )
    expect(b2.apply).toEqual([])
    expect(b2.state.sites['default|x.com']!.changedAt).toBe(NOW + 1000)
    const a2 = round(
      jar(cookie('x.com', 's', 'new')),
      a.state,
      [{ deviceId: 'b', doc: b2.publish! }],
      NOW + 4000
    )
    expect(a2.apply).toEqual([])
  })

  it('a sign-out of one site travels as a tombstone and clears it on the others', () => {
    let a = round(jar(cookie('x.com', 's', '1'), cookie('y.com', 's', '1')), emptySignInsState())
    a = round(jar(cookie('y.com', 's', '1')), a.state, [], NOW + 1000)
    expect(a.state.sites['default|x.com']).toEqual({ hash: '', changedAt: NOW + 1000 })
    expect(a.publish!.sites.find((e) => e.site === 'x.com')!.cookies).toEqual([])
    const b = round(
      jar(cookie('x.com', 's', '1'), cookie('y.com', 's', '1')),
      emptySignInsState(),
      [{ deviceId: 'a', doc: a.publish! }]
    )
    expect(b.apply).toEqual([
      { container: 'default', site: 'x.com', changedAt: NOW + 1000, cookies: [] }
    ])
  })

  it('a jar emptied wholesale (clear browsing data) signs nobody else out', () => {
    const many = Array.from({ length: 8 }, (_, i) => cookie(`s${i}.com`, 's', '1'))
    let a = round(jar(...many), emptySignInsState())
    a = round(jar(), a.state, [], NOW + 1000)
    expect(Object.keys(a.state.sites)).toEqual([])
    expect(a.publish!.sites).toEqual([])
    // …and the cleared device gets them back from a peer.
    const b = round(jar(...many), emptySignInsState())
    const a2 = round(jar(), a.state, [{ deviceId: 'b', doc: b.publish! }], NOW + 2000)
    expect(a2.apply).toHaveLength(8)
  })

  it('forgets tombstones after their time', () => {
    let a = round(jar(cookie('x.com', 's', '1'), cookie('y.com', 's', '1')), emptySignInsState())
    a = round(jar(cookie('y.com', 's', '1')), a.state, [], NOW + 1000)
    a = round(jar(cookie('y.com', 's', '1')), a.state, [], NOW + 1000 + TOMBSTONE_TTL_MS + 1)
    expect(a.state.sites['default|x.com']).toBeUndefined()
  })

  it('a phone (cannot read its jar) takes sign-ins in and publishes nothing', () => {
    const a = round(jar(cookie('x.com', 's', '1')), emptySignInsState())
    const phone = round(null, emptySignInsState(), [{ deviceId: 'a', doc: a.publish! }])
    expect(phone.publish).toBeNull()
    expect(phone.apply).toHaveLength(1)
    const again = round(null, phone.state, [{ deviceId: 'a', doc: a.publish! }])
    expect(again.apply).toEqual([])
  })

  it('applies nothing to a container this device does not have, nor on a host that cannot set cookies', () => {
    const a = reconcile({
      local: groupJar('work', [cookie('x.com', 's', '1')], NOW),
      state: emptySignInsState(),
      remotes: [],
      containers: new Set(['work']),
      canApply: true,
      now: NOW
    })
    expect(round(jar(), emptySignInsState(), [{ deviceId: 'a', doc: a.publish! }]).apply).toEqual(
      []
    )
    expect(
      round(jar(), emptySignInsState(), [{ deviceId: 'a', doc: a.publish! }], NOW, false).apply
    ).toEqual([])
  })

  it('two peers with the same time: the same winner on every device', () => {
    const doc = (v: string): SignInsDocument => ({
      v: 1,
      sites: [
        { container: 'default', site: 'x.com', changedAt: 5, cookies: [cookie('x.com', 's', v)] }
      ]
    })
    const one = round(jar(), emptySignInsState(), [
      { deviceId: 'a', doc: doc('A') },
      { deviceId: 'b', doc: doc('B') }
    ])
    const two = round(jar(), emptySignInsState(), [
      { deviceId: 'b', doc: doc('B') },
      { deviceId: 'a', doc: doc('A') }
    ])
    expect(one.apply[0]!.cookies[0]!.value).toBe('B')
    expect(two.apply[0]!.cookies[0]!.value).toBe('B')
  })
})

describe('a peer document is read defensively', () => {
  it('drops a cookie planted outside its entry’s site, malformed entries and unknown versions', () => {
    expect(readSignInsDocument({ v: 3, sites: [] })).toBeNull()
    expect(readSignInsDocument({ v: 2, sites: [] })).toEqual({ v: 2, partial: true, sites: [] })
    expect(readSignInsDocument(null)).toBeNull()
    const doc = readSignInsDocument(
      {
        v: 1,
        sites: [
          {
            container: 'default',
            site: 'x.com',
            changedAt: 1,
            cookies: [cookie('x.com', 'ok', '1'), cookie('bank.com', 'planted', '1')]
          },
          { container: 'default', site: 'y.com', changedAt: -1, cookies: [] },
          { container: '', site: 'z.com', changedAt: 1, cookies: [] },
          'junk'
        ]
      },
      NOW
    )
    expect(doc!.sites).toHaveLength(1)
    expect(doc!.sites[0]!.cookies.map((c) => c.name)).toEqual(['ok'])
  })

  it('an entry whose cookies all expired on the way is not read as a sign-out', () => {
    const doc = readSignInsDocument(
      {
        v: 1,
        sites: [
          {
            container: 'default',
            site: 'x.com',
            changedAt: 1,
            cookies: [cookie('x.com', 's', '1', { expirationDate: NOW / 1000 - 10 })]
          }
        ]
      },
      NOW
    )
    expect(doc!.sites).toEqual([])
  })
})

describe('cookies that could write a header of their own are refused', () => {
  it('a ; or a line break in a name, value or path, or = in a name, is not carried', () => {
    const base = { name: 'sid', value: 'v', domain: 'x.com', path: '/' }
    expect(readPortableCookie(base, NOW)).not.toBeNull()
    for (const bad of [
      { value: 'v; Domain=evil.com' },
      { value: 'v\r\nSet-Cookie: x=1' },
      { name: 'a;b' },
      { name: 'a=b' },
      { name: 'a\u0000' },
      { path: '/; Domain=evil.com' }
    ])
      expect(readPortableCookie({ ...base, ...bad }, NOW)).toBeNull()
    // So the Set-Cookie header the phone is handed holds exactly one pair.
    const header = setCookieHeader(readPortableCookie(base, NOW)!)
    expect(header.split(';')[0]).toBe('sid=v')
  })
})

describe('the phone’s cookie lines (WebView getCookieInfo)', () => {
  const exp = new Date((YEAR - 10) * 1000).toUTCString()
  it('reads domain and host-only cookies with their attributes', () => {
    expect(
      parseCookieInfoLine(
        `SID=abc; domain=.google.com; path=/; expires=${exp}; secure; httponly; samesite=lax`,
        'mail.google.com',
        NOW
      )
    ).toEqual({
      name: 'SID',
      value: 'abc',
      domain: '.google.com',
      path: '/',
      secure: true,
      httpOnly: true,
      sameSite: 'lax',
      expirationDate: YEAR - 10
    })
    expect(
      parseCookieInfoLine('s=1; domain=mail.google.com; path=/u', 'mail.google.com', NOW)
    ).toEqual({
      name: 's',
      value: '1',
      domain: 'mail.google.com',
      path: '/u',
      secure: false,
      httpOnly: false,
      hostOnly: true
    })
    expect(parseCookieInfoLine('n=2; samesite=none', 'a.com', NOW)).toMatchObject({
      domain: 'a.com',
      hostOnly: true,
      sameSite: 'no_restriction'
    })
  })

  it('leaves out nameless, partitioned, expired and foreign cookies', () => {
    expect(parseCookieInfoLine('justavalue', 'a.com', NOW)).toBeNull()
    expect(parseCookieInfoLine('p=1; domain=.a.com; partitioned', 'a.com', NOW)).toBeNull()
    expect(
      parseCookieInfoLine(`e=1; expires=${new Date(NOW - 1000).toUTCString()}`, 'a.com', NOW)
    ).toBeNull()
    // A line naming a domain the address would not receive (a confused or hostile reader).
    expect(parseCookieInfoLine('x=1; domain=.bank.com', 'a.com', NOW)).toBeNull()
    expect(parseCookieInfoLine('x=1; domain=other.a.com', 'a.com', NOW)).toBeNull()
  })
})

describe('clocks and partial documents', () => {
  it('a peer’s site stamped far ahead of this clock waits; one a little ahead is taken', () => {
    const entry = (changedAt: number): SignInsDocument => ({
      v: 1,
      sites: [
        { container: 'default', site: 'x.com', changedAt, cookies: [cookie('x.com', 's', '1')] }
      ]
    })
    expect(readSignInsDocument(entry(NOW + MAX_CLOCK_AHEAD_MS + 1), NOW)!.sites).toEqual([])
    expect(readSignInsDocument(entry(NOW + 60_000), NOW)!.sites).toHaveLength(1)
  })

  it('a change here beats what was taken in, even when this clock is behind', () => {
    const ahead = NOW + 30 * 60_000
    const peer: SignInsDocument = {
      v: 1,
      sites: [
        {
          container: 'default',
          site: 'x.com',
          changedAt: ahead,
          cookies: [cookie('x.com', 's', 'peer')]
        }
      ]
    }
    const first = round(jar(), emptySignInsState(), [{ deviceId: 'b', doc: peer }])
    expect(first.apply).toHaveLength(1)
    // Signed in again here, a minute later by this (slow) clock.
    const second = round(
      jar(cookie('x.com', 's', 'mine')),
      first.state,
      [{ deviceId: 'b', doc: peer }],
      NOW + 60_000
    )
    const mine = second.publish!.sites.find((s) => s.site === 'x.com')!
    expect(mine.changedAt).toBeGreaterThan(ahead)
    expect(second.apply).toEqual([])
  })

  it('a partial device writes a partial document, and its sites are merged elsewhere – sign-outs are not', () => {
    const seeded = round(jar(), emptySignInsState())
    const phone = reconcile({
      local: jar(cookie('x.com', 's', 'phone')),
      state: seeded.state,
      remotes: [],
      containers: DEFAULT,
      canApply: true,
      partial: true,
      now: NOW + 1
    })
    expect(phone.publish).toMatchObject({ v: PARTIAL_DOC_VERSION, partial: true })
    const read = readSignInsDocument(JSON.parse(JSON.stringify(phone.publish)), NOW + 2)!
    const desk = round(jar(), seeded.state, [{ deviceId: 'p', doc: read }], NOW + 2)
    expect(desk.apply).toEqual([expect.objectContaining({ site: 'x.com', merge: true })])
    // Merged into a jar that also held a cookie of its own: what the desk keeps afterwards.
    const merged = jar(cookie('x.com', 's', 'phone'), cookie('x.com', 'other', 'desk'))
    const settled = settleApplied(desk.state, desk.apply, merged)
    const out: SignInsDocument = {
      v: PARTIAL_DOC_VERSION,
      partial: true,
      sites: [{ container: 'default', site: 'x.com', changedAt: NOW + 5, cookies: [] }]
    }
    const signedOut = round(merged, settled, [{ deviceId: 'p', doc: out }], NOW + 6)
    expect(signedOut.apply).toEqual([expect.objectContaining({ site: 'x.com', cookies: [] })])
    expect(signedOut.apply[0]!.merge).toBeFalsy()
  })

  it('a partial device asks every host a known site lives on, however many', () => {
    let state = round(jar(cookie('.a.com', 's', '1')), emptySignInsState()).state
    state = rememberHosts(state, [
      {
        container: 'default',
        site: 'a.com',
        changedAt: 0,
        cookies: [cookie('deep.app.a.com', 'h', '1', { hostOnly: true })]
      }
    ])
    const hosts = probeHosts(state, ['default', 'work'], [], ['news.b.org'], 0)
    // The limit bounds the extra hosts only: the known site's own hosts are always asked.
    expect(hosts.get('default')).toEqual(
      expect.arrayContaining(['a.com', 'www.a.com', 'deep.app.a.com'])
    )
    expect(hosts.get('default')).not.toContain('news.b.org')
    expect(probeHosts(state, ['default'], [], ['news.b.org']).get('default')).toContain(
      'news.b.org'
    )
  })
})
