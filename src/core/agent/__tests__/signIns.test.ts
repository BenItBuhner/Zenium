import { describe, expect, it } from 'vitest'
import type { Browser } from '../../browser'
import type { SecretStore, SiteDataHost } from '../../platform'
import { cookieKey, cookieOfSite, type PortableCookie } from '../../../shared/portableCookie'
import type { AgentSession } from '../service'
import type { ToolContext } from '../tools'
import type { ToolResult } from '../protocol'
import { SIGN_INS_DISABLED, zenSignIns } from '../signInTool'
import nacl from 'tweetnacl'
import {
  BUNDLE_TTL_MS,
  deviceKey,
  openBundle,
  publicKeyText,
  readPublicKey,
  sealToDevices,
  sealToKey,
  type SignInBundle
} from '../signInTransfer'
import { fakeBrowser, textOf } from './fakeBrowser'

const YEAR = Math.floor(Date.now() / 1000) + 365 * 86_400
const SYNC_KEY = new Uint8Array(32).fill(4)

function cookie(domain: string, name: string, value: string): PortableCookie {
  return { name, value, domain, path: '/', secure: true, httpOnly: true, expirationDate: YEAR }
}

function secrets(): SecretStore & { values: Map<string, string> } {
  const values = new Map<string, string>()
  return {
    values,
    get: async (k) => values.get(k) ?? null,
    set: async (k, v) => void values.set(k, v),
    delete: async (k) => void values.delete(k)
  }
}

/** A browser as `zen_signins` sees it: a jar, a secret store, a sync key (or none), toasts. */
interface TestBrowser {
  jar: Map<string, PortableCookie>
  toasts: string[]
  /** The questions put to the user (`dialogs.confirm`), by message. */
  asked: string[]
  /** The detail line under each question, in the same order. */
  details: string[]
  store: SecretStore & { values: Map<string, string> }
  run: (args: Record<string, unknown>) => Promise<ToolResult>
}

function browserWith(opts: {
  jar?: PortableCookie[]
  syncKey?: Uint8Array | null
  name?: string
  /** The user's answer to every question (default: Allow). */
  answer?: boolean
  /** A phone: reads its jar address by address (`probeCookies`), visited hosts from history. */
  phone?: { visited: string[] }
}): TestBrowser {
  const jar = new Map<string, PortableCookie>()
  for (const c of opts.jar ?? []) jar.set(cookieKey(c), c)
  const toasts: string[] = []
  const store = secrets()
  const asked: string[] = []
  const details: string[] = []
  const receives = (c: PortableCookie, host: string): boolean => {
    const d = c.domain.replace(/^\./, '')
    return c.hostOnly ? d === host : host === d || host.endsWith(`.${d}`)
  }
  const siteData: Partial<SiteDataHost> = {
    ...(opts.phone
      ? {
          probeCookies: async (_container: string, hosts: string[]) =>
            [...jar.values()].filter((c) => hosts.some((h) => receives(c, h)))
        }
      : { jarCookies: async () => [...jar.values()] }),
    replaceSiteCookies: async (_container, site, cookies) => {
      for (const [k, c] of jar) if (cookieOfSite(c, site)) jar.delete(k)
      for (const c of cookies) jar.set(cookieKey(c), c)
      return cookies.length
    }
  }
  const browser = {
    platform: {
      siteData,
      secrets: store,
      dialogs: {
        confirm: async ({ message, detail }: { message: string; detail?: string }) => {
          asked.push(message)
          details.push(detail ?? '')
          return opts.answer ?? true
        }
      }
    },
    history: {
      recent: () => (opts.phone?.visited ?? []).map((h) => ({ url: `https://${h}/x` }))
    },
    state: { model: { containers: [{ id: 'work', name: 'Work' }] } },
    sync: {
      status: () => ({ deviceName: opts.name ?? 'Desk' }),
      subkey: async () => (opts.syncKey === undefined ? SYNC_KEY : opts.syncKey)
    },
    toast: (message: string) => void toasts.push(message)
  } as unknown as Browser
  const ctx: ToolContext = {
    browser,
    agents: {} as never,
    session: { name: 'Claude' } as AgentSession
  }
  const run = (args: Record<string, unknown>): Promise<ToolResult> => zenSignIns.run(ctx, args)
  return { jar, toasts, asked, details, store, run }
}

const bundleOf = (out: string): string => out.split('\n')[0]!

describe('zen_signins: an agent carries a sign-in without seeing it', () => {
  it('desktop → laptop through the user’s sync: the agent’s text never holds a cookie', async () => {
    const desk = browserWith({
      jar: [cookie('github.com', 'user_session', 'SECRET'), cookie('.github.com', '_ga', 'x')]
    })
    const laptop = browserWith({ name: 'Laptop' })
    expect(textOf(await desk.run({ action: 'list' }))).toBe('- github.com (1 cookie)')
    const exported = textOf(await desk.run({ action: 'export', site: 'https://www.github.com/x' }))
    expect(exported).not.toContain('SECRET')
    expect(exported).not.toContain('user_session')
    expect(desk.toasts).toEqual(['AI agent "Claude" exported your sign-in to github.com'])
    const imported = textOf(await laptop.run({ action: 'import', bundle: bundleOf(exported) }))
    expect(imported).toContain('Signed in to github.com: 1 of 1')
    expect([...laptop.jar.values()].map((c) => c.value)).toEqual(['SECRET'])
    expect(laptop.toasts[0]).toContain('signed this browser in to github.com (from Desk)')
  })

  it('a browser outside the sync cannot open a devices bundle', async () => {
    const desk = browserWith({ jar: [cookie('x.com', 's', '1')] })
    const stranger = browserWith({ syncKey: new Uint8Array(32).fill(9) })
    const unsynced = browserWith({ syncKey: null })
    const exported = bundleOf(textOf(await desk.run({ action: 'export', site: 'x.com' })))
    expect(textOf(await stranger.run({ action: 'import', bundle: exported }))).toContain(
      'other devices'
    )
    expect(textOf(await unsynced.run({ action: 'import', bundle: exported }))).toContain(
      'other devices'
    )
    expect(stranger.jar.size).toBe(0)
  })

  it('sealed to one browser’s key: only that browser opens it, and the key is made on first use', async () => {
    const desk = browserWith({ jar: [cookie('x.com', 's', '1')], syncKey: null })
    const target = browserWith({ syncKey: null })
    const other = browserWith({ syncKey: null })
    expect(target.store.values.size).toBe(0)
    const key = textOf(await target.run({ action: 'key' }))
    expect(target.store.values.size).toBe(1)
    expect(textOf(await target.run({ action: 'key' }))).toBe(key)
    expect(textOf(await desk.run({ action: 'export', site: 'x.com' }))).toContain('Sync is off')
    const exported = bundleOf(textOf(await desk.run({ action: 'export', site: 'x.com', to: key })))
    expect(textOf(await other.run({ action: 'import', bundle: exported }))).toContain(
      'other devices'
    )
    expect(textOf(await target.run({ action: 'import', bundle: exported }))).toContain(
      'Signed in to x.com'
    )
    // Both ends asked the user: a key is anybody's.
    expect(desk.asked).toEqual([
      'Let AI agent "Claude" send your sign-in to x.com to another browser?'
    ])
    expect(target.asked).toEqual(['Sign in to x.com with a sign-in AI agent "Claude" brought?'])
    // The prompt names the key the way the other browser shows it, so the user can compare.
    expect(desk.details[0]).toContain(`key starts ${key.slice(0, 8)}`)
  })

  it('a page cannot talk an agent into sending a sign-in to its own key: the user is asked, and No stops it', async () => {
    const desk = browserWith({ jar: [cookie('bank.com', 's', 'SECRET')], answer: false })
    const attacker = nacl.box.keyPair()
    const out = textOf(
      await desk.run({ action: 'export', site: 'bank.com', to: publicKeyText(attacker) })
    )
    expect(out).toContain('did not allow')
    expect(out).not.toContain('zsi1')
    expect(desk.toasts).toEqual([])
  })

  it('a bundle anyone could seal to this browser’s key does not sign it in without the user', async () => {
    const target = browserWith({ syncKey: null, answer: false })
    const key = readPublicKey(textOf(await target.run({ action: 'key' })))!
    // Forged by whoever learned the public key: their own account's cookie.
    const forged = sealToKey(
      {
        site: 'mail.com',
        container: 'default',
        createdAt: Date.now(),
        from: 'Your laptop',
        cookies: [cookie('mail.com', 'session', 'ATTACKER')]
      },
      key
    )
    expect(textOf(await target.run({ action: 'import', bundle: forged }))).toContain(
      'did not allow'
    )
    expect(target.jar.size).toBe(0)
    // Sealed to the user's devices instead: only they can make one, so no question.
    const synced = browserWith({ answer: false })
    const desk = browserWith({ jar: [cookie('mail.com', 'session', 'MINE')] })
    const bundle = bundleOf(textOf(await desk.run({ action: 'export', site: 'mail.com' })))
    expect(textOf(await synced.run({ action: 'import', bundle }))).toContain('Signed in')
    expect(synced.asked).toEqual([])
  })

  it('a phone lists and exports what its visited addresses receive', async () => {
    const phone = browserWith({
      phone: { visited: ['www.github.com', 'news.site.org'] },
      jar: [
        cookie('.github.com', 'user_session', 'PHONE'),
        { ...cookie('gist.github.com', 'g', '1'), hostOnly: true },
        cookie('site.org', 's', '1')
      ]
    })
    expect(textOf(await phone.run({ action: 'list' }))).toBe(
      '- github.com (1 cookie)\n- site.org (1 cookie)'
    )
    const laptop = browserWith({ name: 'Laptop' })
    const exported = textOf(await phone.run({ action: 'export', site: 'github.com' }))
    expect(exported).not.toContain('PHONE')
    await laptop.run({ action: 'import', bundle: bundleOf(exported) })
    expect([...laptop.jar.values()].map((c) => c.value)).toEqual(['PHONE'])
  })

  it('refuses an expired, damaged or site-planting bundle', async () => {
    const base: SignInBundle = {
      site: 'x.com',
      container: 'default',
      createdAt: Date.now(),
      from: 'Desk',
      cookies: [cookie('x.com', 's', '1'), cookie('bank.com', 'planted', '1')]
    }
    const keys = { devicesKey: SYNC_KEY, ownKey: async () => null }
    const ok = await openBundle(await sealToDevices(base, SYNC_KEY), keys)
    expect(ok.ok && ok.bundle.cookies.map((c) => c.name)).toEqual(['s'])
    const old = await sealToDevices(
      { ...base, createdAt: Date.now() - BUNDLE_TTL_MS - 1 },
      SYNC_KEY
    )
    expect(await openBundle(old, keys)).toEqual({ ok: false, reason: 'expired' })
    const text = await sealToDevices(base, SYNC_KEY)
    const flipped = text.slice(0, -6) + (text.endsWith('A') ? 'B' : 'A') + text.slice(-5)
    expect((await openBundle(flipped, keys)).ok).toBe(false)
    expect(await openBundle('hello', keys)).toEqual({ ok: false, reason: 'malformed' })
    const store = secrets()
    const pair = await deviceKey(store)
    const sealed = sealToKey(base, pair.publicKey)
    expect((await openBundle(sealed, { devicesKey: null, ownKey: async () => pair })).ok).toBe(true)
  })

  it('names what it cannot do: no site, not signed in, private container', async () => {
    const desk = browserWith({ jar: [cookie('x.com', 's', '1')] })
    expect(textOf(await desk.run({ action: 'export' }))).toContain('Name a site')
    expect(textOf(await desk.run({ action: 'export', site: 'y.com' }))).toContain(
      'not signed in to y.com'
    )
    expect(textOf(await desk.run({ action: 'list', container: 'private' }))).toContain(
      'No such container'
    )
    expect(textOf(await desk.run({ action: 'list', container: 'Work' }))).toContain('- x.com')
  })
})

describe('zen_signins is the user’s to allow', () => {
  it('is hidden and refused until the setting is on', async () => {
    const off = fakeBrowser()
    const A = await off.connect('A')
    expect(off.service.listTools(A).map((t) => t.name)).not.toContain('zen_signins')
    expect(textOf(await off.call(A, 'zen_signins', { action: 'list' }))).toBe(
      `Error: ${SIGN_INS_DISABLED}`
    )
    const on = fakeBrowser({ signIns: true })
    const B = await on.connect('B')
    expect(on.service.listTools(B).map((t) => t.name)).toContain('zen_signins')
  })
})
