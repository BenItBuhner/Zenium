import { mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { SyncFetch } from '../../../core/platform'
import { WebDavTransport } from '../../../core/sync/webdav'
import { HUB_USERNAME } from '../../../shared/syncLink'
import { startHub, type HubRunning } from '../hub'
import { FolderTransport, SYNC_DIR_NAME } from '../transport'

/**
 * This computer's sync point against the real WebDAV transport the phone runs: everything the
 * transport does – probe, list, read with ETags, write by PUT-then-MOVE, remove – over HTTP to
 * the folder the desktop's own folder transport reads.
 */

const fetchy: SyncFetch = (url, init) => fetch(url, { ...init, redirect: 'manual' })
const TOKEN = 'a'.repeat(43)
let running: HubRunning | null = null
const dirs: string[] = []

afterEach(async () => {
  await running?.stop()
  running = null
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

async function hub(): Promise<{ root: string; url: string }> {
  const root = mkdtempSync(join(tmpdir(), 'zenium-hub-'))
  dirs.push(root)
  running = await startHub({ root, token: TOKEN, port: 0, host: '127.0.0.1' })
  return { root, url: `http://127.0.0.1:${running.port}/` }
}

function transport(url: string, password = TOKEN): WebDavTransport {
  return new WebDavTransport({ url, username: HUB_USERNAME, password, folder: '' }, fetchy)
}

describe('the local sync point', () => {
  it('serves the sync folder to the WebDAV transport, and the folder transport sees the same files', async () => {
    const { root, url } = await hub()
    const phone = transport(url)
    expect(await phone.probe()).toEqual({ ok: true })
    expect(await phone.list()).toEqual([])

    await phone.write('phone.zensync', '{"from":"phone"}')
    expect(readFileSync(join(root, SYNC_DIR_NAME, 'phone.zensync'), 'utf8')).toBe(
      '{"from":"phone"}'
    )
    // Written atomically: no temporary file is left behind.
    expect(await phone.list()).toEqual(['phone.zensync'])

    const desk = new FolderTransport(root)
    expect(await desk.read('phone.zensync')).toBe('{"from":"phone"}')
    await desk.write('desk.zensync', '{"from":"desk"}')
    expect((await phone.list()).sort()).toEqual(['desk.zensync', 'phone.zensync'])
    expect(await phone.read('desk.zensync')).toBe('{"from":"desk"}')
    // Read again unchanged: answered from the ETag (304), same text.
    expect(await phone.read('desk.zensync')).toBe('{"from":"desk"}')
    await desk.write('desk.zensync', '{"from":"desk","v":2}')
    expect(await phone.read('desk.zensync')).toBe('{"from":"desk","v":2}')

    await phone.write('phone.zensync', '{"from":"phone","v":2}')
    expect(await desk.read('phone.zensync')).toBe('{"from":"phone","v":2}')

    await phone.remove('phone.zensync')
    expect(await desk.read('phone.zensync')).toBeNull()
    expect(await phone.read('missing.zensync')).toBeNull()

    await phone.removeAll()
    expect(existsSync(join(root, SYNC_DIR_NAME))).toBe(false)
  })

  it('refuses a wrong token and anything outside the sync folder', async () => {
    const { url } = await hub()
    expect(await transport(url, 'b'.repeat(43)).probe()).toEqual({
      ok: false,
      kind: 'auth',
      status: 401
    })
    const auth = `Basic ${Buffer.from(`${HUB_USERNAME}:${TOKEN}`).toString('base64')}`
    for (const path of [
      'etc/passwd',
      `${SYNC_DIR_NAME}/..%2F..%2Fsecret`,
      `${SYNC_DIR_NAME}/a/b`,
      '..%2Fx'
    ]) {
      const res = await fetch(url + path, { headers: { Authorization: auth } })
      expect(res.status, path).toBe(404)
    }
    const move = await fetch(`${url}${SYNC_DIR_NAME}/`, {
      method: 'MKCOL',
      headers: { Authorization: auth }
    })
    expect(move.status).toBe(201)
    await fetch(`${url}${SYNC_DIR_NAME}/a.zensync`, {
      method: 'PUT',
      headers: { Authorization: auth },
      body: 'x'
    })
    const escape = await fetch(`${url}${SYNC_DIR_NAME}/a.zensync`, {
      method: 'MOVE',
      headers: { Authorization: auth, Destination: `${url}elsewhere/a.zensync` }
    })
    expect(escape.status).toBe(403)
  })
})
