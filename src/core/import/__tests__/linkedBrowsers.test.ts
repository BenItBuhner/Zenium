import { describe, expect, it, vi } from 'vitest'
import type { HostCapabilities } from '../../../shared/types'
import { BOOKMARKS_BAR_ID, OTHER_BOOKMARKS_ID } from '../../../shared/bookmarks'
import type { Browser } from '../../browser'
import type { StoreIO } from '../../platform'
import { BookmarkService } from '../../bookmarks'
import { BrowserState } from '../../state'
import { ImportService } from '../service'
import { LinkedBrowsers } from '../linkedBrowsers'
import type { ImportedVisit } from '../types'
import { FakeImportHost, chromiumHistorySchema } from './helpers'

const CHROME = '/home/b/.config/google-chrome'
const PROFILE = `${CHROME}/Default`
const BOOKMARKS = `${PROFILE}/Bookmarks`
const NOW = Date.UTC(2026, 11, 13)
const webkit = (ms: number): number => ms * 1000 + 11_644_473_600_000_000

class Host extends FakeImportHost {
  writes: string[] = []
  mtimes = new Map<string, number>()
  async modifiedAt(path: string): Promise<number | null> {
    return this.entries.has(path) ? (this.mtimes.get(path) ?? 1) : null
  }
  async replaceBookmarksFile(path: string, text: string): Promise<void> {
    this.writes.push(path)
    this.file(path, text)
    this.touch(path)
  }
  touch(path: string): void {
    this.mtimes.set(path, (this.mtimes.get(path) ?? 1) + 1)
  }
}

function chromeBookmarks(bar: Array<{ name: string; url: string }>): string {
  let id = 10
  return JSON.stringify({
    checksum: '',
    roots: {
      bookmark_bar: {
        children: bar.map((b) => ({
          id: String(id++),
          type: 'url',
          date_added: '13350000000000000',
          ...b
        })),
        id: '1',
        name: 'Favorites bar',
        type: 'folder'
      },
      other: { children: [], id: '2', name: 'Other favorites', type: 'folder' },
      synced: { children: [], id: '3', name: 'Mobile favorites', type: 'folder' }
    },
    version: 1
  })
}

function setup(): {
  host: Host
  bookmarks: BookmarkService
  linked: LinkedBrowsers
  visits: ImportedVisit[]
  files: Map<string, string>
  browser: Browser
} {
  const files = new Map<string, string>()
  const io: StoreIO = {
    readSync: (name: string) => files.get(name) ?? null,
    write: async (name: string, text: string) => void files.set(name, text),
    writeSync: (name: string, text: string) => void files.set(name, text)
  } as StoreIO
  const state = new BrowserState(io, 'linux', {} as HostCapabilities, '0.0')
  state.load()
  state.commitVolatile = vi.fn()
  const bookmarks = new BookmarkService(state)
  const host = new Host('/home/b')
  host.file(
    `${CHROME}/Local State`,
    JSON.stringify({ profile: { info_cache: { Default: { name: 'Person 1' } } } })
  )
  host.file(BOOKMARKS, chromeBookmarks([{ name: 'Mail', url: 'https://mail.test/' }]))
  const visits: ImportedVisit[] = []
  const browser = {
    platform: {
      io,
      info: { os: 'linux', version: '0' },
      capabilities: { passwords: true },
      importHost: host
    },
    state,
    bookmarks,
    history: {
      importVisits: (v: ImportedVisit[]) => {
        visits.push(...v)
        return { imported: v.length, skipped: 0 }
      }
    },
    passwords: { store: { unlocked: () => false } }
  } as unknown as Browser
  const imports = new ImportService(browser, () => NOW)
  ;(browser as unknown as { imports: ImportService }).imports = imports
  const linked = new LinkedBrowsers(browser, () => NOW)
  return { host, bookmarks, linked, visits, files, browser }
}

const barUrls = (b: BookmarkService): string[] =>
  b.getChildren(BOOKMARKS_BAR_ID).map((n) => n.url ?? `[${n.title}]`)

describe('LinkedBrowsers', () => {
  it('links a Chrome profile: its bookmarks come in, Zenium’s go out, then changes flow both ways', async () => {
    const h = setup()
    h.bookmarks.create({ parentId: OTHER_BOOKMARKS_ID, title: 'Docs', url: 'https://docs.test/' })
    const source = (await h.browser.imports.sources())[0]
    const status = await h.linked.link(source.id, true)
    expect(status).toEqual([
      { source: source.id, lastSync: NOW, syncing: false, waiting: 0, error: null }
    ])
    expect(barUrls(h.bookmarks)).toEqual(['https://mail.test/'])
    // Zenium's bookmark went to Chrome's Other bookmarks.
    const chrome = JSON.parse(await h.host.readText(BOOKMARKS))
    expect(chrome.roots.other.children.map((c: { url: string }) => c.url)).toEqual([
      'https://docs.test/'
    ])
    expect(chrome.checksum).toMatch(/^[0-9a-f]{32}$/)

    // Removed in Chrome → removed in Zenium; added in Chrome → added in Zenium.
    const now = JSON.parse(await h.host.readText(BOOKMARKS))
    now.roots.bookmark_bar.children = [
      {
        id: '40',
        type: 'url',
        name: 'News',
        url: 'https://news.test/',
        date_added: '13350000000000000'
      }
    ]
    h.host.file(BOOKMARKS, JSON.stringify(now))
    h.host.touch(BOOKMARKS)
    await h.linked.syncNow()
    expect(barUrls(h.bookmarks)).toEqual(['https://news.test/'])
    // Docs (pushed earlier) is still in both.
    expect(h.bookmarks.has('https://docs.test/')).toBe(true)

    // Deleted in Zenium: not brought back, and Chrome keeps its copy (Zenium never deletes there).
    const docs = h.bookmarks.findByUrl('https://docs.test/')[0]
    h.bookmarks.removeTree(docs.id)
    await h.linked.syncNow()
    expect(h.bookmarks.has('https://docs.test/')).toBe(false)
    expect(await h.host.readText(BOOKMARKS)).toContain('https://docs.test/')
    h.linked.stop()
  })

  it('gives a Chrome profile that never saved a bookmark its first Bookmarks file', async () => {
    const h = setup()
    h.host.remove(BOOKMARKS)
    h.host.sqlite(`${PROFILE}/History`, chromiumHistorySchema)
    h.bookmarks.create({ parentId: BOOKMARKS_BAR_ID, title: 'First', url: 'https://first.test/' })
    const source = (await h.browser.imports.sources())[0]
    const [status] = await h.linked.link(source.id, true)
    expect(status.error).toBeNull()
    const data = JSON.parse(await h.host.readText(BOOKMARKS))
    expect(data.roots.bookmark_bar.children.map((c: { url: string }) => c.url)).toEqual([
      'https://first.test/'
    ])
    expect(data.checksum).toMatch(/^[0-9a-f]{32}$/)
    h.linked.stop()
  })

  it('holds Zenium’s new bookmarks while Chrome runs and sends them once it closes', async () => {
    const h = setup()
    const source = (await h.browser.imports.sources())[0]
    await h.linked.link(source.id, true)
    h.host.symlink(`${CHROME}/SingletonLock`)
    h.bookmarks.create({ parentId: BOOKMARKS_BAR_ID, title: 'Later', url: 'https://later.test/' })
    await h.linked.syncNow()
    expect(h.linked.status()![0].waiting).toBe(1)
    expect(h.host.writes).toEqual([])
    h.host.remove(`${CHROME}/SingletonLock`)
    await h.linked.syncNow()
    expect(h.linked.status()![0].waiting).toBe(0)
    expect(await h.host.readText(BOOKMARKS)).toContain('https://later.test/')
    h.linked.stop()
  })

  it('pushes again if Chrome wrote over what was added, and never deletes it from Zenium', async () => {
    const h = setup()
    h.bookmarks.create({ parentId: BOOKMARKS_BAR_ID, title: 'Mine', url: 'https://mine.test/' })
    const source = (await h.browser.imports.sources())[0]
    await h.linked.link(source.id, true)
    // Chrome (opened in the meantime) wrote its old tree back.
    h.host.file(BOOKMARKS, chromeBookmarks([{ name: 'Mail', url: 'https://mail.test/' }]))
    h.host.touch(BOOKMARKS)
    await h.linked.syncNow()
    expect(h.bookmarks.has('https://mine.test/')).toBe(true)
    expect(await h.host.readText(BOOKMARKS)).toContain('https://mine.test/')
    h.linked.stop()
  })

  it('brings history in from the newest visit already taken, and remembers links across launches', async () => {
    const h = setup()
    const T = Date.UTC(2026, 10, 1)
    const seed = (count: number): void => {
      h.host.sqlite(`${PROFILE}/History`, (db) => {
        chromiumHistorySchema(db)
        db.prepare('INSERT INTO urls(id, url, title, last_visit_time) VALUES (1, ?, ?, ?)').run(
          'https://a.test/',
          'A',
          webkit(T)
        )
        const visit = db.prepare(
          'INSERT INTO visits(id, url, visit_time, transition) VALUES (?, 1, ?, 0)'
        )
        for (let i = 0; i < count; i++) visit.run(i + 1, webkit(T + i * 1000))
      })
    }
    seed(2)
    const source = (await h.browser.imports.sources())[0]
    await h.linked.link(source.id, true)
    expect(h.visits.map((v) => v.at)).toEqual([T, T + 1000])
    seed(3)
    h.host.touch(`${PROFILE}/History`)
    await h.linked.syncNow()
    expect(h.visits.map((v) => v.at)).toEqual([T, T + 1000, T + 2000])
    h.linked.stop()
    const again = new LinkedBrowsers(h.browser, () => NOW)
    again.start()
    expect(again.status()!.map((s) => s.source)).toEqual([source.id])
    again.stop()
    // Unlinking forgets it.
    const after = new LinkedBrowsers(h.browser, () => NOW)
    after.start()
    await after.link(source.id, false)
    expect(after.status()).toEqual([])
    after.stop()
  })
})
