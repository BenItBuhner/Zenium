import type {
  ArchivedTabEntry,
  ArchivedTabSummary,
  ClosedEntry,
  ClosedEntrySummary,
  ClosedTabEntry,
  ClosedWindowEntry,
  CrashRestoreOffer,
  NavigationSnapshot,
  NavigationSnapshotEntry,
  Rect,
  Space,
  Tab,
  WindowKind
} from '../shared/types'
import { PRIVATE_CONTAINER_ID } from '../shared/types'
import { displayUrl } from '../shared/url'
import { newId } from '../shared/ids'
import type { Browser } from './browser'
import type { ZenWindow } from './window'
import {
  addTabToSplit,
  createSplitGroup,
  createTabRecord,
  folderOpened,
  getSpace,
  insertTabIntoSpace
} from './model'
import { closedTabIds } from './navigationState'

/** Entries remembered (a window with all its tabs counts as one). */
export const RECENTLY_CLOSED_MAX = 25

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

/** Where a closed tab sat, so it can go back to the same place. */
export interface ClosedTabPlacement {
  spaceId: string | null
  folderId: string | null
  index: number
  windowId: string | null
}

export function closedTabEntry(
  tab: Tab,
  placement: ClosedTabPlacement,
  navigation: NavigationSnapshot | null,
  closedAt: number,
  split?: ClosedTabEntry['split']
): ClosedTabEntry {
  return {
    ...(split && split.tabIds.length >= 2 ? { split } : {}),
    kind: 'tab',
    id: newId('closed'),
    closedAt,
    tab: {
      ...tab,
      splitGroupId: null,
      discarded: true,
      loading: false,
      audible: false,
      // The toolbox went with the page: a session's own, never in the entry.
      devtools: undefined,
      // So did the tracker report behind the blocked count: the document's own, never written.
      blockedSites: undefined,
      // Reopened by the user later, not by the app that once sent the URL.
      fromIntent: false
    },
    spaceId: placement.spaceId,
    folderId: placement.folderId,
    index: placement.index,
    windowId: placement.windowId,
    navigation
  }
}

export function closedWindowEntry(
  windowKind: WindowKind,
  bounds: Rect | null,
  activeTabId: string | null,
  tabs: ClosedTabEntry[],
  closedAt: number
): ClosedWindowEntry {
  return { kind: 'window', id: newId('closed'), closedAt, windowKind, bounds, activeTabId, tabs }
}

/** Newest first, capped; private tabs never make it in. */
export function pushClosed(list: ClosedEntry[], entry: ClosedEntry): ClosedEntry[] {
  return [entry, ...list].slice(0, RECENTLY_CLOSED_MAX)
}

export function summarizeClosed(entry: ClosedEntry): ClosedEntrySummary {
  if (entry.kind === 'tab') {
    const tab = entry.tab
    return {
      id: entry.id,
      kind: 'tab',
      title: tab.customTitle ?? tab.title ?? displayUrl(tab.url),
      url: tab.url,
      favicon: tab.favicon,
      closedAt: entry.closedAt,
      tabCount: 1
    }
  }
  const active = entry.tabs.find((t) => t.tab.id === entry.activeTabId) ?? entry.tabs[0]
  const activeTab = active?.tab
  return {
    id: entry.id,
    kind: 'window',
    title: activeTab ? (activeTab.customTitle ?? activeTab.title) : 'Window',
    url: activeTab?.url ?? null,
    favicon: activeTab?.favicon ?? null,
    closedAt: entry.closedAt,
    tabCount: entry.tabs.length
  }
}

/** A stored entry's split, kept only when well formed. */
function sanitizeClosedSplit(raw: unknown): Pick<ClosedTabEntry, 'split'> {
  if (!raw || typeof raw !== 'object') return {}
  const { tabIds, layout } = raw as { tabIds?: unknown; layout?: unknown }
  if (!Array.isArray(tabIds) || !tabIds.every((id) => typeof id === 'string')) return {}
  if (tabIds.length < 2) return {}
  if (layout !== 'vertical' && layout !== 'horizontal' && layout !== 'grid') return {}
  return { split: { tabIds: [...tabIds], layout } }
}

/** Keep only well-formed entries of a stored list (a corrupt document must not take the UI down). */
export function sanitizeClosedEntries(raw: unknown): ClosedEntry[] {
  if (!Array.isArray(raw)) return []
  const out: ClosedEntry[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const e = item as Partial<ClosedEntry>
    if (typeof e.id !== 'string' || typeof e.closedAt !== 'number') continue
    if (e.kind === 'tab') {
      const t = e as Partial<ClosedTabEntry>
      if (!t.tab || typeof t.tab !== 'object' || typeof t.tab.url !== 'string') continue
      if (t.tab.containerId === PRIVATE_CONTAINER_ID) continue
      out.push({
        kind: 'tab',
        id: e.id,
        closedAt: e.closedAt,
        tab: createTabRecord({
          ...t.tab,
          spaceId: t.tab.spaceId ?? null,
          containerId: t.tab.containerId ?? 'default',
          discarded: true
        }),
        spaceId: t.spaceId ?? null,
        folderId: t.folderId ?? null,
        index: typeof t.index === 'number' ? t.index : 0,
        windowId: t.windowId ?? null,
        navigation: sanitizeSnapshot(t.navigation),
        ...sanitizeClosedSplit(t.split)
      })
    } else if (e.kind === 'window') {
      const w = e as Partial<ClosedWindowEntry>
      if (w.windowKind === 'private') continue
      const tabs = sanitizeClosedEntries(w.tabs).filter(
        (t): t is ClosedTabEntry => t.kind === 'tab'
      )
      if (tabs.length === 0) continue
      out.push({
        kind: 'window',
        id: e.id,
        closedAt: e.closedAt,
        windowKind: w.windowKind === 'unsynced' ? 'unsynced' : 'synced',
        bounds: w.bounds ?? null,
        activeTabId: typeof w.activeTabId === 'string' ? w.activeTabId : null,
        tabs
      })
    }
  }
  return out.slice(0, RECENTLY_CLOSED_MAX)
}

/**
 * The Inactive tabs archive as stored (TAB-20): each entry a closed-tab entry with its
 * `archivedAt`, read one at a time so the recently closed list's cap does not apply – the
 * archive holds what the passes put there (`INACTIVE_TABS_MAX_PER_PASS` a pass). An entry
 * without a usable `archivedAt` reads its `closedAt`, the same moment.
 */
export function sanitizeArchivedEntries(raw: unknown): ArchivedTabEntry[] {
  if (!Array.isArray(raw)) return []
  const out: ArchivedTabEntry[] = []
  for (const item of raw) {
    const [entry] = sanitizeClosedEntries([item])
    if (!entry || entry.kind !== 'tab') continue
    const archivedAt = (item as Partial<ArchivedTabEntry>).archivedAt
    out.push({
      ...entry,
      archivedAt: typeof archivedAt === 'number' ? archivedAt : entry.closedAt
    })
  }
  return out
}

/** An archived tab as its row reads it: title, address, favicon, last use and when it was archived. */
export function summarizeArchived(entry: ArchivedTabEntry): ArchivedTabSummary {
  const tab = entry.tab
  return {
    id: entry.id,
    title: tab.customTitle ?? tab.title ?? displayUrl(tab.url),
    url: tab.url,
    favicon: tab.favicon,
    lastActiveAt: tab.lastActiveAt,
    archivedAt: entry.archivedAt
  }
}

/** Chrome keeps 50 entries per tab; a stored stack is cut to the same. */
export const NAVIGATION_ENTRIES_MAX = 50

/**
 * A stack's host state (`NavigationSnapshot.hostState`, Android's `WebView.saveState` bundle as
 * base64) is kept up to this size, like an entry's page state on desktop; a longer one – a long
 * stack of pages with big forms – is left out and the host loads the current entry instead.
 */
export const NAVIGATION_HOST_STATE_MAX_CHARS = 64 * 1024

/** Whether `value` is a host state blob worth keeping: a non-empty string within the cap. */
export function isKeepableHostState(value: unknown): value is string {
  return (
    typeof value === 'string' && value !== '' && value.length <= NAVIGATION_HOST_STATE_MAX_CHARS
  )
}

/**
 * A stored back/forward stack, or null when it is not one. Entries keep their URL and title;
 * `pageState` (the engine's serialised scroll and form state) stays when it is a string. The
 * current index is clamped into the entries that survived. The stack's `hostState` stays only
 * when it is a string within `NAVIGATION_HOST_STATE_MAX_CHARS` and every entry survived: cut to
 * `NAVIGATION_ENTRIES_MAX` (or rid of a malformed entry), the list is not the one it describes.
 */
export function sanitizeSnapshot(value: unknown): NavigationSnapshot | null {
  if (!value || typeof value !== 'object') return null
  const s = value as Partial<NavigationSnapshot>
  if (!Array.isArray(s.entries) || typeof s.index !== 'number') return null
  const entries: NavigationSnapshotEntry[] = []
  for (const item of s.entries) {
    if (!item || typeof item !== 'object') continue
    const e = item as Partial<NavigationSnapshotEntry>
    if (typeof e.url !== 'string' || e.url === '') continue
    const entry: NavigationSnapshotEntry = {
      url: e.url,
      title: typeof e.title === 'string' ? e.title : ''
    }
    if (typeof e.pageState === 'string' && e.pageState !== '') entry.pageState = e.pageState
    entries.push(entry)
  }
  if (entries.length === 0) return null
  const kept = entries.slice(-NAVIGATION_ENTRIES_MAX)
  const dropped = entries.length - kept.length
  const index = Math.min(Math.max(Math.round(s.index) - dropped, 0), kept.length - 1)
  const out: NavigationSnapshot = { entries: kept, index }
  if (kept.length === s.entries.length && isKeepableHostState(s.hostState))
    out.hostState = s.hostState
  return out
}

// ---------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------

/**
 * Recently closed tabs and windows (Firefox's "Recently Closed" lists, Ctrl+Shift+T). Entries
 * live in `BrowserState.recentlyClosed` so they persist with the profile; restoring a tab puts
 * it back where it was, with its back/forward stack, and a window comes back whole.
 */
export class SessionService {
  private crashOffer: CrashRestoreOffer | null = null
  /** The last session's pages wait for the user's answer: windows do not load them on their own. */
  private holdingPages = false

  constructor(private readonly browser: Browser) {}

  // ---------------------------------------------------------------------------
  // After an unclean exit
  // ---------------------------------------------------------------------------

  /** The offer the chrome shows ("Restore pages?"), or null. */
  crashRestoreOffer(): CrashRestoreOffer | null {
    return this.crashOffer
  }

  /** While true, windows load nothing on their own (at startup, on focus) – the user decides. */
  holdsPages(): boolean {
    return this.holdingPages
  }

  /**
   * Startup after a run that did not shut down cleanly – the tabs are back in the sidebar, none
   * of their pages loaded yet. The setting decides: "ask" holds the pages and has the chrome offer
   * them (Chrome's "Restore pages?" bubble), "always" restores as after a clean exit, "never"
   * starts on a fresh tab with the last session's tabs kept unloaded (a page that took the
   * browser down does not come back on its own either way).
   */
  onUncleanStart(): void {
    const mode = this.browser.state.settings.crashRestore
    if (mode === 'always') return
    this.holdingPages = true
    if (mode === 'never') {
      this.startFresh()
      return
    }
    this.crashOffer = {
      tabCount: this.browser.tabs.openTabCount(),
      windowCount: this.browser.allWindows().length
    }
  }

  /** The user answered the offer: Restore loads the pages that were showing, Dismiss starts fresh. */
  crashRestore(restore: boolean): void {
    if (!this.crashOffer && !this.holdingPages) return
    this.crashOffer = null
    this.holdingPages = false
    if (restore) {
      for (const win of this.browser.allWindows()) this.browser.tabs.claimVisible(win)
    } else {
      this.startFresh()
    }
    this.browser.state.commitVolatile()
  }

  private startFresh(): void {
    this.holdingPages = false
    const win = this.browser.allWindows()[0]
    if (win) this.browser.openFreshTab(win)
  }

  // ---------------------------------------------------------------------------
  // Recently closed
  // ---------------------------------------------------------------------------

  recentlyClosed(): ClosedEntry[] {
    return this.browser.state.recentlyClosed
  }

  summaries(): ClosedEntrySummary[] {
    return this.browser.state.recentlyClosed.map(summarizeClosed)
  }

  /** Remember a closed tab (private tabs are never kept). */
  pushTab(entry: ClosedTabEntry): void {
    if (entry.tab.containerId === PRIVATE_CONTAINER_ID) return
    this.push(entry)
  }

  /** Remember a closed window with the tabs that went with it. */
  pushWindow(entry: ClosedWindowEntry): void {
    if (entry.windowKind === 'private' || entry.tabs.length === 0) return
    this.push(entry)
  }

  private push(entry: ClosedEntry): void {
    const state = this.browser.state
    // The entry's tabs keep their host-state documents; the entries it pushes out lose theirs.
    const evicted = state.recentlyClosed.slice(RECENTLY_CLOSED_MAX - 1)
    for (const id of closedTabIds([entry, ...evicted])) state.navigationState.touch(id)
    state.recentlyClosed = pushClosed(state.recentlyClosed, entry)
    this.changed()
  }

  /** Ctrl+Shift+T: bring back the newest entry (a window entry as a whole window). */
  reopenClosed(win: ZenWindow = this.browser.focusedWindow()): void {
    const newest = this.browser.state.recentlyClosed[0]
    if (newest) this.restoreClosed(newest.id, win)
  }

  /**
   * Bring back one entry: a tab to its place and to the front – or, `background` (a middle or
   * Ctrl click on the History page's Recently closed row, §10.1), to its place alone, the tab
   * that was active staying so; a window entry is a whole window and comes back as one. Returns
   * the tab brought back (a window's active one), or null for an entry that is not there.
   */
  restoreClosed(
    id: string,
    win: ZenWindow = this.browser.focusedWindow(),
    background = false
  ): Tab | null {
    const state = this.browser.state
    const entry = state.recentlyClosed.find((e) => e.id === id)
    if (!entry) return null
    state.recentlyClosed = state.recentlyClosed.filter((e) => e.id !== id)
    let restored: Tab | null
    if (entry.kind === 'tab') {
      restored = this.restoreTab(entry, win)
      if (!background) this.showRestored(restored, win)
    } else {
      restored = this.restoreWindow(entry, win)
    }
    this.changed()
    return restored
  }

  /**
   * Bring back every entry, the newest first – the closes run backwards, so a tab whose index
   * was counted with an earlier-closed neighbour already gone finds that neighbour back in place
   * before it – and end on the newest one, as one Ctrl+Shift+T would have.
   */
  restoreAll(win: ZenWindow = this.browser.focusedWindow()): void {
    let front: Tab | null = null
    for (const entry of [...this.browser.state.recentlyClosed]) {
      const tab = this.restoreClosed(entry.id, win, true)
      front ??= tab
    }
    if (front) this.showRestored(front, win)
  }

  /**
   * Put back an entry that is not on the recently closed list – an Inactive tabs archive entry
   * (TAB-20, `InactiveTabsService`): the tab into its place as {@link restoreTab} puts a closed
   * one, and to the front unless `background`. The caller owns the entry's list.
   */
  restoreEntry(
    entry: ClosedTabEntry,
    win: ZenWindow = this.browser.focusedWindow(),
    background = false
  ): Tab {
    const tab = this.restoreTab(entry, win)
    if (!background) this.showRestored(tab, win)
    return tab
  }

  /**
   * A restored tab to the front in the window that holds it: the window it was closed from when
   * that is still open – Chrome puts a tab back into its own window and brings the window
   * forward – else `win`, where the user asked.
   */
  private showRestored(tab: Tab, win: ZenWindow): void {
    const home = this.windowOf(tab.windowId) ?? win
    this.browser.tabs.activateTab(tab.id, home)
    if (home !== win) home.host.focus()
  }

  private windowOf(windowId: string | null): ZenWindow | null {
    if (!windowId) return null
    return this.browser.allWindows().find((w) => w.id === windowId && w.alive) ?? null
  }

  clearRecentlyClosed(): void {
    const state = this.browser.state
    if (state.recentlyClosed.length === 0) return
    for (const id of closedTabIds(state.recentlyClosed)) state.navigationState.touch(id)
    state.recentlyClosed = []
    this.changed()
  }

  private changed(): void {
    this.browser.state.commit()
    for (const w of this.browser.allWindows()) w.send('session.recentlyClosedChanged', undefined)
  }

  /**
   * Put a closed tab back: into its space (or the window's own space for blank windows), at
   * its old position, in its folder when that still exists – in the window it was closed from
   * when that is still open, else in `win`. Its back/forward stack is replayed once the page
   * loads.
   */
  private restoreTab(closed: ClosedTabEntry, from: ZenWindow): Tab {
    const { tabs } = this.browser
    const m = this.browser.state.model
    const win = this.windowOf(closed.windowId) ?? from
    let space = (closed.spaceId ? getSpace(m, closed.spaceId) : undefined) ?? win.activeSpace()
    if (win.localSpace) space = win.localSpace
    const tab = createTabRecord({
      ...closed.tab,
      spaceId: closed.tab.essential && !space.windowId ? null : space.id,
      containerId: win.isPrivate ? PRIVATE_CONTAINER_ID : closed.tab.containerId,
      folderId: closed.folderId && m.folders[closed.folderId] ? closed.folderId : null,
      discarded: true
    })
    if (m.tabs[tab.id]) tab.id = newId('tab')
    m.tabs[tab.id] = tab
    if (
      tab.essential &&
      !space.windowId &&
      m.essentialTabIds.length < this.browser.state.settings.essentialsMax
    ) {
      m.essentialTabIds.splice(Math.min(closed.index, m.essentialTabIds.length), 0, tab.id)
      tab.windowId = null
    } else {
      tab.essential = false
      if (tab.folderId && m.folders[tab.folderId]?.spaceId !== space.id) tab.folderId = null
      insertTabIntoSpace(m, space, tab, closed.index)
      tab.windowId = tabs.ownerWindowIdFor(tab, space, win)
      // Back into its group: the group is open again (a saved one no longer, TAB-16).
      folderOpened(m, tab.folderId, Date.now())
    }
    tab.bookmarked = this.browser.bookmarks.has(tab.url)
    if (closed.split && !tab.essential) this.rejoinSplit(tab, closed.tab.id, closed.split, space)
    if (closed.navigation && closed.navigation.entries.length > 1)
      tabs.setPendingNavigation(tab.id, this.withHostState(closed.tab.id, closed.navigation))
    // The closed tab's id now names another live tab, or a private one: its document follows them.
    if (tab.id !== closed.tab.id || tab.containerId === PRIVATE_CONTAINER_ID)
      this.browser.state.navigationState.touch(closed.tab.id)
    return tab
  }

  /**
   * A reopened tab goes back into the split it was closed from (Ctrl+Shift+T on a split pane
   * brings the split back, not a lone tab): beside the panes still open in the same space, in
   * its old place among them. The panes that stayed are a split of their own when two or more
   * did – the tab joins it – or a lone tab once the close dissolved the split – the two make it
   * again, in the old layout. A pane that has since gone into another split, or to another
   * space, is left where the user put it.
   */
  private rejoinSplit(
    tab: Tab,
    closedId: string,
    split: NonNullable<ClosedTabEntry['split']>,
    space: Space
  ): void {
    const m = this.browser.state.model
    const old = split.tabIds
    const partners = old.filter((id) => {
      const t = id !== closedId ? m.tabs[id] : undefined
      if (!t || t.spaceId !== space.id || t.windowId !== tab.windowId) return false
      if (!t.splitGroupId) return true
      // Still in what is left of the old split (only its own panes in it).
      const group = m.splitGroups[t.splitGroupId]
      return group !== undefined && group.tabIds.every((g) => old.includes(g))
    })
    if (partners.length === 0) return
    const at = old.indexOf(closedId)
    const groupId = partners.map((id) => m.tabs[id].splitGroupId).find((g) => g) ?? null
    if (groupId) {
      const group = m.splitGroups[groupId]
      // Its old place: after the panes that stood before it and are still in the split.
      const before = old.slice(0, Math.max(0, at)).filter((id) => group.tabIds.includes(id))
      const index = before.length ? group.tabIds.indexOf(before[before.length - 1]) + 1 : 0
      addTabToSplit(m, groupId, tab.id, index)
      return
    }
    const loose = partners.filter((id) => !m.tabs[id].splitGroupId)
    const order = old.map((id) => (id === closedId ? tab.id : id))
    const ids = order.filter((id) => id === tab.id || loose.includes(id))
    createSplitGroup(m, space.id, ids, split.layout)
  }

  /**
   * The stack a closed entry holds, with the host's blob: in memory within a run; after a
   * relaunch from the closed tab's `navigation/` document, when that describes this very list.
   */
  private withHostState(closedTabId: string, navigation: NavigationSnapshot): NavigationSnapshot {
    if (navigation.hostState !== undefined) return navigation
    const hostState = this.browser.state.navigationState.hostStateFor(closedTabId, navigation)
    return hostState === undefined ? navigation : { ...navigation, hostState }
  }

  /**
   * A closed window comes back as a window of the same kind holding the same tabs, its active
   * tab selected; returns that tab.
   */
  private restoreWindow(closed: ClosedWindowEntry, from: ZenWindow): Tab | null {
    const { browser } = this
    if (!browser.state.capabilities.windows) {
      // One window only (Android): the tabs come back into the current one.
      let last: Tab | null = null
      for (const t of closed.tabs) last = this.restoreTab(t, from)
      if (last) browser.tabs.activateTab(last.id, from)
      return last
    }
    const kind: WindowKind = closed.windowKind === 'unsynced' ? 'unsynced' : 'synced'
    const win = browser.createWindow({ kind, from, bounds: closed.bounds, empty: true })
    const restored = new Map<string, Tab>()
    for (const t of closed.tabs) restored.set(t.tab.id, this.restoreTab(t, win))
    const active =
      (closed.activeTabId ? restored.get(closed.activeTabId) : undefined) ??
      [...restored.values()][0] ??
      null
    if (active) browser.tabs.activateTab(active.id, win)
    browser.state.commit()
    return active
  }
}
