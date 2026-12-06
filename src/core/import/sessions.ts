import { decryptOsCrypt, type ChromiumKeys } from './chromiumLogins'
import { decodeMozLz4, isMozLz4 } from './mozlz4'
import { isImportableUrl } from './types'

/**
 * Another browser's open tabs as Zenium spaces. Three readers, one neutral shape:
 *
 * - Chrome, Edge, Brave… keep an append-only command log (`SNSS`, `Sessions/Session_<time>`):
 *   each tab's navigations, its window, its pinned state and tab group, replayed here the way
 *   Chromium's own `RestoreSessionFromCommands` does. Each normal window becomes one space;
 *   its tab groups become folders.
 * - Firefox and its forks keep `sessionstore.jsonlz4` (`recovery.jsonlz4` while running): tabs
 *   with their history entries, pinned state and tab group. Zen adds its spaces (`spaces`, the
 *   tabs' `zenWorkspace`), essentials (`zenEssential`) and folders (`folders`, the tabs'
 *   `groupId`), and since 1.17 keeps the whole sidebar in `zen-sessions.jsonlz4`.
 * - Arc keeps its sidebar in `StorableSidebar.json`: spaces with pinned and unpinned containers
 *   of tabs and folders, and the favourites above them.
 *
 * Tabs whose page is not a web page (`about:`, `chrome://`, `edge://`) are skipped and counted.
 */

export interface ImportedTab {
  url: string
  title: string
}

export interface ImportedTabFolder {
  name: string
  tabs: ImportedTab[]
  collapsed?: boolean
}

export type ImportedSidebarItem =
  ({ type: 'tab' } & ImportedTab) | ({ type: 'folder' } & ImportedTabFolder)

export interface ImportedSpace {
  name: string
  /** An emoji the source showed for the space, when it had one. */
  icon?: string
  /** Pinned tabs and folders, top to bottom. */
  pinned: ImportedSidebarItem[]
  /** The rest, top to bottom. */
  tabs: ImportedSidebarItem[]
}

export interface ImportedSession {
  spaces: ImportedSpace[]
  /** Zen's essentials, Arc's favourites. */
  essentials: ImportedTab[]
  /** Tabs left out: browser pages, empty tabs. */
  skipped: number
}

export function countSessionTabs(session: ImportedSession): number {
  const items = (list: ImportedSidebarItem[]): number =>
    list.reduce((n, item) => n + (item.type === 'tab' ? 1 : item.tabs.length), 0)
  return (
    session.essentials.length +
    session.spaces.reduce((n, s) => n + items(s.pinned) + items(s.tabs), 0)
  )
}

/** An emoji short enough to wear as a space icon; Zen's SVG paths and Arc's icon names are not. */
export function emojiIcon(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const text = value.trim()
  if (!text || text.length > 8 || /[a-z0-9:/.]/i.test(text)) return undefined
  return text
}

// ---------------------------------------------------------------------------
// Chromium: the SNSS command log
// ---------------------------------------------------------------------------

const SNSS_SIGNATURE = 0x53534e53
/** `kFileVersionWithMarker` and the plain version before it; 5 is OSCrypt-sealed. */
const SNSS_VERSIONS = new Set([1, 3])
export const SNSS_ENCRYPTED_VERSION = 5

const CMD = {
  setTabWindow: 0,
  setTabIndexInWindow: 2,
  updateTabNavigation: 6,
  setSelectedNavigationIndex: 7,
  setSelectedTabInIndex: 8,
  setWindowType: 9,
  setPinnedState: 12,
  tabClosed: 16,
  windowClosed: 17,
  setTabGroup: 25,
  setTabGroupMetadata2: 27,
  setWindowUserTitle: 31
} as const

/** `SessionWindow::WindowType`: only normal windows hold the user's tabs. */
const WINDOW_TYPE_NORMAL = 0

export class SessionFormatError extends Error {}

/** Base::Pickle's reader: a 4-byte payload size, then 4-byte-aligned fields. */
class PickleReader {
  private at = 4
  private readonly view: DataView
  private readonly end: number
  constructor(private readonly bytes: Uint8Array) {
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    const size = bytes.length >= 4 ? this.view.getUint32(0, true) : 0
    this.end = Math.min(bytes.length, 4 + size)
  }
  private take(n: number): number {
    const start = this.at
    const aligned = (n + 3) & ~3
    if (start + n > this.end) throw new SessionFormatError('short pickle')
    this.at += aligned
    return start
  }
  int(): number {
    return this.view.getInt32(this.take(4), true)
  }
  uint64(): bigint {
    return this.view.getBigUint64(this.take(8), true)
  }
  string(): string {
    const len = this.int()
    if (len < 0) throw new SessionFormatError('bad length')
    const start = this.take(len)
    return new TextDecoder().decode(this.bytes.subarray(start, start + len))
  }
  string16(): string {
    const len = this.int()
    if (len < 0) throw new SessionFormatError('bad length')
    const start = this.take(len * 2)
    let out = ''
    for (let i = 0; i < len; i++)
      out += String.fromCharCode(this.view.getUint16(start + i * 2, true))
    return out
  }
}

interface SnssTab {
  window: number
  visualIndex: number
  pinned: boolean
  group: string | null
  current: number
  navigations: Map<number, ImportedTab>
}

interface SnssWindow {
  type: number
  selected: number
  title: string
}

/**
 * The commands of an OSCrypt-sealed session file (`Sessions_Encrypted`, version 5): each record
 * is a 32-bit size and a sealed `id + payload`, opened with the profile's keys. A record that
 * will not open ends the read, as a cut-short file does.
 */
export async function readEncryptedSnssCommands(
  bytes: Uint8Array,
  keys: ChromiumKeys
): Promise<Array<[number, Uint8Array]>> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (bytes.length < 8 || view.getUint32(0, true) !== SNSS_SIGNATURE)
    throw new SessionFormatError('This is not a Chromium session file.')
  if (view.getInt32(4, true) !== SNSS_ENCRYPTED_VERSION) return readSnssCommands(bytes)
  const commands: Array<[number, Uint8Array]> = []
  let at = 8
  while (at + 4 <= bytes.length) {
    const size = view.getUint32(at, true)
    at += 4
    if (size === 0 || at + size > bytes.length) break
    const opened = await decryptOsCrypt(bytes.subarray(at, at + size), keys)
    at += size
    if (!opened || opened.length < 1) {
      if (commands.length === 0) throw new SessionFormatError('This session file is encrypted.')
      break
    }
    commands.push([opened[0], opened.subarray(1)])
  }
  return commands
}

/** The version a session file says it is (5: sealed). */
export function snssVersion(bytes: Uint8Array): number {
  if (bytes.length < 8) return -1
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getInt32(4, true)
}

/** The commands of one SNSS file: `[id, payload]` in order. */
export function readSnssCommands(bytes: Uint8Array): Array<[number, Uint8Array]> {
  if (bytes.length < 8) throw new SessionFormatError('This session file is empty.')
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (view.getUint32(0, true) !== SNSS_SIGNATURE)
    throw new SessionFormatError('This is not a Chromium session file.')
  const version = view.getInt32(4, true)
  if (version === SNSS_ENCRYPTED_VERSION)
    throw new SessionFormatError('This session file is encrypted.')
  if (!SNSS_VERSIONS.has(version))
    throw new SessionFormatError(`Unknown session file version ${version}.`)
  const commands: Array<[number, Uint8Array]> = []
  let at = 8
  while (at + 2 <= bytes.length) {
    const size = view.getUint16(at, true)
    at += 2
    // A size the file does not hold is a write cut short (Chromium stops there too).
    if (size === 0 || at + size > bytes.length) break
    commands.push([bytes[at], bytes.subarray(at + 1, at + size)])
    at += size
  }
  return commands
}

/**
 * Replay a Chromium session log into its open windows and tabs (`session_service_commands.cc`):
 * tabs closed later in the log are gone, windows that were closed are gone, and a tab shows the
 * navigation at its selected index.
 */
export function chromiumSession(
  source: Uint8Array | Array<[number, Uint8Array]>,
  browserName: string
): ImportedSession {
  const commands = source instanceof Uint8Array ? readSnssCommands(source) : source
  const tabs = new Map<number, SnssTab>()
  const windows = new Map<number, SnssWindow>()
  const groups = new Map<string, { title: string; collapsed: boolean }>()
  const tab = (id: number): SnssTab => {
    let t = tabs.get(id)
    if (!t) {
      t = {
        window: -1,
        visualIndex: 0,
        pinned: false,
        group: null,
        current: -1,
        navigations: new Map()
      }
      tabs.set(id, t)
    }
    return t
  }
  const win = (id: number): SnssWindow => {
    let w = windows.get(id)
    if (!w) {
      w = { type: WINDOW_TYPE_NORMAL, selected: 0, title: '' }
      windows.set(id, w)
    }
    return w
  }
  for (const [id, payload] of commands) {
    const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength)
    const i32 = (offset: number): number | null =>
      payload.length >= offset + 4 ? view.getInt32(offset, true) : null
    try {
      switch (id) {
        case CMD.setTabWindow: {
          const w = i32(0)
          const t = i32(4)
          if (w !== null && t !== null) tab(t).window = w
          break
        }
        case CMD.setTabIndexInWindow: {
          const t = i32(0)
          const index = i32(4)
          if (t !== null && index !== null) tab(t).visualIndex = index
          break
        }
        case CMD.updateTabNavigation: {
          const pickle = new PickleReader(payload)
          const t = pickle.int()
          const index = pickle.int()
          const url = pickle.string()
          const title = pickle.string16()
          tab(t).navigations.set(index, { url, title })
          break
        }
        case CMD.setSelectedNavigationIndex: {
          const t = i32(0)
          const index = i32(4)
          if (t !== null && index !== null) tab(t).current = index
          break
        }
        case CMD.setSelectedTabInIndex: {
          const w = i32(0)
          const index = i32(4)
          if (w !== null && index !== null) win(w).selected = index
          break
        }
        case CMD.setWindowType: {
          const w = i32(0)
          const type = i32(4)
          if (w !== null && type !== null) win(w).type = type
          break
        }
        case CMD.setPinnedState: {
          const t = i32(0)
          if (t !== null && payload.length >= 5) tab(t).pinned = payload[4] !== 0
          break
        }
        case CMD.tabClosed: {
          const t = i32(0)
          if (t !== null) tabs.delete(t)
          break
        }
        case CMD.windowClosed: {
          const w = i32(0)
          if (w !== null) {
            windows.delete(w)
            for (const [tid, t] of tabs) if (t.window === w) tabs.delete(tid)
          }
          break
        }
        case CMD.setTabGroup: {
          // { int32 tab_id; (pad); uint64 high; uint64 low; bool has_group }
          const t = i32(0)
          if (t === null || payload.length < 25) break
          const has = payload[24] !== 0
          tab(t).group = has
            ? `${view.getBigUint64(8, true).toString(16)}:${view.getBigUint64(16, true).toString(16)}`
            : null
          break
        }
        case CMD.setTabGroupMetadata2: {
          const pickle = new PickleReader(payload)
          const high = pickle.uint64()
          const low = pickle.uint64()
          const title = pickle.string16()
          pickle.int() // colour
          let collapsed = false
          try {
            collapsed = pickle.int() !== 0
          } catch {
            // Before M88 the state was not written.
          }
          groups.set(`${high.toString(16)}:${low.toString(16)}`, { title, collapsed })
          break
        }
        case CMD.setWindowUserTitle: {
          const pickle = new PickleReader(payload)
          const w = pickle.int()
          win(w).title = pickle.string()
          break
        }
        default:
          break
      }
    } catch (error) {
      if (!(error instanceof SessionFormatError) && !(error instanceof RangeError)) throw error
      // One unreadable command: Chromium gives up on the rest; keep what was read.
      break
    }
  }

  const session: ImportedSession = { spaces: [], essentials: [], skipped: 0 }
  const byWindow = new Map<number, SnssTab[]>()
  for (const t of tabs.values()) {
    const w = windows.get(t.window)
    if (!w || w.type !== WINDOW_TYPE_NORMAL) continue
    const list = byWindow.get(t.window) ?? []
    list.push(t)
    byWindow.set(t.window, list)
  }
  let n = 0
  for (const [windowId, list] of byWindow) {
    list.sort((a, b) => a.visualIndex - b.visualIndex)
    const space: ImportedSpace = {
      name:
        windows.get(windowId)?.title || (byWindow.size > 1 ? `${browserName} ${++n}` : browserName),
      pinned: [],
      tabs: []
    }
    const folders = new Map<string, ImportedTabFolder>()
    for (const t of list) {
      const nav = t.navigations.get(t.current) ?? lastNavigation(t.navigations)
      if (!nav || !isImportableUrl(nav.url)) {
        session.skipped += 1
        continue
      }
      const entry: ImportedTab = { url: nav.url, title: nav.title }
      const target = t.pinned ? space.pinned : space.tabs
      if (t.group && !t.pinned) {
        let folder = folders.get(t.group)
        if (!folder) {
          const meta = groups.get(t.group)
          folder = { name: meta?.title || 'Group', tabs: [], collapsed: meta?.collapsed }
          folders.set(t.group, folder)
          target.push({ type: 'folder', ...folder })
          // `push` copied the record; keep the one in the list as the one tabs go into.
          folders.set(t.group, target[target.length - 1] as ImportedTabFolder)
        }
        folders.get(t.group)!.tabs.push(entry)
        continue
      }
      target.push({ type: 'tab', ...entry })
    }
    if (space.pinned.length || space.tabs.length) session.spaces.push(space)
  }
  return session
}

function lastNavigation(navs: Map<number, ImportedTab>): ImportedTab | undefined {
  let best = -Infinity
  let found: ImportedTab | undefined
  for (const [index, nav] of navs)
    if (index > best) {
      best = index
      found = nav
    }
  return found
}

/**
 * Which session file holds the browser's tabs: the newest `Session_<time>` (Chrome 100+ keeps
 * a few), else the older names.
 */
export function newestChromiumSessionFile(names: readonly string[]): string | null {
  const sessions = names.filter((n) => /^Session_\d+$/.test(n)).sort()
  return sessions.length ? sessions[sessions.length - 1] : null
}

// ---------------------------------------------------------------------------
// Firefox and Zen: sessionstore
// ---------------------------------------------------------------------------

interface FirefoxEntry {
  url?: unknown
  title?: unknown
}

interface FirefoxTab {
  entries?: FirefoxEntry[]
  index?: unknown
  pinned?: unknown
  hidden?: unknown
  groupId?: unknown
  zenWorkspace?: unknown
  zenEssential?: unknown
  zenIsEmpty?: unknown
  zenStaticLabel?: unknown
  zenIsGlance?: unknown
}

interface FirefoxWindow {
  tabs?: FirefoxTab[]
  groups?: Array<{ id?: unknown; name?: unknown; collapsed?: unknown }>
  folders?: Array<{
    id?: unknown
    name?: unknown
    collapsed?: unknown
    splitViewGroup?: unknown
    parentId?: unknown
  }>
  spaces?: Array<{ uuid?: unknown; name?: unknown; icon?: unknown; position?: unknown }>
  isPopup?: unknown
}

/** A `.jsonlz4` file's JSON (or plain JSON, which some forks and tests write). */
export function decodeSessionJson(bytes: Uint8Array): unknown {
  const text = isMozLz4(bytes) ? decodeMozLz4(bytes) : new TextDecoder().decode(bytes)
  return JSON.parse(text)
}

function firefoxTab(tab: FirefoxTab): ImportedTab | null {
  const entries = Array.isArray(tab.entries) ? tab.entries : []
  if (entries.length === 0) return null
  const index = Math.min(Math.max(Number(tab.index) || entries.length, 1), entries.length)
  const entry = entries[index - 1]
  const url = typeof entry?.url === 'string' ? entry.url : ''
  if (!isImportableUrl(url)) return null
  const label =
    typeof tab.zenStaticLabel === 'string' && tab.zenStaticLabel ? tab.zenStaticLabel : ''
  return { url, title: label || (typeof entry.title === 'string' ? entry.title : '') }
}

/**
 * A Firefox or Zen session. `zenSidebar` is Zen 1.17's `zen-sessions.jsonlz4` (tabs, folders and
 * spaces for every window at once); without it the windows of `sessionstore` are read, Zen's
 * spaces from the first window that names them. Plain Firefox windows become one space each.
 */
export function firefoxSession(
  sessionstore: unknown,
  browserName: string,
  zenSidebar?: unknown
): ImportedSession {
  const session: ImportedSession = { spaces: [], essentials: [], skipped: 0 }
  const store = (sessionstore ?? {}) as {
    windows?: FirefoxWindow[]
    _closedWindows?: FirefoxWindow[]
  }
  let windows = (Array.isArray(store.windows) ? store.windows : []).filter((w) => !w.isPopup)
  // A session written at a clean exit with "Open previous windows" off keeps them as closed ones.
  if (windows.every((w) => !w.tabs?.length) && Array.isArray(store._closedWindows))
    windows = store._closedWindows.slice(0, 1)
  const sidebar = zenSidebar as FirefoxWindow | undefined
  const zen = sidebar && Array.isArray(sidebar.spaces) && sidebar.spaces.length > 0
  const spaceSource = zen
    ? sidebar
    : windows.find((w) => Array.isArray(w.spaces) && w.spaces.length)
  if (spaceSource?.spaces?.length) {
    // Zen: one Zenium space per Zen space, every window's tabs filed by `zenWorkspace`.
    const tabsSource = zen ? [sidebar] : windows
    const allTabs = tabsSource.flatMap((w) => w.tabs ?? [])
    const folderMeta = new Map<string, { name: string; collapsed: boolean }>()
    for (const w of [...tabsSource, ...windows])
      for (const f of [...(w.folders ?? []), ...(w.groups ?? [])]) {
        if (typeof f.id !== 'string' || (f as { splitViewGroup?: unknown }).splitViewGroup) continue
        folderMeta.set(f.id, {
          name: typeof f.name === 'string' && f.name ? f.name : 'Folder',
          collapsed: f.collapsed === true
        })
      }
    const spaces = [...spaceSource.spaces].sort(
      (a, b) => (Number(a.position) || 0) - (Number(b.position) || 0)
    )
    const byUuid = new Map<
      string,
      { space: ImportedSpace; folders: Map<string, ImportedTabFolder> }
    >()
    for (const s of spaces) {
      if (typeof s.uuid !== 'string') continue
      const space: ImportedSpace = {
        name: typeof s.name === 'string' && s.name ? s.name : 'Space',
        pinned: [],
        tabs: []
      }
      const icon = emojiIcon(s.icon)
      if (icon) space.icon = icon
      byUuid.set(s.uuid, { space, folders: new Map() })
    }
    const firstSpace = byUuid.values().next().value
    const seenEssentials = new Set<string>()
    for (const t of allTabs) {
      if (t.zenIsGlance === true) continue
      const entry = t.zenIsEmpty === true ? null : firefoxTab(t)
      if (!entry) {
        session.skipped += 1
        continue
      }
      if (t.zenEssential === true) {
        if (!seenEssentials.has(entry.url)) session.essentials.push(entry)
        seenEssentials.add(entry.url)
        continue
      }
      const home = (typeof t.zenWorkspace === 'string' && byUuid.get(t.zenWorkspace)) || firstSpace
      if (!home) continue
      const list = t.pinned === true ? home.space.pinned : home.space.tabs
      const groupId = typeof t.groupId === 'string' ? t.groupId : null
      const meta = groupId ? folderMeta.get(groupId) : undefined
      if (groupId && meta) {
        let folder = home.folders.get(groupId)
        if (!folder) {
          list.push({ type: 'folder', name: meta.name, collapsed: meta.collapsed, tabs: [] })
          folder = list[list.length - 1] as ImportedTabFolder
          home.folders.set(groupId, folder)
        }
        folder.tabs.push(entry)
        continue
      }
      list.push({ type: 'tab', ...entry })
    }
    for (const { space } of byUuid.values())
      if (space.pinned.length || space.tabs.length) session.spaces.push(space)
    return session
  }
  // Firefox: one space per window, its tab groups as folders, hidden tabs left out.
  let n = 0
  for (const w of windows) {
    const space: ImportedSpace = {
      name: windows.length > 1 ? `${browserName} ${++n}` : browserName,
      pinned: [],
      tabs: []
    }
    const meta = new Map<string, { name: string; collapsed: boolean }>()
    for (const g of w.groups ?? [])
      if (typeof g.id === 'string')
        meta.set(g.id, {
          name: typeof g.name === 'string' && g.name ? g.name : 'Group',
          collapsed: g.collapsed === true
        })
    const folders = new Map<string, ImportedTabFolder>()
    for (const t of w.tabs ?? []) {
      const entry = t.hidden === true ? null : firefoxTab(t)
      if (!entry) {
        session.skipped += 1
        continue
      }
      const list = t.pinned === true ? space.pinned : space.tabs
      const groupId = typeof t.groupId === 'string' ? t.groupId : null
      const g = groupId ? meta.get(groupId) : undefined
      if (groupId && g && t.pinned !== true) {
        let folder = folders.get(groupId)
        if (!folder) {
          list.push({ type: 'folder', name: g.name, collapsed: g.collapsed, tabs: [] })
          folder = list[list.length - 1] as ImportedTabFolder
          folders.set(groupId, folder)
        }
        folder.tabs.push(entry)
        continue
      }
      list.push({ type: 'tab', ...entry })
    }
    if (space.pinned.length || space.tabs.length) session.spaces.push(space)
  }
  return session
}

// ---------------------------------------------------------------------------
// Arc: StorableSidebar.json
// ---------------------------------------------------------------------------

interface ArcItem {
  id?: unknown
  parentID?: unknown
  childrenIds?: unknown
  title?: unknown
  data?: { tab?: { savedURL?: unknown; savedTitle?: unknown } }
}

/**
 * Arc's sidebar: `sidebar.containers` holds, after the `global` entry, the container with the
 * spaces and every item. Its lists alternate an id and its record. A space's
 * `newContainerIDs` (`containerIDs` in older files) pairs `{pinned: …}` and `{unpinned: …}`
 * markers with the ids of the item holding that half; `topAppsContainerIDs` names the
 * favourites' holder. Items nest through `childrenIds`: a tab has `data.tab`, anything else
 * with children is a folder (a nested folder's tabs join the folder above it: Zenium's folders
 * are one level deep).
 */
export function arcSession(json: unknown): ImportedSession {
  const session: ImportedSession = { spaces: [], essentials: [], skipped: 0 }
  const containers = (json as { sidebar?: { containers?: unknown[] } })?.sidebar?.containers
  if (!Array.isArray(containers)) throw new SessionFormatError('Arc’s sidebar file has no spaces.')
  const main = containers.find(
    (c): c is { spaces?: unknown[]; items?: unknown[]; topAppsContainerIDs?: unknown[] } =>
      !!c && typeof c === 'object' && Array.isArray((c as { spaces?: unknown }).spaces)
  )
  if (!main) throw new SessionFormatError('Arc’s sidebar file has no spaces.')
  const items = new Map<string, ArcItem>()
  for (const item of main.items ?? [])
    if (item && typeof item === 'object' && typeof (item as ArcItem).id === 'string')
      items.set((item as ArcItem).id as string, item as ArcItem)
  const children = (id: string): ArcItem[] => {
    const item = items.get(id)
    const ids = Array.isArray(item?.childrenIds) ? (item.childrenIds as unknown[]) : []
    return ids.flatMap((c) => (typeof c === 'string' && items.has(c) ? [items.get(c)!] : []))
  }
  const asTab = (item: ArcItem): ImportedTab | null => {
    const url = typeof item.data?.tab?.savedURL === 'string' ? item.data.tab.savedURL : ''
    if (!isImportableUrl(url)) return null
    const title =
      (typeof item.title === 'string' && item.title) ||
      (typeof item.data?.tab?.savedTitle === 'string' ? item.data.tab.savedTitle : '')
    return { url, title }
  }
  const flatTabs = (item: ArcItem): ImportedTab[] => {
    if (item.data?.tab) {
      const t = asTab(item)
      if (!t) session.skipped += 1
      return t ? [t] : []
    }
    return children(item.id as string).flatMap(flatTabs)
  }
  const sidebarItems = (holderId: string): ImportedSidebarItem[] =>
    children(holderId).flatMap((child): ImportedSidebarItem[] => {
      if (child.data?.tab) {
        const t = asTab(child)
        if (!t) {
          session.skipped += 1
          return []
        }
        return [{ type: 'tab', ...t }]
      }
      const tabs = children(child.id as string).flatMap(flatTabs)
      if (tabs.length === 0) return []
      return [
        {
          type: 'folder',
          name: typeof child.title === 'string' && child.title ? child.title : 'Folder',
          tabs
        }
      ]
    })
  const markerIds = (list: unknown): { pinned: string[]; unpinned: string[]; other: string[] } => {
    const out = { pinned: [] as string[], unpinned: [] as string[], other: [] as string[] }
    if (!Array.isArray(list)) return out
    for (let i = 0; i + 1 < list.length; i += 2) {
      const marker = list[i]
      const id = list[i + 1]
      if (typeof id !== 'string') continue
      if (marker && typeof marker === 'object' && 'pinned' in marker) out.pinned.push(id)
      else if (marker && typeof marker === 'object' && 'unpinned' in marker) out.unpinned.push(id)
      else out.other.push(id)
    }
    return out
  }
  const favourites = markerIds(main.topAppsContainerIDs)
  const seen = new Set<string>()
  for (const holder of [...favourites.other, ...favourites.pinned, ...favourites.unpinned])
    for (const t of children(holder).flatMap(flatTabs))
      if (!seen.has(t.url)) {
        seen.add(t.url)
        session.essentials.push(t)
      }
  let n = 0
  for (const raw of main.spaces ?? []) {
    if (!raw || typeof raw !== 'object') continue
    const s = raw as {
      title?: unknown
      newContainerIDs?: unknown
      containerIDs?: unknown
      customInfo?: { iconType?: { emoji_v2?: unknown; emoji?: unknown } }
    }
    const ids = markerIds(s.newContainerIDs ?? s.containerIDs)
    const space: ImportedSpace = {
      name: typeof s.title === 'string' && s.title ? s.title : `Space ${++n}`,
      pinned: ids.pinned.flatMap(sidebarItems),
      tabs: ids.unpinned.flatMap(sidebarItems)
    }
    const icon = emojiIcon(s.customInfo?.iconType?.emoji_v2 ?? s.customInfo?.iconType?.emoji)
    if (icon) space.icon = icon
    if (space.pinned.length || space.tabs.length) session.spaces.push(space)
  }
  return session
}

/**
 * Of a Firefox profile's session files (clean-exit file first, then the recovery copies), the one
 * written last, by the `session.lastUpdate` each records; on a tie the earlier in the list. Null
 * when there are none.
 */
export function newestFirefoxStore(stores: readonly unknown[]): unknown {
  let best: unknown = null
  let newest = -Infinity
  for (const store of stores) {
    const written = Number(
      (store as { session?: { lastUpdate?: unknown } } | null)?.session?.lastUpdate ?? 0
    )
    const at = Number.isFinite(written) ? written : 0
    if (best === null || at > newest) {
      best = store
      newest = at
    }
  }
  return best
}
