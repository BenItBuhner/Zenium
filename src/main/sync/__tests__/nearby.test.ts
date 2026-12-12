import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { afterEach, describe, expect, it } from 'vitest'
import type {
  SecretStore,
  SiteDataHost,
  SyncFetch,
  SyncHubHost,
  SyncPairingHost
} from '../../../core/platform'
import type { NearbyDoor, PairResponse } from '../../../core/sync/pairing'
import { PAIR_SERVICE } from '../../../core/sync/pairing'
import { cookieKey, cookieOfSite, type PortableCookie } from '../../../shared/portableCookie'
import {
  device,
  setTransportFactory,
  teardown,
  type HarnessTransport
} from '../../../core/sync/__tests__/harness'
import { startHub, type HubRunning } from '../hub'
import {
  asksFor,
  browse,
  decodePacket,
  doorsIn,
  encodeAnnouncement,
  encodeQuery,
  startResponder
} from '../mdns'
import { fromJoiner, hostIsAddress, startPairServer, type PairServer } from '../pairServer'
import { FolderTransport } from '../transport'

/**
 * Pairing nearby with no QR code, over real sockets: the computer's door (HTTP) and its mDNS
 * announcement, the laptop finding it, both showing the same six digits, the user's Allow – and
 * then a sign-in made on the computer arriving on the laptop through the computer's own sync
 * point.
 */

const LAN = '192.168.77.77'
const temp: string[] = []
const realFetch: SyncFetch = (url, init) => fetch(url, { ...init, redirect: 'manual' })
/** The fake LAN: the computer's address goes to the loopback, every other address is nobody. */
const lanFetch: SyncFetch = async (url, init) => {
  if (url.includes(`//${LAN}:`)) return realFetch(url.replace(LAN, '127.0.0.1'), init)
  throw new Error('no route to host')
}

class TestHub implements SyncHubHost {
  running: HubRunning | null = null
  async start(options: {
    root: string
    token: string
    port: number
  }): Promise<{ port: number; addresses: string[] }> {
    await this.stop()
    this.running = await startHub({ ...options, port: 0, host: '127.0.0.1' })
    return { port: this.running.port, addresses: this.addresses() }
  }
  async stop(): Promise<void> {
    await this.running?.stop()
    this.running = null
  }
  addresses(): string[] {
    return [LAN]
  }
  newHomeFolder(): string {
    const dir = mkdtempSync(join(tmpdir(), 'zenium-pair-'))
    temp.push(dir)
    return dir
  }
}

class TestPairing implements SyncPairingHost {
  server: PairServer | null = null
  constructor(
    private readonly own: string[],
    private readonly announced?: () => NearbyDoor[]
  ) {}
  async open(
    _name: string,
    handler: (call: string, body: string) => Promise<PairResponse>
  ): Promise<{ port: number }> {
    await this.close()
    this.server = await startPairServer(handler, { port: 0, host: '127.0.0.1' })
    return { port: this.server.port }
  }
  async close(): Promise<void> {
    const server = this.server
    this.server = null
    await server?.stop()
  }
  async addresses(): Promise<string[]> {
    return this.own
  }
  get browse(): SyncPairingHost['browse'] {
    const announced = this.announced
    return announced ? async () => announced() : undefined
  }
}

function memorySecrets(): SecretStore {
  const values = new Map<string, string>()
  return {
    get: async (key) => values.get(key) ?? null,
    set: async (key, value) => void values.set(key, value),
    delete: async (key) => void values.delete(key)
  }
}

class Jar implements SiteDataHost {
  readonly jar = new Map<string, PortableCookie>()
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
  async jarCookies(container: string): Promise<PortableCookie[]> {
    return container === 'default' ? [...this.jar.values()] : []
  }
  async replaceSiteCookies(_c: string, site: string, cookies: PortableCookie[]): Promise<number> {
    for (const [k, c] of this.jar) if (cookieOfSite(c, site)) this.jar.delete(k)
    for (const c of cookies) this.jar.set(cookieKey(c), c)
    return cookies.length
  }
}

setTransportFactory((folder) => {
  mkdirSync(folder, { recursive: true })
  return Object.assign(new FolderTransport(folder), { lost: false }) as unknown as HarnessTransport
})

afterEach(async () => {
  teardown()
  await new Promise((r) => setTimeout(r, 50))
  for (const dir of temp.splice(0)) rmSync(dir, { recursive: true, force: true })
})

async function until<T>(read: () => T, ok: (v: T) => boolean, ms = 10_000): Promise<T> {
  const end = Date.now() + ms
  for (;;) {
    const v = read()
    if (ok(v)) return v
    if (Date.now() > end) throw new Error(`timed out; last: ${JSON.stringify(v)}`)
    await new Promise((r) => setTimeout(r, 20))
  }
}

describe('mDNS for the pairing door', () => {
  it('announces and reads back a door, and answers only queries for its service', () => {
    const answer = encodeAnnouncement({
      name: 'Ben’s PC (Windows)',
      port: 47616,
      addresses: ['192.168.1.20', '10.0.0.4'],
      host: 'ben-pc'
    })
    expect(doorsIn(answer)).toEqual([
      { name: 'Ben’s PC (Windows)', url: 'http://192.168.1.20:47616' },
      { name: 'Ben’s PC (Windows)', url: 'http://10.0.0.4:47616' }
    ])
    expect(asksFor(decodePacket(encodeQuery())!)).toBe(true)
    expect(asksFor(decodePacket(encodeQuery('_other._tcp.local'))!)).toBe(false)
    expect(asksFor(decodePacket(answer)!)).toBe(false)
    expect(PAIR_SERVICE).toBe('_zenium-pair._tcp.local')
  })

  it('never throws on hostile packets (random bytes, pointer loops, lying lengths)', () => {
    for (let i = 0; i < 2000; i++) {
      const buf = randomBytes(Math.floor(Math.random() * 300))
      expect(() => decodePacket(buf)).not.toThrow()
      expect(() => doorsIn(buf)).not.toThrow()
    }
    // A name that points at itself.
    const loop = Buffer.from([
      0, 0, 0x84, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0xc0, 12, 0, 12, 0, 1, 0, 0, 0, 1, 0, 0
    ])
    expect(decodePacket(loop)).toBeNull()
    // A record that claims more data than the packet has.
    const answer = encodeAnnouncement({ name: 'x', port: 1, addresses: ['10.0.0.1'], host: 'h' })
    expect(doorsIn(answer.subarray(0, answer.length - 3))).toEqual([])
  })

  it('a one-shot query gets a unicast answer from the responder (real sockets)', async () => {
    const port = 40_000 + Math.floor(Math.random() * 20_000)
    const responder = startResponder(
      () => ({ name: 'Desk', port: 47616, addresses: ['192.168.1.20'] }),
      { port, address: '127.0.0.1', multicast: false }
    )
    await new Promise((r) => setTimeout(r, 100))
    const found = await browse(600, { address: '127.0.0.1', port })
    responder.stop()
    expect(found).toEqual([{ name: 'Desk', url: 'http://192.168.1.20:47616' }])
  })
})

describe('pairing nearby, end to end', () => {
  it('the laptop finds the computer, both show the same code, Allow links them, and a sign-in follows', async () => {
    const hub = new TestHub()
    const deskPairing = new TestPairing([LAN])
    const deskJar = new Jar()
    const desk = device('Desk (Windows PC)', { hub, siteData: deskJar })
    ;(desk.host as { pairing?: SyncPairingHost }).pairing = deskPairing
    desk.engine.setScope({ signIns: true })
    deskJar.jar.set('a', {
      name: 'user_session',
      value: 'SIGNED-IN',
      domain: 'github.com',
      path: '/',
      secure: true,
      httpOnly: true,
      hostOnly: true,
      expirationDate: Math.floor(Date.now() / 1000) + 86_400 * 30
    })

    expect((await desk.engine.openPairing(desk.win)).ok).toBe(true)
    expect(desk.engine.status().pairing?.state).toBe('waiting')
    const doorUrl = `http://${LAN}:${deskPairing.server!.port}`

    const laptopJar = new Jar()
    const laptop = device('Laptop', {
      fetch: lanFetch,
      secrets: memorySecrets(),
      siteData: laptopJar
    })
    // The laptop sits on the same network; mDNS announced the computer's door.
    ;(laptop.host as { pairing?: SyncPairingHost }).pairing = new TestPairing(
      ['192.168.77.5'],
      () => [{ name: 'Desk (Windows PC)', url: doorUrl }]
    )
    await laptop.engine.findNearby()
    expect(laptop.engine.status().joining).toMatchObject({
      state: 'found',
      nearby: [{ name: 'Desk (Windows PC)', url: doorUrl }]
    })

    const scope = { ...laptop.engine.status().scope, signIns: true }
    const joining = laptop.engine.joinNearby(doorUrl, 'Laptop', scope, laptop.win)
    const laptopView = await until(
      () => laptop.engine.status().joining,
      (j) => j?.state === 'confirm'
    )
    const deskView = await until(
      () => desk.engine.status().pairing,
      (p) => p?.state === 'confirm'
    )
    expect(deskView!.peerName).toBe('Laptop')
    expect(laptopView!.code).toMatch(/^\d{3} \d{3}$/)
    expect(deskView!.code).toBe(laptopView!.code)

    await desk.engine.decidePairing(true)
    await joining
    expect(laptop.engine.status().joining).toMatchObject({
      state: 'done',
      peerName: 'Desk (Windows PC)'
    })
    expect(desk.engine.status().pairing).toMatchObject({ state: 'done', closedBecause: 'paired' })
    await until(
      () => deskPairing.server,
      (s) => s === null
    )
    expect(laptop.engine.status()).toMatchObject({ enabled: true, transport: 'webdav' })

    if (laptop.engine.status().pendingMerge) await laptop.engine.confirmMerge(true)
    await desk.engine.syncNow()
    await laptop.engine.syncNow()
    expect(laptop.engine.status().lastError).toBeNull()
    expect([...laptopJar.jar.values()].map((c) => `${c.name}=${c.value}`)).toEqual([
      'user_session=SIGNED-IN'
    ])
    desk.engine.closePairing()
    await hub.stop()
  }, 30_000)

  it('Don’t allow on the computer: the laptop hears it and stays unlinked', async () => {
    const hub = new TestHub()
    const deskPairing = new TestPairing([LAN])
    const desk = device('Desk', { hub })
    ;(desk.host as { pairing?: SyncPairingHost }).pairing = deskPairing
    expect((await desk.engine.openPairing(desk.win)).ok).toBe(true)
    const doorUrl = `http://${LAN}:${deskPairing.server!.port}`
    const laptop = device('Laptop', { fetch: lanFetch, secrets: memorySecrets() })
    ;(laptop.host as { pairing?: SyncPairingHost }).pairing = new TestPairing(['192.168.77.5'])
    const joining = laptop.engine.joinNearby(
      doorUrl,
      'Laptop',
      laptop.engine.status().scope,
      laptop.win
    )
    await until(
      () => desk.engine.status().pairing,
      (p) => p?.state === 'confirm'
    )
    await desk.engine.decidePairing(false)
    await joining
    expect(laptop.engine.status().joining).toMatchObject({ state: 'failed', problem: 'denied' })
    expect(laptop.engine.status().enabled).toBe(false)
    desk.engine.closePairing()
    await until(
      () => deskPairing.server,
      (s) => s === null
    )
    await hub.stop()
  }, 30_000)

  it('refuses to knock on an address outside the private ranges', async () => {
    const laptop = device('Laptop', { fetch: lanFetch, secrets: memorySecrets() })
    ;(laptop.host as { pairing?: SyncPairingHost }).pairing = new TestPairing(['192.168.77.5'])
    await laptop.engine.joinNearby(
      'http://8.8.8.8:47616',
      'Laptop',
      laptop.engine.status().scope,
      laptop.win
    )
    expect(laptop.engine.status().joining).toMatchObject({
      state: 'failed',
      problem: 'unreachable'
    })
  })

  it('the pairing server answers its calls and nothing else', async () => {
    const server = await startPairServer(
      async (call, body) => ({ status: 200, body: JSON.stringify({ call, body }) }),
      {
        port: 0,
        host: '127.0.0.1'
      }
    )
    const base = `http://127.0.0.1:${server.port}`
    const json = { 'Content-Type': 'application/json' }
    const ok = await fetch(`${base}/zenium-pair/hello`, {
      method: 'POST',
      headers: json,
      body: '{"a":1}'
    })
    expect(await ok.json()).toEqual({ call: 'hello', body: '{"a":1}' })
    // What a web page can send without a preflight (a form, `no-cors`): refused.
    for (const type of [undefined, 'text/plain', 'application/x-www-form-urlencoded']) {
      const res = await fetch(`${base}/zenium-pair/start`, {
        method: 'POST',
        headers: type ? { 'Content-Type': type } : {},
        body: '{"commit":"x"}'
      })
      expect(res.status).toBe(403)
    }
    expect((await fetch(`${base}/zenium-pair/hello`)).status).toBe(403)
    expect((await fetch(`${base}/zenium-sync/`)).status).toBe(404)
    expect((await fetch(`${base}/zenium-pair/../x`)).status).toBe(404)
    expect((await fetch(`${base}/zenium-pair/hello`, { method: 'DELETE' })).status).toBe(403)
    const big = await fetch(`${base}/zenium-pair/hello`, {
      method: 'POST',
      headers: json,
      body: 'x'.repeat(20_000)
    }).catch(() => null)
    expect(big === null || big.status === 413).toBe(true)
    await server.stop()
  })
})

describe('the door is not for web pages', () => {
  it('takes an address, localhost or a .local name as Host, never a site’s name (DNS rebinding)', () => {
    for (const ok of [
      '192.168.1.20:47616',
      '10.0.0.5',
      'localhost:47616',
      '[::1]:47616',
      'desk.local',
      'Bens-PC.local:47616'
    ])
      expect(hostIsAddress(ok)).toBe(true)
    for (const bad of [
      '',
      'evil.example',
      'evil.example:47616',
      '192.168.1.20.evil.example',
      'local',
      'x.local.evil.com'
    ])
      expect(hostIsAddress(bad)).toBe(false)
  })

  it('answers only a JSON POST to an address', () => {
    const req = (
      method: string,
      type: string | undefined,
      host: string
    ): Parameters<typeof fromJoiner>[0] => ({
      method,
      headers: { ...(type ? { 'content-type': type } : {}), host }
    })
    expect(fromJoiner(req('POST', 'application/json', '192.168.1.20:47616'))).toBe(true)
    expect(fromJoiner(req('POST', 'application/json; charset=utf-8', '192.168.1.20:47616'))).toBe(
      true
    )
    expect(fromJoiner(req('POST', 'text/plain', '192.168.1.20:47616'))).toBe(false)
    expect(fromJoiner(req('GET', 'application/json', '192.168.1.20:47616'))).toBe(false)
    expect(fromJoiner(req('POST', 'application/json', 'rebound.attacker.example:47616'))).toBe(
      false
    )
  })

  it('a rebound name is refused by the real server too', async () => {
    const server = await startPairServer(async () => ({ status: 200, body: '{}' }), {
      port: 0,
      host: '127.0.0.1'
    })
    const { request } = await import('node:http')
    const status = await new Promise<number>((resolve, reject) => {
      const r = request(
        {
          host: '127.0.0.1',
          port: server.port,
          path: '/zenium-pair/hello',
          method: 'POST',
          headers: { Host: 'rebound.attacker.example', 'Content-Type': 'application/json' }
        },
        (res) => {
          res.resume()
          resolve(res.statusCode ?? 0)
        }
      )
      r.on('error', reject)
      r.end('{}')
    })
    expect(status).toBe(403)
    await server.stop()
  })
})
