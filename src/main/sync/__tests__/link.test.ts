import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { SecretStore, SyncFetch, SyncHubHost } from '../../../core/platform'
import { createSpace } from '../../../core/model'
import { decodeLinkCode } from '../../../shared/syncLink'
import {
  device,
  setTransportFactory,
  teardown,
  type HarnessTransport
} from '../../../core/sync/__tests__/harness'
import { startHub, type HubRunning } from '../hub'
import { FolderTransport } from '../transport'

/**
 * Linking a phone with a code, end to end: the computer syncs into a folder of its own, shows a
 * link code, its sync point serves the folder over HTTP, and the phone joins with the code alone
 * (no passphrase) through the WebDAV transport – then a space made on either side reaches the
 * other.
 */

const fetchy: SyncFetch = (url, init) => fetch(url, { ...init, redirect: 'manual' })
const temp: string[] = []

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
  // 127.0.0.1 is dropped by `hubUrls` (a phone never reaches it); the test network's "LAN" address
  // is the loopback under another name the filter keeps.
  addresses(): string[] {
    return ['192.168.77.77']
  }
  newHomeFolder(): string {
    const dir = mkdtempSync(join(tmpdir(), 'zenium-link-'))
    temp.push(dir)
    return dir
  }
}

/** Requests to the fake LAN address go to the loopback where the test hub listens. */
const lanFetch: SyncFetch = (url, init) => fetchy(url.replace('192.168.77.77', '127.0.0.1'), init)

function memorySecrets(): SecretStore {
  const values = new Map<string, string>()
  return {
    get: async (key) => values.get(key) ?? null,
    set: async (key, value) => void values.set(key, value),
    delete: async (key) => void values.delete(key)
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

describe('linking a device with a code', () => {
  it('turns sync on, serves the folder, and lets the phone join without a passphrase', async () => {
    const hub = new TestHub()
    const desk = device('Desk (Windows PC)', { hub })
    const phone = device('Pixel 9', { fetch: lanFetch, secrets: memorySecrets() })

    const space = createSpace('Work', '💼', 'default')
    desk.browser.state.model.spaces.push(space)
    desk.browser.state.commit()

    // Sync is off on the computer: the code turns it on in a folder of its own.
    const result = await desk.engine.linkCode(desk.win)
    expect(result).toMatchObject({
      ok: true,
      via: 'hub',
      urls: ['http://192.168.77.77:' + hub.running!.port + '/']
    })
    expect(desk.engine.status()).toMatchObject({
      enabled: true,
      transport: 'folder',
      hub: { running: true }
    })
    if (!result.ok) throw new Error('no code')
    const decoded = decodeLinkCode(result.code)
    expect(decoded.ok && decoded.code.name).toBe('Desk (Windows PC)')
    await desk.engine.syncNow()

    // The phone joins with the code alone.
    const joined = await phone.engine.link(
      result.code,
      'Pixel 9',
      phone.engine.status().scope,
      phone.win
    )
    expect(joined).toEqual({ ok: true, name: 'Desk (Windows PC)' })
    expect(phone.toasts).toEqual([])
    expect(phone.engine.status()).toMatchObject({
      enabled: true,
      transport: 'webdav',
      folderName: 'Desk (Windows PC)',
      webdav: { linkedTo: 'Desk (Windows PC)' }
    })
    if (phone.engine.status().pendingMerge) await phone.engine.confirmMerge(true)
    await phone.engine.syncNow()
    expect(phone.browser.state.model.spaces.map((s) => s.name)).toContain('Work')

    // And back: a space made on the phone reaches the computer.
    const trip = createSpace('Trip', '✈️', 'default')
    phone.browser.state.model.spaces.push(trip)
    phone.browser.state.commit()
    await phone.engine.syncNow()
    await desk.engine.syncNow()
    expect(desk.browser.state.model.spaces.map((s) => s.name)).toContain('Trip')
    expect(desk.engine.status().devices.map((d) => d.name)).toContain('Pixel 9')

    // Stopping sharing closes the door; the phone waits.
    await desk.engine.stopSharing()
    expect(desk.engine.status().hub.running).toBe(false)
    await phone.engine.syncNow()
    expect(phone.engine.status().lastErrorKind).toBe('unavailable')
    await hub.stop()
  })

  it('names why a code did not work', async () => {
    const hub = new TestHub()
    const desk = device('Desk (Windows PC)', { hub })
    const phone = device('Pixel 9', { fetch: lanFetch, secrets: memorySecrets() })
    const result = await desk.engine.linkCode(desk.win)
    if (!result.ok) throw new Error('no code')
    const scope = phone.engine.status().scope

    expect(await phone.engine.link('hello', 'Pixel 9', scope, phone.win)).toEqual({
      ok: false,
      problem: 'not-a-code'
    })
    await desk.engine.stopSharing()
    expect(await phone.engine.link(result.code, 'Pixel 9', scope, phone.win)).toEqual({
      ok: false,
      problem: 'unreachable'
    })
    expect(phone.engine.status().enabled).toBe(false)
    await hub.stop()
  })
})
