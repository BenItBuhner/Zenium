import nacl from 'tweetnacl'
import { describe, expect, it } from 'vitest'
import { encodeLinkCode } from '../../../shared/syncLink'
import { fromBase64, toBase64 } from '../../credentials/crypto'
import type { SyncFetch } from '../../platform'
import {
  DOOR_OPEN_MS,
  MAX_ATTEMPTS,
  PAIR_PATH,
  PairingDoor,
  commitment,
  findDoors,
  isPrivateIpv4,
  joinDoor,
  pairingCode,
  sessionProof,
  sweepAddresses,
  type DoorView
} from '../pairing'

const LINK = encodeLinkCode({
  name: 'Desk',
  key: toBase64(new Uint8Array(32).fill(7)),
  salt: toBase64(new Uint8Array(16).fill(1)),
  via: { kind: 'hub', urls: ['http://192.168.1.20:47615/'], token: 'x'.repeat(43) }
})

/** A fetch that routes `<url>/zenium-pair/<call>` to doors by base URL, in memory. */
function network(
  doors: Map<string, PairingDoor>,
  tap?: (call: string, req: unknown, res: unknown) => unknown
): SyncFetch {
  return async (url, init) => {
    const m = /^(http:\/\/[^/]+)\/zenium-pair\/([a-z]+)$/.exec(url)
    const door = m ? doors.get(m[1]!) : undefined
    if (!m || !door) throw new Error('unreachable')
    let answer = await door.handle(m[2]!, init.body ?? '')
    if (tap) {
      const replaced = tap(m[2]!, JSON.parse(init.body ?? '{}'), JSON.parse(answer.body))
      if (replaced !== undefined) answer = { status: answer.status, body: JSON.stringify(replaced) }
    }
    return { status: answer.status, headers: { get: () => null }, text: async () => answer.body }
  }
}

function door(
  views: DoorView[] = [],
  linkCode: () => Promise<string | null> = async () => LINK,
  now?: () => number,
  name = 'Desk'
): PairingDoor {
  return new PairingDoor({ name, linkCode, onChange: (v) => views.push(v), now })
}

describe('the six digits', () => {
  it('are the same on both sides and change with any key or random value', async () => {
    const h = nacl.box.keyPair().publicKey
    const j = nacl.box.keyPair().publicKey
    const n1 = new Uint8Array(32).fill(1)
    const n2 = new Uint8Array(32).fill(2)
    const code = await pairingCode(h, j, n1, n2)
    expect(code).toMatch(/^\d{3} \d{3}$/)
    expect(await pairingCode(h, j, n1, n2)).toBe(code)
    expect(await pairingCode(j, h, n1, n2)).not.toBe(code)
    expect(await pairingCode(h, nacl.box.keyPair().publicKey, n1, n2)).not.toBe(code)
  })
})

describe('pairing end to end (in memory)', () => {
  it('both screens show the same code; Allow hands over the link code, sealed to the joiner', async () => {
    const views: DoorView[] = []
    const d = door(views)
    const seen: unknown[] = []
    const fetch = network(new Map([['http://192.168.1.20:47616', d]]), (_call, _req, res) => {
      seen.push(res)
      return undefined
    })
    let joinerCode: string | null = null
    const joined = joinDoor({
      url: 'http://192.168.1.20:47616',
      name: 'Pixel 9',
      fetch,
      pollMs: 5,
      onCode: (code) => {
        joinerCode = code
        // The user compares and presses Allow on the computer.
        const view = d.view()
        expect(view.state).toBe('confirm')
        expect(view.peerName).toBe('Pixel 9')
        expect(view.code).toBe(code)
        void d.decide(true)
      }
    })
    const result = await joined
    expect(result).toEqual({ ok: true, linkCode: LINK })
    expect(joinerCode).not.toBeNull()
    expect(d.view().state).toBe('done')
    expect(d.view().closedBecause).toBe('paired')
    // Nothing on the wire carried the link code in the clear.
    expect(JSON.stringify(seen)).not.toContain('zenium-link')
    expect(JSON.stringify(seen)).not.toContain(toBase64(new Uint8Array(32).fill(7)))
  })

  it("Don't allow: the joiner hears denied, and the door waits for the next device", async () => {
    const d = door()
    const fetch = network(new Map([['http://10.0.0.2:47616', d]]))
    const result = await joinDoor({
      url: 'http://10.0.0.2:47616',
      name: 'Laptop',
      fetch,
      pollMs: 5,
      onCode: () => void d.decide(false)
    })
    expect(result).toEqual({ ok: false, problem: 'denied' })
    expect(d.view().state).toBe('waiting')
    expect(d.open).toBe(true)
  })

  it('a door that cannot make a link code hands nothing over', async () => {
    const d = door([], async () => null)
    const fetch = network(new Map([['http://10.0.0.2:47616', d]]))
    const result = await joinDoor({
      url: 'http://10.0.0.2:47616',
      name: 'L',
      fetch,
      pollMs: 5,
      onCode: () => void d.decide(true)
    })
    expect(result).toEqual({ ok: false, problem: 'denied' })
  })
})

describe('attacks on the pairing', () => {
  it('someone in the middle who swaps the keys makes the two codes differ', async () => {
    // The attacker relays between joiner and door but substitutes its own key and nonce on
    // both legs. It must commit before it sees the door's key, so it cannot pick its values to
    // make the digits match.
    const d = door()
    const doors = new Map([['http://192.168.1.20:47616', d]])
    const mitmKeys = nacl.box.keyPair()
    const mitmNonce = new Uint8Array(32).fill(9)
    const mitmCommit = toBase64(await commitment(mitmKeys.publicKey, mitmNonce))
    let doorCode: string | null = null
    const real = network(doors)
    const fetch: SyncFetch = async (url, init) => {
      const call = url.slice(url.indexOf(PAIR_PATH) + PAIR_PATH.length)
      const body = JSON.parse(init.body ?? '{}') as Record<string, unknown>
      if (call === 'start') body.commit = mitmCommit
      if (call === 'reveal') {
        body.key = toBase64(mitmKeys.publicKey)
        body.nonce = toBase64(mitmNonce)
      }
      const res = await real(url, { ...init, body: JSON.stringify(body) })
      const text = await res.text()
      const data = JSON.parse(text) as Record<string, unknown>
      if (call === 'start') {
        // Toward the joiner, the attacker presents its own key as the computer's.
        data.key = toBase64(mitmKeys.publicKey)
      }
      return { status: res.status, headers: res.headers, text: async () => JSON.stringify(data) }
    }
    let joinerCode: string | null = null
    const result = await joinDoor({
      url: 'http://192.168.1.20:47616',
      name: 'Phone',
      fetch,
      pollMs: 5,
      waitMs: 60,
      onCode: (code) => {
        joinerCode = code
        doorCode = d.view().code
      }
    })
    expect(joinerCode).not.toBeNull()
    expect(doorCode).not.toBeNull()
    expect(joinerCode).not.toBe(doorCode)
    // The user does not press Allow: nothing is handed over.
    expect(result.ok).toBe(false)
  })

  it('a key other than the committed one is refused', async () => {
    const d = door()
    const commit = toBase64(await commitment(nacl.box.keyPair().publicKey, new Uint8Array(32)))
    const start = JSON.parse((await d.handle('start', JSON.stringify({ commit, name: 'x' }))).body)
    const reveal = await d.handle(
      'reveal',
      JSON.stringify({
        session: start.session,
        key: toBase64(nacl.box.keyPair().publicKey),
        nonce: toBase64(new Uint8Array(32))
      })
    )
    expect(reveal.status).toBe(403)
    expect(d.view().state).toBe('waiting')
  })

  it(`closes after ${MAX_ATTEMPTS} attempts`, async () => {
    const d = door()
    for (let i = 0; i < MAX_ATTEMPTS; i++) {
      const commit = toBase64(new Uint8Array(32).fill(i))
      expect((await d.handle('start', JSON.stringify({ commit }))).status).toBe(200)
    }
    expect(
      (await d.handle('start', JSON.stringify({ commit: toBase64(new Uint8Array(32)) }))).status
    ).toBe(429)
    expect(d.view().closedBecause).toBe('attempts')
    expect((await d.handle('start', '{}')).status).toBe(410)
  })

  it('is busy while one device waits for the user, and the result is only for its session', async () => {
    const d = door()
    const keys = nacl.box.keyPair()
    const nonce = new Uint8Array(32).fill(3)
    const commit = toBase64(await commitment(keys.publicKey, nonce))
    const start = JSON.parse((await d.handle('start', JSON.stringify({ commit }))).body)
    await d.handle(
      'reveal',
      JSON.stringify({
        session: start.session,
        key: toBase64(keys.publicKey),
        nonce: toBase64(nonce)
      })
    )
    expect(d.view().state).toBe('confirm')
    expect((await d.handle('start', JSON.stringify({ commit }))).status).toBe(409)
    expect((await d.handle('result', JSON.stringify({ session: 'guess' }))).status).toBe(409)
    await d.decide(true)
    const hostKey = fromBase64(start.key)
    // A bystander who saw the session id go by cannot take the answer: it needs the joiner's key.
    expect((await d.handle('result', JSON.stringify({ session: start.session }))).status).toBe(403)
    const stranger = nacl.box.keyPair()
    expect(
      (
        await d.handle(
          'result',
          JSON.stringify({
            session: start.session,
            proof: sessionProof(start.session, hostKey, stranger.secretKey)
          })
        )
      ).status
    ).toBe(403)
    const proof = (): unknown => sessionProof(start.session, hostKey, keys.secretKey)
    const res = JSON.parse(
      (await d.handle('result', JSON.stringify({ session: start.session, proof: proof() }))).body
    )
    expect(res.state).toBe('allowed')
    const opened = nacl.box.open(
      fromBase64(res.box),
      fromBase64(res.nonce),
      fromBase64(start.key),
      keys.secretKey
    )
    expect(new TextDecoder().decode(opened!)).toBe(LINK)
    // Delivered once: the door is shut.
    expect(
      (await d.handle('result', JSON.stringify({ session: start.session, proof: proof() }))).status
    ).toBe(410)
  })

  it('refuses oversized and malformed bodies', async () => {
    const d = door()
    expect((await d.handle('start', 'x'.repeat(9000))).status).toBe(413)
    expect((await d.handle('start', '{nope')).status).toBe(400)
    expect((await d.handle('start', JSON.stringify({ commit: 'short' }))).status).toBe(400)
    expect((await d.handle('nothing', '{}')).status).toBe(404)
  })

  it('closes by itself after its time', async () => {
    let t = 1_000
    const d = door(
      [],
      async () => LINK,
      () => t
    )
    expect(d.open).toBe(true)
    t += DOOR_OPEN_MS
    expect(d.open).toBe(false)
    expect(d.view().closedBecause).toBe('timeout')
    expect((await d.handle('hello', '')).body).toContain('"open":false')
  })
})

describe('finding doors', () => {
  it('knocks only on private networks, never on this device itself', () => {
    expect(isPrivateIpv4('192.168.1.5')).toBe(true)
    expect(isPrivateIpv4('172.20.0.1')).toBe(true)
    expect(isPrivateIpv4('8.8.8.8')).toBe(false)
    expect(isPrivateIpv4('172.32.0.1')).toBe(false)
    const list = sweepAddresses(['192.168.1.5', '8.8.8.8', '127.0.0.1'])
    expect(list).toHaveLength(253)
    expect(list).not.toContain('192.168.1.5')
    expect(list.every((ip) => ip.startsWith('192.168.1.'))).toBe(true)
  })

  it('lists the open doors the knock and mDNS found, confirmed with hello', async () => {
    const open = door()
    const closed = door()
    closed.close()
    const doors = new Map([
      ['http://192.168.1.20:47616', open],
      ['http://192.168.1.30:47616', closed],
      ['http://10.1.1.4:47616', door([], undefined, undefined, 'Attic')],
      ['http://192.168.1.21:47616', door([], undefined, undefined, 'Attic')]
    ])
    const found = await findDoors({
      fetch: network(doors),
      addresses: ['192.168.1.5'],
      browse: async () => [
        { name: 'Elsewhere', url: 'http://10.1.1.4:47616' },
        { name: 'Ghost', url: 'http://10.9.9.9:47616' }
      ]
    })
    // Attic answers on both networks: listed once, at the address on this device's network.
    expect(found).toEqual([
      { name: 'Attic', url: 'http://192.168.1.21:47616' },
      { name: 'Desk', url: 'http://192.168.1.20:47616' }
    ])
  })
})
