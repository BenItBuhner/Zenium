// A real profile on disk and a state folder between CI steps: the core itself never touches Node's file APIs.
// eslint-disable-next-line no-restricted-imports
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
// eslint-disable-next-line no-restricted-imports
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { HostCapabilities } from '../../../shared/types'
import { BOOKMARKS_BAR_ID } from '../../../shared/bookmarks'
import type { Browser } from '../../browser'
import type { StoreIO } from '../../platform'
import { BookmarkService } from '../../bookmarks'
import { BrowserState } from '../../state'
import { ElectronImportHost } from '../../../main/platform/importHost'
import { ImportService } from '../service'
import { LinkedBrowsers } from '../linkedBrowsers'
import { flattenImported, planPull } from '../browserLink'
import { chromiumChecksums } from '../chromiumBookmarksWriter'

/*
 * Keep in sync against the real Edge and Chrome a Windows runner ships (`import-real-browsers`):
 *
 *   phase 1  link each profile; Zenium's own bookmark is written into the browser's file
 *   (the workflow then opens the real browser on that profile, checks it shows the bookmark,
 *    adds one of its own and closes – `.github/smoke/bookmarks-cdp.mjs`)
 *   phase 2  sync again: the browser's new bookmark comes into Zenium, Zenium's is still there
 *
 * Zenium's side (its state and `linked-browsers.json`) lives in `ZENIUM_REAL_LINK_DIR` between
 * the phases. Off unless `ZENIUM_REAL_LINK` names the phase.
 */

const PUSHED = 'https://zenium-pushed.example/'
const FROM_BROWSER = 'https://from-the-browser.example/'

function fileIO(dir: string): StoreIO {
  mkdirSync(dir, { recursive: true })
  return {
    readSync: (name: string) =>
      existsSync(join(dir, name)) ? readFileSync(join(dir, name), 'utf8') : null,
    write: async (name: string, text: string) => writeFileSync(join(dir, name), text),
    writeSync: (name: string, text: string) => writeFileSync(join(dir, name), text)
  } as StoreIO
}

const phase = process.env.ZENIUM_REAL_LINK

describe.runIf(phase)('Keep in sync with real browsers', () => {
  it(`phase ${phase}`, async () => {
    const dir = process.env.ZENIUM_REAL_LINK_DIR ?? join(process.cwd(), '.real-link')
    const io = fileIO(dir)
    const state = new BrowserState(io, 'win32', {} as HostCapabilities, '0.0')
    state.load()
    state.commitVolatile = vi.fn()
    const bookmarks = new BookmarkService(state)
    const saved = io.readSync!('bookmarks.json')
    if (saved) state.bookmarks = JSON.parse(saved)
    const host = new ElectronImportHost()
    const browser = {
      platform: {
        io,
        info: { os: process.platform === 'win32' ? 'win32' : 'linux', version: '0' },
        capabilities: { passwords: true },
        importHost: host
      },
      state,
      bookmarks,
      history: { importVisits: (v: unknown[]) => ({ imported: v.length, skipped: 0 }) },
      passwords: { store: { unlocked: () => false } }
    } as unknown as Browser
    const imports = new ImportService(browser)
    ;(browser as unknown as { imports: ImportService }).imports = imports
    const linked = new LinkedBrowsers(browser)
    linked.start()
    const sources = (await imports.sources()).filter(
      (s) => s.family === 'chromium' && s.profileId === 'Default'
    )
    console.log(
      'sources',
      sources.map((s) => `${s.browser} running=${s.running} ${s.path}`)
    )
    expect(sources.length).toBeGreaterThan(0)

    if (phase === 'dry') {
      // Read only (a person's own computer): what a first sync would bring in, and whether this
      // build computes the same checksum the browser stamped on its own file.
      for (const s of sources) {
        const path = join(s.path, 'Bookmarks')
        if (!existsSync(path)) {
          console.log(`${s.browser}: no Bookmarks file`)
          continue
        }
        const data = JSON.parse(readFileSync(path, 'utf8'))
        const sums = chromiumChecksums(data.roots)
        const there = flattenImported((await imports.readSourceBookmarks(s)).items)
        const plan = planPull(there, null, [])
        console.log(
          `${s.browser}: ${there.filter((e) => e.url).length} bookmarks, first sync adds ${plan.length}; checksum ${sums.md5 === data.checksum ? 'matches' : `differs (file ${data.checksum}, ours ${sums.md5})`}${data.sync_metadata ? '; account sync on' : ''}`
        )
        expect(sums.md5).toBe(data.checksum)
      }
      return
    }
    if (phase === '1') {
      bookmarks.create({ parentId: BOOKMARKS_BAR_ID, title: 'Pushed from Zenium', url: PUSHED })
      for (const s of sources) await linked.link(s.id, true)
      console.log('status', JSON.stringify(linked.status()))
      for (const s of linked.status()!) expect(s.error).toBeNull()
      for (const s of sources) {
        const file = readFileSync(join(s.path, 'Bookmarks'), 'utf8')
        expect(file, s.browser).toContain(PUSHED)
      }
    } else {
      await linked.syncNow()
      console.log('status', JSON.stringify(linked.status()))
      for (const s of linked.status()!) expect(s.error).toBeNull()
      expect(bookmarks.has(FROM_BROWSER), 'the browser’s own bookmark came in').toBe(true)
      expect(bookmarks.has(PUSHED)).toBe(true)
      for (const s of sources) {
        const file = readFileSync(join(s.path, 'Bookmarks'), 'utf8')
        expect(file, `${s.browser} kept Zenium's bookmark`).toContain(PUSHED)
      }
    }
    linked.stop()
    writeFileSync(join(dir, 'bookmarks.json'), JSON.stringify(state.bookmarks))
  }, 300_000)
})
