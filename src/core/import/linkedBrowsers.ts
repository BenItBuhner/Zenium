import type { ImportSource, LinkedBrowserStatus } from '../../shared/types'
import type { Browser } from '../browser'
import { JsonStore } from '../store/JsonStore'
import {
  ROOT_OF_SLOT,
  baseOf,
  flattenImported,
  flattenZenium,
  planPull,
  planPush,
  type LinkBase,
  type LinkEntry,
  type LinkSlot
} from './browserLink'
import { addToChromiumBookmarks, emptyChromiumBookmarks } from './chromiumBookmarksWriter'
import { CHROMIUM_FILES, FIREFOX_FILES, isChromium, joinPath } from './locations'

/**
 * Keep in sync (Settings › Import): a browser profile on this computer that Zenium follows in
 * the background, so the switch away from it can be gradual – Edge on a tablet still saving
 * into the same account, say, which Edge on this computer then holds.
 *
 * - Bookmarks go both ways (`browserLink.ts`): what changed there since the last run comes in
 *   (added, removed, renamed, moved); what was saved in Zenium goes out, only as additions,
 *   only to Chrome-family browsers, and only while that browser is closed.
 * - History comes in from the newest visit already brought in.
 * - Passwords come in while Zenium's vault is open; it is never opened for this.
 *
 * Runs at launch (after a pause), every few minutes, and at once when a browser is linked. A
 * file that has not changed since the last run is not read again. The state is this device's
 * alone (`linked-browsers.json`): the profiles are paths on this computer.
 */

export const LINK_INTERVAL_MS = 5 * 60_000
const FIRST_RUN_DELAY_MS = 20_000

interface LinkRecord {
  source: string
  /** What the other browser held at the last sync; null before the first. */
  base: LinkBase | null
  /** URLs Zenium held at the last sync that the other browser held too (or were known before). */
  known: string[]
  historySince: number
  stamps: Partial<Record<'bookmarks' | 'history' | 'passwords', number>>
  lastSync: number | null
  error: string | null
  waiting: number
}

interface Persisted {
  version: 1
  links: LinkRecord[]
}

export class LinkedBrowsers {
  private readonly store: JsonStore<Persisted>
  private links: LinkRecord[] = []
  private timer: ReturnType<typeof setTimeout> | null = null
  private running: Promise<void> | null = null
  private syncing = new Set<string>()
  private stopped = false

  constructor(
    private readonly browser: Browser,
    private readonly now: () => number = () => Date.now()
  ) {
    this.store = new JsonStore<Persisted>(browser.platform.io, 'linked-browsers.json', 200)
  }

  start(): void {
    const saved = this.store.readSync()
    this.links = Array.isArray(saved?.links) ? saved!.links.filter(validRecord) : []
    if (this.links.length) this.schedule(FIRST_RUN_DELAY_MS)
  }

  stop(): void {
    this.stopped = true
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    this.store.flushSync()
  }

  /** Absent where this host cannot read other browsers' profiles. */
  status(): LinkedBrowserStatus[] | undefined {
    if (!this.browser.imports.canLink) return undefined
    return this.links.map((l) => ({
      source: l.source,
      lastSync: l.lastSync,
      syncing: this.syncing.has(l.source),
      waiting: l.waiting,
      error: l.error
    }))
  }

  async link(sourceId: string, on: boolean): Promise<LinkedBrowserStatus[]> {
    const existing = this.links.find((l) => l.source === sourceId)
    if (!on) {
      if (existing) {
        this.links = this.links.filter((l) => l !== existing)
        this.save()
      }
      return this.status() ?? []
    }
    if (!this.browser.imports.canLink) return []
    if (!existing) {
      const sources = await this.browser.imports.sources()
      if (!sources.some((s) => s.id === sourceId && s.browser !== 'file'))
        return this.status() ?? []
      this.links.push({
        source: sourceId,
        base: null,
        known: [],
        historySince: 0,
        stamps: {},
        lastSync: null,
        error: null,
        waiting: 0
      })
      this.save()
    }
    await this.syncNow()
    return this.status() ?? []
  }

  /** Run every link once (a run already going is joined). */
  syncNow(): Promise<void> {
    if (this.running) return this.running
    this.running = this.runAll().finally(() => {
      this.running = null
      if (!this.stopped && this.links.length) this.schedule(LINK_INTERVAL_MS)
    })
    return this.running
  }

  private schedule(ms: number): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = setTimeout(() => {
      this.timer = null
      void this.syncNow()
    }, ms)
    ;(this.timer as { unref?: () => void }).unref?.()
  }

  private async runAll(): Promise<void> {
    if (this.links.length === 0 || this.browser.imports.running) return
    const sources = await this.browser.imports.sources()
    for (const link of [...this.links]) {
      if (this.stopped || !this.links.includes(link)) continue
      const source = sources.find((s) => s.id === link.source)
      this.syncing.add(link.source)
      this.publish()
      try {
        if (!source) throw new Error('This browser profile is no longer on this computer.')
        await this.syncOne(link, source)
        link.error = null
        link.lastSync = this.now()
      } catch (error) {
        link.error = error instanceof Error ? error.message : String(error)
      } finally {
        this.syncing.delete(link.source)
        this.save()
        this.publish()
      }
    }
  }

  private async syncOne(link: LinkRecord, source: ImportSource): Promise<void> {
    const host = this.browser.platform.importHost
    const stamp = async (path: string): Promise<number | null> =>
      host?.modifiedAt ? await host.modifiedAt(path) : null
    const changed = (kind: keyof LinkRecord['stamps'], at: number | null): boolean =>
      at === null || link.stamps[kind] !== at

    // Firefox keeps its places database locked while it runs: wait for it to close.
    const firefoxBusy = source.family === 'firefox' && source.running

    // Bookmarks (a Chrome-family profile with none yet still takes Zenium's)
    if ((source.kinds.includes('bookmarks') || source.family === 'chromium') && !firefoxBusy) {
      const path = bookmarksPath(source)
      const at = path ? await stamp(path) : null
      const pushPending = link.waiting > 0 || link.base === null
      if (changed('bookmarks', at) || pushPending || this.zeniumChangedSince(link)) {
        await this.syncBookmarks(link, source)
        link.stamps.bookmarks = (path ? await stamp(path) : null) ?? undefined
      }
    }

    // History
    if (source.kinds.includes('history') && !firefoxBusy) {
      const path = historyPath(source)
      const at = path ? await stamp(path) : null
      if (changed('history', at)) {
        link.historySince = await this.browser.imports.pullHistory(source, link.historySince)
        link.stamps.history = at ?? undefined
      }
    }

    // Passwords (only while the vault is open; a closed vault leaves the stamp so it retries)
    if (source.kinds.includes('passwords') && !firefoxBusy) {
      const path = passwordsPath(source)
      const at = path ? await stamp(path) : null
      if (changed('passwords', at)) {
        try {
          if (await this.browser.imports.pullPasswords(source))
            link.stamps.passwords = at ?? undefined
        } catch {
          // A password that will not open is the import's to report; sync carries on.
        }
      }
    }
  }

  /** Zenium's bookmark URLs differ from what the last sync left (something was saved here). */
  private zeniumChangedSince(link: LinkRecord): boolean {
    const known = new Set(link.known)
    for (const n of this.browser.bookmarks.all())
      if (n.type === 'url' && n.url && !known.has(n.url)) return true
    return false
  }

  private async syncBookmarks(link: LinkRecord, source: ImportSource): Promise<void> {
    const imports = this.browser.imports
    const host = this.browser.platform.importHost
    const missing =
      source.family === 'chromium' &&
      (await host?.stat(joinPath(source.path, CHROMIUM_FILES.bookmarks))) === 'missing'
    const there = missing ? [] : flattenImported((await imports.readSourceBookmarks(source)).items)

    // In: what changed there since the last sync.
    this.applyPull(planPull(there, link.base, flattenZenium(this.browser.bookmarks.all())))

    // Out: what was saved in Zenium that the other browser lacks.
    const zenium = flattenZenium(this.browser.bookmarks.all())
    const known = new Set(link.known)
    const out = isChromium(source.browser) ? planPush(zenium, known, there) : []
    let waiting = out.length
    if (out.length && !source.running && (await this.stillClosed(source))) {
      waiting = (await this.pushChromium(source, out)) ? 0 : out.length
    }

    // The next base is what the other browser held before anything was added to it: what was
    // pushed is confirmed by the next read (and pushed again if the browser wrote over it).
    link.base = baseOf(there)
    const thereUrls = new Set(there.filter((e) => e.url).map((e) => e.url))
    link.known = zenium
      .filter((z) => z.url && (thereUrls.has(z.url) || known.has(z.url)))
      .map((z) => z.url)
    link.known = [...new Set(link.known)]
    link.waiting = isChromium(source.browser) ? waiting : 0
  }

  private async stillClosed(source: ImportSource): Promise<boolean> {
    const fresh = (await this.browser.imports.sources()).find((s) => s.id === source.id)
    return fresh !== undefined && !fresh.running
  }

  private async pushChromium(source: ImportSource, entries: LinkEntry[]): Promise<boolean> {
    const host = this.browser.platform.importHost
    if (!host?.replaceBookmarksFile) return false
    const path = joinPath(source.path, CHROMIUM_FILES.bookmarks)
    const text =
      (await host.stat(path)) === 'missing' ? emptyChromiumBookmarks() : await host.readText(path)
    const result = addToChromiumBookmarks(text, entries, this.now())
    if (result.added === 0) return true
    // One more look right before the write: a browser opened meanwhile would write over it.
    if (!(await this.stillClosed(source))) return false
    await host.replaceBookmarksFile(path, result.text)
    return true
  }

  private applyPull(ops: ReturnType<typeof planPull>): void {
    if (ops.length === 0) return
    const bookmarks = this.browser.bookmarks
    for (const op of ops) {
      if (op.type === 'remove') bookmarks.removeTree(op.id)
      else if (op.type === 'rename') bookmarks.update(op.id, { title: op.title })
      else if (op.type === 'move') {
        const folder = this.folderFor(op.entry.path)
        bookmarks.move([op.id], folder)
        if (bookmarks.get(op.id)?.title !== op.entry.title)
          bookmarks.update(op.id, { title: op.entry.title })
      } else {
        bookmarks.create({
          parentId: this.folderFor(op.entry.path),
          title: op.entry.title,
          url: op.entry.url
        })
      }
    }
  }

  /** The Zenium folder at `path`, made where missing. */
  private folderFor(path: readonly string[]): string {
    const bookmarks = this.browser.bookmarks
    const [slot, ...titles] = path
    let parent = ROOT_OF_SLOT[slot as LinkSlot] ?? ROOT_OF_SLOT.other
    for (const title of titles) {
      const found = bookmarks
        .getChildren(parent)
        .find((c) => c.type === 'folder' && c.title === title)
      parent = found ? found.id : (bookmarks.createFolder(parent, title)?.id ?? parent)
    }
    return parent
  }

  private save(): void {
    this.store.write({ version: 1, links: this.links })
  }

  private publish(): void {
    this.browser.state.commitVolatile()
  }
}

function validRecord(value: unknown): value is LinkRecord {
  const r = value as LinkRecord | null
  return (
    !!r && typeof r.source === 'string' && Array.isArray(r.known) && typeof r.stamps === 'object'
  )
}

function bookmarksPath(source: ImportSource): string | null {
  if (source.family === 'chromium') return joinPath(source.path, CHROMIUM_FILES.bookmarks)
  if (source.family === 'firefox') return joinPath(source.path, FIREFOX_FILES.places)
  return null
}

function historyPath(source: ImportSource): string | null {
  if (source.family === 'chromium') return joinPath(source.path, CHROMIUM_FILES.history)
  if (source.family === 'firefox') return joinPath(source.path, FIREFOX_FILES.places)
  return null
}

function passwordsPath(source: ImportSource): string | null {
  if (source.family === 'chromium') return joinPath(source.path, CHROMIUM_FILES.logins[0])
  if (source.family === 'firefox') return joinPath(source.path, 'logins.json')
  return null
}
