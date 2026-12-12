import { app, dialog, net } from 'electron'
import { join } from 'node:path'
import { mkdirSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { hostname } from 'node:os'
import type {
  SyncFetch,
  SyncHubHost,
  SyncPairingHost,
  SyncPlatformHost,
  SyncTransport
} from '../../core/platform'
import type { NearbyDoor, PairResponse } from '../../core/sync/pairing'
import type { SyncDeviceKind } from '../../shared/types'
import type { ZenWindow } from '../../core/window'
import { WebDavError } from '../../core/sync/webdav'
import type { ElectronWindow } from '../platform/window'
import { nodeScrypt } from './scrypt'
import { FolderTransport } from './transport'
import { localAddresses, startHub, type HubRunning } from './hub'
import { browse, startResponder, type Responder } from './mdns'
import { startPairServer, type PairServer } from './pairServer'

export { nodeScrypt }

/** The words Electron's `ClientRequest` dies with when a `manual` redirect is not followed. */
const REDIRECT_CANCELLED = 'Redirect was cancelled'

/**
 * `net.fetch` with `redirect: 'manual'` answers a 3xx with no response at all: the request is
 * cancelled and the fetch rejects with the `ClientRequest`'s "Redirect was cancelled" (Electron
 * 44). That is the transport's `redirect` – the address sends elsewhere – and must not read as
 * an unreachable server: the rejection is told apart by those words and typed for the transport,
 * which lets a `WebDavError` of its host's through as it is. Nothing of the URL enters the message.
 */
export function webDavFetchError(error: unknown, method: string): unknown {
  const message = error instanceof Error ? error.message : String(error)
  if (!message.includes(REDIRECT_CANCELLED)) return error
  return new WebDavError('redirect', 0, method, `WebDAV ${method}: the address redirected`)
}

/** `hostname (Mac)`: what the desktop calls itself in the other devices' lists until renamed. */
export function defaultDeviceName(): string {
  const host = hostname().replace(/\.local$/, '')
  const os =
    process.platform === 'darwin' ? 'Mac' : process.platform === 'win32' ? 'Windows PC' : 'Linux'
  return host ? `${host} (${os})` : os
}

/** The Electron pieces of sync: the system folder dialog, the hostname, node:fs, node's scrypt. */
export class ElectronSyncHost implements SyncPlatformHost {
  readonly scrypt = nodeScrypt

  /**
   * The WebDAV transport's HTTP (ID-32): Electron's `net.fetch` rather than Node's – it goes
   * through Chromium's network stack, so the system proxy, the OS certificate store and the
   * user's own CA roots apply to the sync server as they do to every page, and it carries any
   * method token (PROPFIND, MKCOL, MOVE) where the `NetHost` helper is GET/POST only. `no-store`
   * keeps Chromium's cache out of a protocol that does its own ETag work. `redirect: 'manual'`
   * follows no redirect: the `Authorization` header must never cross to another origin, and the
   * user is told the address redirected instead (`webDavFetchError`).
   */
  readonly fetch: SyncFetch = async (url, init) => {
    try {
      return await net.fetch(url, {
        method: init.method,
        headers: init.headers,
        body: init.body,
        signal: init.signal,
        cache: 'no-store',
        redirect: 'manual',
        credentials: 'omit'
      })
    } catch (error) {
      throw webDavFetchError(error, init.method)
    }
  }

  async chooseFolder(win: ZenWindow): Promise<string | null> {
    const result = await dialog.showOpenDialog((win.host as ElectronWindow).win, {
      title: 'Choose a folder that is synced between your devices',
      properties: ['openDirectory', 'createDirectory'],
      buttonLabel: 'Use this folder'
    })
    return result.canceled ? null : (result.filePaths[0] ?? null)
  }

  deviceNameDefault(): string {
    return defaultDeviceName()
  }

  /**
   * Every desktop OS is one kind, as Chrome's `DeviceFormFactor` has it (`kDesktop` for Windows,
   * macOS and Linux alike, one computer glyph). Electron has no reliable has-a-battery signal:
   * `powerMonitor.isOnBatteryPower()` and `on-battery` / `on-ac` say whether the machine runs on
   * battery right now (a laptop on mains reads like a desktop, and Linux has neither), so no
   * desktop is called a laptop on a guess.
   */
  deviceKind(): SyncDeviceKind {
    return 'desktop'
  }

  createTransport(folder: string): SyncTransport {
    return new FolderTransport(folder)
  }

  /** This computer as the home sync point for linked devices (`hub.ts`). */
  readonly hub: SyncHubHost = new ElectronSyncHub()

  /** The no-QR pairing door (`pairServer.ts`, announced by `mdns.ts`) and the search for others. */
  readonly pairing: SyncPairingHost = new ElectronPairing()
}

export class ElectronPairing implements SyncPairingHost {
  private server: PairServer | null = null
  private responder: Responder | null = null

  async open(
    name: string,
    handler: (call: string, body: string) => Promise<PairResponse>
  ): Promise<{ port: number }> {
    await this.close()
    this.server = await startPairServer(handler)
    const port = this.server.port
    this.responder = startResponder(() => ({ name, port, addresses: localAddresses() }))
    return { port }
  }

  async close(): Promise<void> {
    this.responder?.stop()
    this.responder = null
    const server = this.server
    this.server = null
    await server?.stop()
  }

  async addresses(): Promise<string[]> {
    return localAddresses()
  }

  browse(timeoutMs: number): Promise<NearbyDoor[]> {
    return browse(timeoutMs)
  }
}

class ElectronSyncHub implements SyncHubHost {
  private running: HubRunning | null = null

  async start(options: {
    root: string
    token: string
    port: number
  }): Promise<{ port: number; addresses: string[] }> {
    await this.stop()
    this.running = await startHub(options)
    return { port: this.running.port, addresses: localAddresses() }
  }

  async stop(): Promise<void> {
    const running = this.running
    this.running = null
    await running?.stop()
  }

  addresses(): string[] {
    return localAddresses()
  }

  newHomeFolder(): string {
    const folder = join(app.getPath('userData'), 'zenium-link', randomBytes(6).toString('hex'))
    mkdirSync(folder, { recursive: true })
    return folder
  }
}
