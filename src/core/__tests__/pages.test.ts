import { describe, expect, it } from 'vitest'
import {
  DEFAULT_CONTAINER_ID,
  PRIVATE_CONTAINER_ID,
  type HostCapabilities,
  type Platform as PlatformOs,
  type Tab
} from '../../shared/types'
import { INTERNAL_PAGES, type InternalPageRegistry } from '../../shared/internalPages'
import { Browser } from '../browser'
import type { ZenWindow } from '../window'
import type {
  ClipboardHost,
  Platform,
  SessionHost,
  ShellHost,
  StoreIO,
  TabView,
  TabViewHost,
  WindowHost
} from '../platform'
import { createSpace, createTabRecord } from '../model'
import { PageService } from '../pages'

function memoryIo(initial: string | null = null): StoreIO {
  const files: Record<string, string> = {}
  return {
    readSync: (name) => files[name] ?? initial,
    write: async (name, text) => {
      files[name] = text
    },
    writeSync: (name, text) => {
      files[name] = text
    }
  }
}

function stub<T extends object>(overrides: Partial<T> = {}): T {
  return new Proxy(overrides as T, {
    get: (target, key) =>
      key in target ? Reflect.get(target, key) : key === 'then' ? undefined : () => undefined
  })
}

interface Sent {
  name: string
  payload: unknown
  /** The window whose chrome received it. */
  winId: string
}

interface Fixture {
  browser: Browser
  win: ZenWindow
  /** Tab ids a page view was created for, in order. */
  viewsFor: string[]
  /** URLs loaded into page views, in order. */
  loaded: string[]
  /** Events the core sent the chrome. */
  sent: Sent[]
  /** `host.focus()` calls per window id (a window brought to the front). */
  raised: Map<string, number>
  /** Text put on the clipboard, in order. */
  copied: string[]
  /** URLs handed to the system share sheet, in order. */
  shared: string[]
  /** How often the host was told to wipe the private session (`sessions.clearPrivate`). */
  privateCleared: { count: number }
}

function fixture(
  opts: {
    pageTabs?: boolean
    /** A host with several windows (the desktop); one window (Android) by default. */
    windows?: boolean
    /** Private browsing as tabs of the one window (Android); off by default. */
    privateTabs?: boolean
    /**
     * Whether the host serves the new tab page (`zen://newtab`). Left to the stub's truthy
     * answer unless given: false is the phone, whose new tab is the empty one.
     */
    newTabPage?: boolean
    /** Host OS. Android by default so existing page-tab cases stay on the phone. */
    os?: PlatformOs
    profile?: unknown
    pages?: InternalPageRegistry
  } = {}
): Fixture {
  const viewsFor: string[] = []
  const loaded: string[] = []
  const sent: Sent[] = []
  const raised = new Map<string, number>()
  const copied: string[] = []
  const shared: string[] = []
  const privateCleared = { count: 0 }
  const capabilities = stub<HostCapabilities>({
    windows: opts.windows ?? false,
    privateTabs: opts.privateTabs ?? false,
    updates: false,
    agents: false,
    pageTabs: opts.pageTabs ?? true,
    ...(opts.newTabPage === undefined ? {} : { newTabPage: opts.newTabPage })
  })
  const platform: Platform = {
    info: { os: opts.os ?? 'android', version: '0.0.0' },
    capabilities,
    io: memoryIo(opts.profile === undefined ? null : JSON.stringify(opts.profile)),
    windows: {
      create: (win: ZenWindow) => {
        let alive = true
        return stub<WindowHost>({
          get alive() {
            return alive
          },
          contentSize: () => ({ width: 412, height: 915 }),
          normalBounds: () => null,
          isFullScreen: () => false,
          isMaximized: () => false,
          isFocused: () => true,
          isVisible: () => true,
          focus: () => {
            raised.set(win.id, (raised.get(win.id) ?? 0) + 1)
          },
          close: () => {
            alive = false
          },
          send: (name: string, payload: unknown) => {
            sent.push({ name, payload, winId: win.id })
          }
        })
      }
    },
    views: stub<TabViewHost>({
      createView: (tab: Tab) => {
        viewsFor.push(tab.id)
        let url = ''
        return stub<TabView>({
          isDestroyed: () => false,
          isVisible: () => false,
          hasDocument: () => url !== '',
          getURL: () => url,
          getTitle: () => '',
          canGoBack: () => false,
          canGoForward: () => false,
          getZoom: () => 1,
          loadURL: (u: string) => {
            url = u
            loaded.push(u)
          }
        })
      }
    }),
    menus: stub(),
    dialogs: stub(),
    clipboard: stub<ClipboardHost>({
      writeText: (text: string) => {
        copied.push(text)
      }
    }),
    shell: stub<ShellHost>({
      share: async (payload: { url?: string }) => {
        shared.push(payload.url ?? '')
      }
    }),
    net: stub(),
    downloads: stub(),
    sessions: stub<SessionHost>({
      clearPrivate: async () => {
        privateCleared.count += 1
      }
    }),
    app: stub(),
    readabilitySource: () => null
  }
  const browser = new Browser(platform)
  // A registry on trial (a document page before the desktop registers it) replaces the service.
  if (opts.pages) {
    ;(browser as { pages: PageService }).pages = new PageService(browser, opts.pages)
  }
  browser.state.settings.onboardingDone = true
  browser.start()
  const win = browser.focusedWindow()
  return { browser, win, viewsFor, loaded, sent, raised, copied, shared, privateCleared }
}

function activeTab(f: Fixture): Tab | undefined {
  return f.browser.tabs.activeTabFor(f.win)
}

function spaceUrls(f: Fixture): string[] {
  return f.win.activeSpace().tabIds.map((id) => f.browser.tabs.tab(id)?.url ?? '?')
}

function openSite(f: Fixture, url: string): Tab {
  return f.browser.tabs.createTab({ url, active: true }, f.win)
}

function openPage(f: Fixture, section?: string | null, openerTabId?: string | null): string | null {
  return f.browser.handleCommand(f.win, 'page.open', {
    id: 'settings',
    section,
    openerTabId
  }) as string | null
}

/** The tab's back – the toolbar's, the bottom bar's and the system's are all `tab.back`. */
function back(f: Fixture, tabId: string): void {
  f.browser.handleCommand(f.win, 'tab.back', { tabId })
}

describe('opening Settings as a tab', () => {
  it('creates an active zen://settings tab next to its opener, without a page view', () => {
    const f = fixture()
    const site = openSite(f, 'https://a.test/')
    const viewsBefore = f.viewsFor.length
    const id = openPage(f)
    const tab = f.browser.tabs.tab(id ?? undefined)
    expect(tab).toBeDefined()
    expect(tab?.url).toBe('zen://settings')
    expect(tab?.title).toBe('Settings')
    expect(tab?.favicon).toBeNull()
    expect(tab?.discarded).toBe(false)
    expect(tab?.openerTabId).toBe(site.id)
    expect(activeTab(f)?.id).toBe(id)
    expect(f.viewsFor.length).toBe(viewsBefore)
    expect(spaceUrls(f).indexOf('zen://settings')).toBe(spaceUrls(f).indexOf('https://a.test/') + 1)
  })

  it('opens straight into a section, still called Settings, with the landing page beneath it', () => {
    const f = fixture()
    openSite(f, 'https://a.test/')
    const id = openPage(f, 'privacy') ?? ''
    const tab = f.browser.tabs.tab(id)
    expect(tab?.url).toBe('zen://settings/privacy')
    expect(tab?.title).toBe('Settings')
    // v2 §10.2: a link into a section has the landing beneath it in history.
    expect(tab?.canGoBack).toBe(true)
    back(f, id)
    expect(f.browser.tabs.tab(id)?.url).toBe('zen://settings')
    expect(f.browser.tabs.tab(id)?.canGoBack).toBe(false)
  })

  it('reuses the Settings tab already open in the space and moves it to the section', () => {
    const f = fixture()
    openSite(f, 'https://a.test/')
    const first = openPage(f, 'look')
    openSite(f, 'https://b.test/')
    const again = openPage(f, 'privacy')
    expect(again).toBe(first)
    expect(spaceUrls(f).filter((u) => u.startsWith('zen://settings'))).toHaveLength(1)
    expect(activeTab(f)?.id).toBe(first)
    expect(activeTab(f)?.url).toBe('zen://settings/privacy')
    // The reuse remembered where it came from: back goes to Look and Feel.
    expect(activeTab(f)?.canGoBack).toBe(true)
  })

  it('reuses without moving when no section is asked for, and lands when null is', () => {
    const f = fixture()
    openSite(f, 'https://a.test/')
    const id = openPage(f, 'look')
    openSite(f, 'https://b.test/')
    openPage(f, undefined)
    expect(activeTab(f)?.id).toBe(id)
    expect(activeTab(f)?.url).toBe('zen://settings/look')
    openPage(f, null)
    expect(activeTab(f)?.url).toBe('zen://settings')
  })

  it('keeps one Settings tab per window: opening from another space switches to it (v2 §10.1)', () => {
    const f = fixture()
    const home = f.win.activeSpaceId
    openSite(f, 'https://a.test/')
    const first = openPage(f)
    const other = createSpace('Other', '')
    f.browser.state.model.spaces.push(other)
    f.browser.tabs.switchSpace(other.id, f.win)
    openSite(f, 'https://b.test/')
    const again = openPage(f, 'privacy')
    expect(again).toBe(first)
    expect(f.win.activeSpaceId).toBe(home)
    expect(activeTab(f)?.id).toBe(first)
    expect(activeTab(f)?.url).toBe('zen://settings/privacy')
    expect(
      Object.values(f.browser.state.model.tabs).filter((t) => t.url.startsWith('zen://settings'))
    ).toHaveLength(1)
  })

  it('falls back to the settings overlay on a host without page tabs (the desktop)', () => {
    const f = fixture({ pageTabs: false })
    openSite(f, 'https://a.test/')
    const before = spaceUrls(f)
    const result = openPage(f, 'resources')
    expect(result).toBeNull()
    expect(spaceUrls(f)).toEqual(before)
    expect(f.sent.filter((s) => s.name === 'overlay.open').pop()?.payload).toEqual({
      kind: 'settings',
      section: 'resources'
    })
  })

  it('opens the New Tab section from the new tab page’s Customise as a tab of this tab, never the overlay', () => {
    const f = fixture()
    f.browser.handleCommand(f.win, 'newtab.open', undefined)
    const ntp = activeTab(f)!
    expect(ntp.url).toBe('zen://newtab')
    f.browser.newTab.handleAction(ntp.id, { type: 'customize' })
    const settings = activeTab(f)
    expect(settings?.url).toBe('zen://settings/newtab')
    expect(settings?.openerTabId).toBe(ntp.id)
    expect(f.sent.some((s) => s.name === 'overlay.open')).toBe(false)
  })
})

describe('typed and external page addresses', () => {
  it('opens the page tab from the URL bar with the current tab as opener, leaving it alone', () => {
    const f = fixture()
    const site = openSite(f, 'https://a.test/')
    f.browser.handleCommand(f.win, 'urlbar.submit', {
      input: 'zenium://settings/look',
      newTab: false,
      tabId: site.id,
      background: false
    })
    const tab = activeTab(f)
    expect(tab?.url).toBe('zen://settings/look')
    expect(tab?.openerTabId).toBe(site.id)
    expect(f.browser.tabs.tab(site.id)?.url).toBe('https://a.test/')
  })

  it('spends the empty new tab the address was typed into: no stray New Tab stays behind', () => {
    const f = fixture()
    openSite(f, 'https://a.test/')
    const blank = f.browser.tabs.createTab({ url: 'zen://newtab', active: true }, f.win)
    f.browser.handleCommand(f.win, 'urlbar.submit', {
      input: 'zenium://settings',
      newTab: false,
      tabId: blank.id,
      background: false
    })
    expect(activeTab(f)?.url).toBe('zen://settings')
    expect(f.browser.tabs.tab(blank.id)).toBeUndefined()
    expect(f.win.activeSpace().tabIds).not.toContain(blank.id)
    expect(spaceUrls(f).filter((u) => u === 'zen://settings')).toHaveLength(1)
  })

  it('moves the Settings tab itself when the address is typed into it', () => {
    const f = fixture()
    openSite(f, 'https://a.test/')
    const id = openPage(f)
    f.browser.handleCommand(f.win, 'urlbar.submit', {
      input: 'zenium://settings/about',
      newTab: false,
      tabId: id,
      background: false
    })
    expect(spaceUrls(f).filter((u) => u.startsWith('zen://settings'))).toHaveLength(1)
    expect(activeTab(f)?.url).toBe('zen://settings/about')
  })

  it('opens a deep link from outside the app without an opener, marked as the intent’s', () => {
    const f = fixture()
    openSite(f, 'https://a.test/')
    f.browser.openExternalUrl('zenium://settings/privacy', f.win, { fromIntent: true })
    const tab = activeTab(f)
    expect(tab?.url).toBe('zen://settings/privacy')
    expect(tab?.openerTabId).toBeNull()
    // The chrome's root-back rule reads this: back at the landing returns to the app that sent it.
    expect(tab?.fromIntent).toBe(true)
    // A second deep link reuses the tab.
    f.browser.openExternalUrl('zenium://settings/look', f.win, { fromIntent: true })
    expect(spaceUrls(f).filter((u) => u.startsWith('zen://settings'))).toHaveLength(1)
    expect(activeTab(f)?.url).toBe('zen://settings/look')
  })

  it('does not mark a page the browser opens on its own behalf as another app’s', () => {
    const f = fixture()
    openSite(f, 'https://a.test/')
    f.browser.openExternalUrl('zenium://settings', f.win)
    expect(activeTab(f)?.fromIntent).toBe(false)
  })
})

describe('History, the bookmarks manager and Downloads as page tabs (styling pass 6, v2 §10.1)', () => {
  const PAGES = [
    ['history', 'history.open', 'History'],
    ['bookmarks', 'bookmarks.open', 'Bookmarks'],
    ['downloads', 'downloads.open', 'Downloads']
  ] as const

  function overlays(f: Fixture): unknown[] {
    return f.sent.filter((s) => s.name === 'overlay.open').map((s) => s.payload)
  }

  it('opens one chrome page tab per window from the shortcut’s action and re-focuses it on a second press', () => {
    for (const [id, action, title] of PAGES) {
      const f = fixture()
      const site = openSite(f, 'https://a.test/')
      f.browser.actions.run(action, { sourceTabId: site.id, win: f.win })
      const tab = activeTab(f)
      expect(tab?.url).toBe(`zen://${id}`)
      expect(tab?.title).toBe(title)
      expect(tab?.openerTabId).toBe(site.id)
      // A chrome page: no page view, nothing loaded.
      expect(f.viewsFor).not.toContain(tab?.id)
      expect(f.browser.pages.isChromePage(tab!)).toBe(true)
      // Something else in front, then the shortcut again: the one tab is re-focused.
      openSite(f, 'https://b.test/')
      f.browser.actions.run(action, { sourceTabId: null, win: f.win })
      expect(activeTab(f)?.id).toBe(tab?.id)
      expect(spaceUrls(f).filter((u) => u.startsWith(`zen://${id}`))).toHaveLength(1)
      expect(overlays(f)).toEqual([])
    }
  })

  it('opens the tab from the typed zenium:// address, the chrome:// one and a deep link, one per window', () => {
    for (const [id] of PAGES) {
      const f = fixture()
      const site = openSite(f, 'https://a.test/')
      f.browser.handleCommand(f.win, 'urlbar.submit', {
        input: `zenium://${id}`,
        newTab: false,
        tabId: site.id,
        background: false
      })
      const tab = activeTab(f)
      expect(tab?.url).toBe(`zen://${id}`)
      expect(tab?.openerTabId).toBe(site.id)
      expect(f.browser.tabs.tab(site.id)?.url).toBe('https://a.test/')
      f.browser.tabs.activateTab(site.id, f.win)
      f.browser.handleCommand(f.win, 'urlbar.submit', {
        input: `chrome://${id}`,
        newTab: false,
        tabId: site.id,
        background: false
      })
      expect(activeTab(f)?.id).toBe(tab?.id)
      f.browser.openExternalUrl(`zenium://${id}`, f.win, { fromIntent: true })
      expect(activeTab(f)?.id).toBe(tab?.id)
      expect(spaceUrls(f).filter((u) => u.startsWith(`zen://${id}`))).toHaveLength(1)
    }
  })

  it('carries the page’s query: @history and @bookmarks search the page, a folder opens the manager on it', () => {
    const f = fixture()
    const site = openSite(f, 'https://a.test/')
    f.browser.handleCommand(f.win, 'urlbar.submit', {
      input: '@history zen browser',
      newTab: false,
      tabId: site.id,
      background: false
    })
    const history = activeTab(f)
    expect(history?.url).toBe('zen://history?q=zen+browser')
    expect(history?.title).toBe('History')
    // The search of the open tab changes: the tab is re-focused and moved, a step it can back out of.
    f.browser.tabs.activateTab(site.id, f.win)
    f.browser.handleCommand(f.win, 'urlbar.submit', {
      input: '@history other',
      newTab: false,
      tabId: site.id,
      background: false
    })
    expect(activeTab(f)?.id).toBe(history?.id)
    expect(activeTab(f)?.url).toBe('zen://history?q=other')
    expect(activeTab(f)?.canGoBack).toBe(true)
    back(f, history!.id)
    expect(activeTab(f)?.url).toBe('zen://history?q=zen+browser')
    // A plain open leaves the search as it is; the landing (section null) with no query clears it.
    f.browser.pages.open('history', undefined, f.win)
    expect(activeTab(f)?.url).toBe('zen://history?q=zen+browser')
    f.browser.pages.open('history', null, f.win)
    expect(activeTab(f)?.url).toBe('zen://history')

    const bookmarks = f.browser.pages.open('bookmarks', null, f.win, undefined, {
      query: { folder: 'f_work' }
    })
    expect(f.browser.tabs.tab(bookmarks ?? undefined)?.url).toBe('zen://bookmarks?folder=f_work')
    f.browser.handleCommand(f.win, 'urlbar.submit', {
      input: '@bookmarks zen',
      newTab: false,
      tabId: bookmarks,
      background: false
    })
    expect(activeTab(f)?.id).toBe(bookmarks)
    expect(activeTab(f)?.url).toBe('zen://bookmarks?q=zen')
    expect(spaceUrls(f).filter((u) => u.startsWith('zen://bookmarks'))).toHaveLength(1)
  })

  it('is the phone’s panel or sheet on its layout although the host has page tabs, the query as the overlay knows it', () => {
    const f = fixture()
    f.browser.handleCommand(f.win, 'window.formFactor', { formFactor: 'phone' })
    const site = openSite(f, 'https://a.test/')
    const before = spaceUrls(f)
    for (const [id, action] of PAGES) {
      f.browser.actions.run(action, { sourceTabId: site.id, win: f.win })
      expect(overlays(f).pop()).toEqual({ kind: id, section: undefined, folderId: undefined })
    }
    expect(
      f.browser.pages.open('bookmarks', null, f.win, undefined, { query: { folder: 'f1' } })
    ).toBeNull()
    expect(overlays(f).pop()).toEqual({ kind: 'bookmarks', section: undefined, folderId: 'f1' })
    // Typed, the address opens the panel too, the tab left alone.
    f.browser.handleCommand(f.win, 'urlbar.submit', {
      input: 'zenium://history',
      newTab: false,
      tabId: site.id,
      background: false
    })
    expect(overlays(f).pop()).toEqual({ kind: 'history', section: undefined, folderId: undefined })
    expect(spaceUrls(f)).toEqual(before)
    // Settings names no layouts: the phone's Settings is the tab.
    expect(f.browser.pages.opensPageAsTab('settings', f.win)).toBe(true)
    expect(f.browser.pages.opensPageAsTab('history', f.win)).toBe(false)
    // The tablet's layout holds the tabs as the desktop's does.
    f.browser.handleCommand(f.win, 'window.formFactor', { formFactor: 'tablet' })
    expect(f.browser.pages.opensPageAsTab('downloads', f.win)).toBe(true)
  })

  it('falls back to the overlay on a host without page tabs', () => {
    const f = fixture({ pageTabs: false })
    openSite(f, 'https://a.test/')
    for (const [id, action] of PAGES) {
      f.browser.actions.run(action, { sourceTabId: null, win: f.win })
      expect(overlays(f).pop()).toEqual({ kind: id, section: undefined, folderId: undefined })
    }
    expect(spaceUrls(f).some((u) => u.startsWith('zen://history'))).toBe(false)
  })

  it('opens the three pages from a private window in the regular window used last, none in the private one', () => {
    const f = fixture({ windows: true })
    openSite(f, 'https://a.test/')
    const priv = f.browser.createWindow({ kind: 'private', from: f.win })
    if (!priv.isPrivate || !priv.localSpace) throw new Error('a private window has a local space')
    const privBefore = [...priv.localSpace.tabIds]
    for (const [id, action] of PAGES) {
      f.browser.actions.run(action, { sourceTabId: null, win: priv })
      const tab = f.browser.tabs.tab(f.browser.tabs.activeTabFor(f.win)?.id)
      expect(tab?.url).toBe(`zen://${id}`)
      expect(f.browser.tabs.windowFor(tab?.id ?? '')).toBe(f.win)
      expect(tab?.openerTabId).toBeNull()
      expect(tab?.containerId).toBe(DEFAULT_CONTAINER_ID)
      expect(f.browser.tabs.isPrivate(tab!)).toBe(false)
    }
    expect(priv.localSpace.tabIds).toEqual(privBefore)
    expect(f.browser.tabs.privateTabs()).toHaveLength(1)
    expect(f.raised.get(f.win.id)).toBe(3)
    // Typed into the private tab: the same reroute, the private tab left on its page.
    const privTab = f.browser.tabs.tab(privBefore[0])!
    f.browser.tabs.navigate(privTab.id, 'https://p.test/')
    f.browser.handleCommand(priv, 'urlbar.submit', {
      input: 'zenium://downloads',
      newTab: false,
      tabId: privTab.id,
      background: false
    })
    expect(f.browser.tabs.tab(privTab.id)?.url).toBe('https://p.test/')
    expect(
      Object.values(f.browser.state.model.tabs).filter((t) => t.url.startsWith('zen://downloads'))
    ).toHaveLength(1)
    expect(overlays(f)).toEqual([])
  })

  it('never shares a split and takes no star', () => {
    const f = fixture()
    const a = openSite(f, 'https://a.test/')
    for (const [id] of PAGES) {
      const tabId = f.browser.pages.open(id, undefined, f.win) ?? ''
      f.browser.tabs.createSplit([a.id, tabId], 'vertical', f.win)
      expect(f.browser.tabs.tab(tabId)?.splitGroupId).toBeNull()
      expect(f.browser.bookmarkable(`zen://${id}`)).toBe(false)
    }
  })
})

describe('the chrome:// addresses Chrome Android serves, typed on the phone (SET-66)', () => {
  function overlays(f: Fixture): unknown[] {
    return f.sent.filter((s) => s.name === 'overlay.open').map((s) => s.payload)
  }

  function phone(): Fixture {
    const f = fixture({ newTabPage: false })
    f.browser.handleCommand(f.win, 'window.formFactor', { formFactor: 'phone' })
    return f
  }

  function type(f: Fixture, input: string, tabId: string, newTab = false): void {
    f.browser.handleCommand(f.win, 'urlbar.submit', { input, newTab, tabId, background: false })
  }

  it('loads chrome://version as the zen://version document in the tab it was typed into, starred as chrome://version is', () => {
    const f = phone()
    const site = openSite(f, 'https://a.test/')
    type(f, 'chrome://version', site.id)
    const tab = f.browser.tabs.tab(site.id)
    // A document page: the view loads it like any document, no chrome page and no overlay.
    expect(tab?.url).toBe('zen://version')
    expect(f.loaded).toContain('zen://version')
    expect(f.browser.pages.isChromePage(tab!)).toBe(false)
    expect(overlays(f)).toEqual([])
    expect(f.browser.bookmarkable('zen://version')).toBe(true)
    // The other spellings land on the same document; each open is its own tab, as Chrome's is.
    const other = openSite(f, 'https://b.test/')
    type(f, 'about:version', other.id)
    expect(f.browser.tabs.tab(other.id)?.url).toBe('zen://version')
    type(f, 'zenium://version', other.id, true)
    expect(activeTab(f)?.id).not.toBe(other.id)
    expect(activeTab(f)?.url).toBe('zen://version')
    expect(spaceUrls(f).filter((u) => u === 'zen://version')).toHaveLength(3)
  })

  it('makes chrome://newtab the empty tab the phone opens, the served page on a host that has it', () => {
    const f = phone()
    const site = openSite(f, 'https://a.test/')
    type(f, 'chrome://newtab', site.id)
    // The phone serves no new tab page: the tab is the empty one its chrome draws the page over.
    expect(f.browser.tabs.tab(site.id)?.url).toBe('zen://blank')
    type(f, 'zenium://newtab', site.id, true)
    expect(activeTab(f)?.id).not.toBe(site.id)
    expect(activeTab(f)?.url).toBe('zen://blank')
    expect(spaceUrls(f).some((u) => u.startsWith('zen://newtab'))).toBe(false)
    expect(overlays(f)).toEqual([])
    // A host with the page (the desktop) loads the page, as it did.
    const desktop = fixture({ windows: true, newTabPage: true })
    const home = openSite(desktop, 'https://a.test/')
    type(desktop, 'chrome://newtab', home.id)
    expect(desktop.browser.tabs.tab(home.id)?.url).toBe('zen://newtab')
  })

  it('opens chrome://history, chrome://downloads and chrome://bookmarks as the phone’s panels, the tab left alone', () => {
    const f = phone()
    const site = openSite(f, 'https://a.test/')
    const before = spaceUrls(f)
    for (const id of ['history', 'downloads', 'bookmarks'] as const) {
      type(f, `chrome://${id}`, site.id)
      expect(overlays(f).pop()).toEqual({ kind: id, section: undefined, folderId: undefined })
    }
    expect(spaceUrls(f)).toEqual(before)
    expect(f.browser.tabs.tab(site.id)?.url).toBe('https://a.test/')
  })

  it('opens chrome://settings and a section of it as the Settings tab, one per window', () => {
    const f = phone()
    const site = openSite(f, 'https://a.test/')
    type(f, 'chrome://settings/privacy', site.id)
    const tab = activeTab(f)
    expect(tab?.url).toBe('zen://settings/privacy')
    expect(tab?.openerTabId).toBe(site.id)
    expect(f.browser.pages.isChromePage(tab!)).toBe(true)
    f.browser.tabs.activateTab(site.id, f.win)
    type(f, 'chrome://settings', site.id)
    expect(activeTab(f)?.id).toBe(tab?.id)
    expect(spaceUrls(f).filter((u) => u.startsWith('zen://settings'))).toHaveLength(1)
  })

  it('lets chrome://flags and chrome://policy stand as typed – no Zenium page stands in for them, and no tab moves', () => {
    // Zenium has no flags page and no policy engine: the address resolves to nothing of its
    // own (`inputToUrl` leaves it as typed) and a `chrome://` address is not one a tab may load
    // (`isNavigableUrl`), so the tab stays on its page and nothing opens in its place.
    const f = phone()
    const site = openSite(f, 'https://a.test/')
    const before = [...f.loaded]
    for (const url of ['chrome://flags', 'chrome://policy']) {
      type(f, url, site.id)
      expect(f.browser.tabs.tab(site.id)?.url).toBe('https://a.test/')
      expect(activeTab(f)?.id).toBe(site.id)
    }
    expect(f.loaded).toEqual(before)
    expect(overlays(f)).toEqual([])
    expect(spaceUrls(f)).toEqual(['https://a.test/'])
  })
})

describe('moving between sections', () => {
  it('keeps a history the toolbar reads like a document history', () => {
    const f = fixture()
    openSite(f, 'https://a.test/')
    const id = openPage(f) ?? ''
    f.browser.handleCommand(f.win, 'page.navigate', { tabId: id, section: 'look' })
    f.browser.handleCommand(f.win, 'page.navigate', { tabId: id, section: 'privacy' })
    const tab = (): Tab | undefined => f.browser.tabs.tab(id)
    expect(tab()?.url).toBe('zen://settings/privacy')
    expect(tab()?.canGoBack).toBe(true)
    expect(tab()?.canGoForward).toBe(false)
    f.browser.tabs.goBack(id)
    expect(tab()?.url).toBe('zen://settings/look')
    expect(tab()?.canGoForward).toBe(true)
    f.browser.tabs.goBack(id)
    expect(tab()?.url).toBe('zen://settings')
    expect(tab()?.title).toBe('Settings')
    expect(tab()?.canGoBack).toBe(false)
    f.browser.tabs.goForward(id)
    expect(tab()?.url).toBe('zen://settings/look')
    // A new section from the middle drops the forward entries.
    f.browser.handleCommand(f.win, 'page.navigate', { tabId: id, section: 'about' })
    expect(tab()?.canGoForward).toBe(false)
    f.browser.tabs.goBack(id)
    expect(tab()?.url).toBe('zen://settings/look')
  })

  it('opens a section’s drill-in page as one more history entry, back landing on the section (v2 §10.2)', () => {
    const f = fixture()
    openSite(f, 'https://a.test/')
    const id = openPage(f, 'privacy') ?? ''
    const tab = (): Tab | undefined => f.browser.tabs.tab(id)
    f.browser.handleCommand(f.win, 'page.navigate', {
      tabId: id,
      section: 'privacy',
      subpage: 'site-data'
    })
    expect(tab()?.url).toBe('zen://settings/privacy/site-data')
    expect(tab()?.title).toBe('Settings')
    expect(tab()?.canGoBack).toBe(true)
    back(f, id)
    expect(tab()?.url).toBe('zen://settings/privacy')
    expect(tab()?.canGoForward).toBe(true)
    f.browser.tabs.goForward(id)
    expect(tab()?.url).toBe('zen://settings/privacy/site-data')
    // A move to a section drops the page: the address is the section's.
    f.browser.handleCommand(f.win, 'page.navigate', { tabId: id, section: 'privacy' })
    expect(tab()?.url).toBe('zen://settings/privacy')
    // The landing has no drill-in pages of its own.
    f.browser.handleCommand(f.win, 'page.navigate', {
      tabId: id,
      section: null,
      subpage: 'site-data'
    })
    expect(tab()?.url).toBe('zen://settings')
  })

  it('restores a drill-in page with its section and the landing beneath it', () => {
    const space = createSpace('Work', '')
    const settings = createTabRecord({
      spaceId: space.id,
      containerId: 'default',
      url: 'zen://settings/privacy/site-data'
    })
    space.tabIds = [settings.id]
    space.activeTabId = settings.id
    const f = fixture({
      profile: {
        version: 2,
        spaces: [space],
        tabs: [settings],
        essentialTabIds: [],
        activeSpaceId: space.id,
        settings: { onboardingDone: true }
      }
    })
    const tab = (): Tab | undefined => f.browser.tabs.tab(settings.id)
    expect(tab()?.url).toBe('zen://settings/privacy/site-data')
    expect(tab()?.title).toBe('Settings')
    expect(tab()?.canGoBack).toBe(true)
    back(f, settings.id)
    expect(tab()?.url).toBe('zen://settings/privacy')
    back(f, settings.id)
    expect(tab()?.url).toBe('zen://settings')
    expect(tab()?.canGoBack).toBe(false)
  })

  it('does not record a move to the section already shown', () => {
    const f = fixture()
    openSite(f, 'https://a.test/')
    const id = openPage(f) ?? ''
    f.browser.handleCommand(f.win, 'page.navigate', { tabId: id, section: 'look' })
    f.browser.handleCommand(f.win, 'page.navigate', { tabId: id, section: 'look' })
    f.browser.tabs.goBack(id)
    expect(f.browser.tabs.tab(id)?.url).toBe('zen://settings')
    expect(f.browser.tabs.tab(id)?.canGoBack).toBe(false)
  })

  it('replaces the entry shown instead of pushing one when asked (the two-pane nav, v2 §10.5)', () => {
    const f = fixture()
    openSite(f, 'https://a.test/')
    const id = openPage(f, 'look') ?? ''
    const tab = (): Tab | undefined => f.browser.tabs.tab(id)
    // A deep link keeps the landing beneath the section; the sidebar's picks swap the section.
    expect(tab()?.canGoBack).toBe(true)
    f.browser.handleCommand(f.win, 'page.navigate', {
      tabId: id,
      section: 'privacy',
      replace: true
    })
    f.browser.handleCommand(f.win, 'page.navigate', { tabId: id, section: 'about', replace: true })
    expect(tab()?.url).toBe('zen://settings/about')
    expect(tab()?.title).toBe('Settings')
    expect(tab()?.canGoForward).toBe(false)
    f.browser.tabs.goBack(id)
    expect(tab()?.url).toBe('zen://settings')
    expect(tab()?.canGoBack).toBe(false)
    // Replacing from the middle of a history keeps the entries after it.
    f.browser.handleCommand(f.win, 'page.navigate', { tabId: id, section: 'tabs', replace: true })
    expect(tab()?.url).toBe('zen://settings/tabs')
    expect(tab()?.canGoForward).toBe(true)
    f.browser.tabs.goForward(id)
    expect(tab()?.url).toBe('zen://settings/about')
  })
})

describe('back inside Settings (the tab’s history)', () => {
  it('steps back through the sections; at the landing the tab stays for the chrome’s root rule', () => {
    const f = fixture()
    const site = openSite(f, 'https://a.test/')
    const id = openPage(f) ?? ''
    f.browser.handleCommand(f.win, 'page.navigate', { tabId: id, section: 'privacy' })
    expect(f.browser.tabs.tab(id)?.canGoBack).toBe(true)
    back(f, id)
    expect(f.browser.tabs.tab(id)?.url).toBe('zen://settings')
    expect(f.browser.tabs.tab(id)?.canGoBack).toBe(false)
    // Nothing beneath the landing: the tab is left as it is, and the chrome's one root-back rule
    // (`rootBackAction`, renderer back.ts) decides from what the tab remembers – here the
    // opener it closes back to.
    back(f, id)
    expect(f.browser.tabs.tab(id)?.url).toBe('zen://settings')
    expect(activeTab(f)?.id).toBe(id)
    expect(f.browser.tabs.tab(id)?.openerTabId).toBe(site.id)
    expect(f.browser.tabs.tab(id)?.fromIntent).toBe(false)
  })

  it('re-focusing the singleton page from another site makes that site its opener (#260 seed)', () => {
    const f = fixture()
    const a = openSite(f, 'https://a.test/')
    const id = openPage(f) ?? ''
    expect(f.browser.tabs.tab(id)?.openerTabId).toBe(a.id)
    // From a second site the page is re-focused, not opened again: one tab, the new opener.
    const b = openSite(f, 'https://b.test/')
    expect(openPage(f)).toBe(id)
    expect(spaceUrls(f).filter((u) => u === 'zen://settings')).toHaveLength(1)
    expect(activeTab(f)?.id).toBe(id)
    expect(f.browser.tabs.tab(id)?.openerTabId).toBe(b.id)
    // Asked again from the page tab itself, the opener stays.
    expect(openPage(f)).toBe(id)
    expect(f.browser.tabs.tab(id)?.openerTabId).toBe(b.id)
    // An explicit "no opener" (a deep link, a rerouted request) clears it rather than leaving b.
    expect(openPage(f, undefined, null)).toBe(id)
    expect(f.browser.tabs.tab(id)?.openerTabId).toBeNull()
  })

  it('remembers the opener as an id the chrome checks is still open', () => {
    const f = fixture()
    openSite(f, 'https://a.test/')
    const b = openSite(f, 'https://b.test/')
    const id = openPage(f) ?? ''
    expect(f.browser.tabs.tab(id)?.openerTabId).toBe(b.id)
    f.browser.tabs.closeTab(b.id, false, f.win)
    // A dangling opener is no opener: the root rule falls through to the previous tab.
    expect(f.browser.tabs.tab(id)?.openerTabId).toBe(b.id)
    expect(f.browser.tabs.tab(b.id)).toBeUndefined()
  })

  it('forgets a closed page tab’s history and starts a reopened one afresh', () => {
    const f = fixture()
    openSite(f, 'https://a.test/')
    const id = openPage(f) ?? ''
    f.browser.handleCommand(f.win, 'page.navigate', { tabId: id, section: 'privacy' })
    f.browser.tabs.closeTab(id, false, f.win)
    const again = openPage(f) ?? ''
    expect(again).not.toBe(id)
    expect(f.browser.tabs.tab(again)?.url).toBe('zen://settings')
    expect(f.browser.tabs.tab(again)?.canGoBack).toBe(false)
  })
})

describe('registry attributes the core reads', () => {
  it('keeps a page out of splits while its entry says splittable: false (Settings)', () => {
    const f = fixture()
    const a = openSite(f, 'https://a.test/')
    const b = openSite(f, 'https://b.test/')
    const id = openPage(f) ?? ''
    f.browser.tabs.createSplit([a.id, id], 'vertical', f.win)
    // Settings was filtered out; one tab left is no split.
    expect(f.browser.tabs.tab(id)?.splitGroupId).toBeNull()
    expect(f.browser.tabs.tab(a.id)?.splitGroupId).toBeNull()
    f.browser.tabs.createSplit([a.id, b.id], 'vertical', f.win)
    const group = f.browser.tabs.tab(a.id)?.splitGroupId ?? ''
    expect(group).not.toBe('')
    f.browser.tabs.addToSplit(group, id)
    expect(f.browser.tabs.tab(id)?.splitGroupId).toBeNull()
    expect(f.browser.state.model.splitGroups[group]?.tabIds).toEqual([a.id, b.id])
  })

  it('lets a page whose entry allows it share a split (a document page)', () => {
    const f = fixture({ pages: TRIAL })
    const a = openSite(f, 'https://a.test/')
    const id = f.browser.handleCommand(f.win, 'page.open', { id: 'library' }) as string
    f.browser.tabs.createSplit([a.id, id], 'vertical', f.win)
    const group = f.browser.tabs.tab(a.id)?.splitGroupId
    expect(group).toBeTruthy()
    expect(f.browser.tabs.tab(id)?.splitGroupId).toBe(group)
  })

  it('keeps the star on a page whose entry shows it, and off every other zen:// document', () => {
    const f = fixture()
    openSite(f, 'https://a.test/')
    const id = openPage(f, 'privacy') ?? ''
    expect(f.browser.bookmarkable('zen://settings/privacy')).toBe(true)
    expect(f.browser.bookmarkable('https://a.test/')).toBe(true)
    expect(f.browser.bookmarkable('zen://history')).toBe(false)
    expect(f.browser.bookmarkable('zen://blank')).toBe(false)
    f.browser.toggleBookmark(id, f.win)
    expect(f.browser.bookmarks.has('zen://settings/privacy')).toBe(true)
    expect(f.browser.tabs.tab(id)?.bookmarked).toBe(true)
    // A section is its own address: the star follows the tab's history like a site's.
    back(f, id)
    expect(f.browser.tabs.tab(id)?.url).toBe('zen://settings')
    expect(f.browser.tabs.tab(id)?.bookmarked).toBe(false)
    f.browser.tabs.goForward(id)
    expect(f.browser.tabs.tab(id)?.bookmarked).toBe(true)
  })

  it('does not star a page whose entry hides it', () => {
    const f = fixture({ pages: TRIAL })
    openSite(f, 'https://a.test/')
    const id = f.browser.handleCommand(f.win, 'page.open', { id: 'welcome' }) as string
    expect(f.browser.bookmarkable('zen://welcome')).toBe(false)
    f.browser.toggleBookmark(id, f.win)
    expect(f.browser.bookmarks.has('zen://welcome')).toBe(false)
  })

  it('leaves zoom alone on a chrome page: no view to zoom, so the factor stays 1 and no chip shows', () => {
    const f = fixture()
    const id = openPage(f) ?? ''
    f.sent.length = 0
    f.browser.handleCommand(f.win, 'tab.setZoom', { tabId: id, delta: 1 })
    f.browser.handleCommand(f.win, 'tab.setZoomFactor', { tabId: id, factor: 1.5 })
    f.browser.handleCommand(f.win, 'tab.setZoom', { tabId: id, delta: null })
    expect(f.browser.tabs.tab(id)?.zoom).toBe(1)
    expect(f.sent.some((s) => s.name === 'zoom.changed')).toBe(false)
    expect(f.browser.state.settings.pageControls.siteZooms).toEqual({})
  })
})

describe('the address the user gets (zen:// never leaves tab.url)', () => {
  it('copies the zenium:// alias, plain and as Markdown', () => {
    const f = fixture()
    openSite(f, 'https://a.test/')
    const id = openPage(f, 'privacy') ?? ''
    f.browser.handleCommand(f.win, 'tab.copyUrl', { tabId: id, markdown: false })
    f.browser.handleCommand(f.win, 'tab.copyUrl', { tabId: id, markdown: true })
    expect(f.copied).toEqual(['zenium://settings/privacy', '[Settings](zenium://settings/privacy)'])
    expect(f.browser.tabs.tab(id)?.url).toBe('zen://settings/privacy')
  })

  it('on desktop, toasts Link copied and Link copied as Markdown', () => {
    for (const os of ['linux', 'darwin', 'win32'] as const) {
      const f = fixture({ os, windows: true })
      const tab = openSite(f, 'https://a.test/')
      const title = f.browser.tabs.tab(tab.id)?.title ?? ''
      f.sent.length = 0
      f.browser.tabs.copyUrl(tab.id)
      f.browser.tabs.copyUrl(tab.id, true)
      expect(f.copied).toEqual(['https://a.test/', `[${title}](https://a.test/)`])
      expect(
        f.sent
          .filter((e) => e.name === 'toast')
          .map((e) => (e.payload as { message: string }).message)
      ).toEqual(['Link copied', 'Link copied as Markdown'])
    }
  })

  it('shares the alias – the deep link another app opens the page by', () => {
    const f = fixture()
    openSite(f, 'https://a.test/')
    const id = openPage(f, 'look') ?? ''
    f.browser.shareTab(id, f.win)
    expect(f.shared).toEqual(['zenium://settings/look'])
    // Other zen:// documents still have nothing to share.
    const blank = f.browser.tabs.createTab({ url: 'zen://blank', active: true }, f.win)
    f.browser.shareTab(blank.id, f.win)
    expect(f.shared).toEqual(['zenium://settings/look'])
  })
})

describe('a page asked for from a popup window (core rule)', () => {
  /** A page's sized `window.open` on a desktop-shaped host: a toolbar-only window off `f.win`. */
  function popupOff(f: Fixture, from: ZenWindow = f.win): ZenWindow {
    return f.browser.createWindow({
      kind: 'unsynced',
      from,
      chrome: 'popup',
      bounds: { x: 80, y: 80, width: 500, height: 400 },
      empty: true
    })
  }

  it('opens the page in the popup’s opener, brought to the front, and never in the popup', () => {
    const f = fixture({ windows: true })
    openSite(f, 'https://a.test/')
    const popup = popupOff(f)
    const inPopup = f.browser.tabs.createTab({ url: 'https://popup.test/', active: true }, popup)
    const id = f.browser.handleCommand(popup, 'page.open', { id: 'settings', section: 'privacy' })
    const tab = f.browser.tabs.tab(typeof id === 'string' ? id : undefined)
    expect(tab?.url).toBe('zen://settings/privacy')
    // In the opener's space, active there; the popup's own tab is not in that window.
    expect(spaceUrls(f)).toContain('zen://settings/privacy')
    expect(activeTab(f)?.id).toBe(id)
    expect(tab?.openerTabId).toBeNull()
    expect(popup.localSpace?.tabIds).toEqual([inPopup.id])
    expect(f.raised.get(f.win.id)).toBe(1)
    // The window that asked is the one a chrome page's overlay fallback would go to as well.
    expect(f.browser.pages.hostWindowFor(popup)).toBe(f.win)
    expect(f.browser.pages.hostWindowFor(f.win)).toBe(f.win)
  })

  it('reuses the opener’s Settings tab from the popup as it would from the opener', () => {
    const f = fixture({ windows: true })
    openSite(f, 'https://a.test/')
    const first = openPage(f, 'look')
    const popup = popupOff(f)
    f.browser.tabs.createTab({ url: 'https://popup.test/', active: true }, popup)
    const again = f.browser.handleCommand(popup, 'page.open', { id: 'settings', section: 'about' })
    expect(again).toBe(first)
    expect(f.browser.tabs.tab(first ?? undefined)?.url).toBe('zen://settings/about')
    expect(spaceUrls(f).filter((u) => u.startsWith('zen://settings'))).toHaveLength(1)
  })

  it('walks a popup’s popup up to the full window, else takes the full window used last', () => {
    const f = fixture({ windows: true })
    openSite(f, 'https://a.test/')
    const popup = popupOff(f)
    const nested = popupOff(f, popup)
    expect(f.browser.pages.hostWindowFor(nested)).toBe(f.win)
    // The opener closed: the last full window used stands in.
    const other = f.browser.createWindow({ kind: 'synced', from: f.win })
    other.onFocused()
    f.win.host.close()
    f.browser.onWindowClosed(f.win)
    expect(f.browser.pages.hostWindowFor(popup)).toBe(other)
  })

  it('sends a chrome page’s overlay to the opener on a host without page tabs', () => {
    const f = fixture({ windows: true, pageTabs: false })
    openSite(f, 'https://a.test/')
    const popup = popupOff(f)
    f.browser.tabs.createTab({ url: 'https://popup.test/', active: true }, popup)
    f.sent.length = 0
    const result = f.browser.handleCommand(popup, 'page.open', { id: 'settings' })
    expect(result).toBeNull()
    const overlays = f.sent.filter((s) => s.name === 'overlay.open')
    expect(overlays).toHaveLength(1)
    expect(overlays[0].winId).toBe(f.win.id)
    expect(f.raised.get(f.win.id)).toBe(1)
  })
})

describe('a page asked for from a private window (Chrome opens Settings from Incognito in a regular window)', () => {
  /** Ctrl+Shift+N off `from` on a desktop-shaped host: a private window with its starter tab. */
  function privateOff(f: Fixture, from: ZenWindow = f.win): ZenWindow {
    const win = f.browser.createWindow({ kind: 'private', from })
    if (!win.isPrivate || !win.localSpace) throw new Error('a private window has a local space')
    return win
  }

  /** The tabs a window with a space of its own holds, by URL. */
  function localUrls(f: Fixture, win: ZenWindow): string[] {
    return (win.localSpace?.tabIds ?? []).map((id) => f.browser.tabs.tab(id)?.url ?? '?')
  }

  function settingsTabs(f: Fixture): Tab[] {
    return Object.values(f.browser.state.model.tabs).filter((t) =>
      t.url.startsWith('zen://settings')
    )
  }

  it('opens the page in the regular window used last, active and in front, without an opener; the private window is left as it was', () => {
    const f = fixture({ windows: true })
    openSite(f, 'https://a.test/')
    // Two regular windows: the synced one the session started with and a blank one used later.
    const blank = f.browser.createWindow({ kind: 'unsynced', from: f.win })
    f.win.lastFocusedAt = 1000
    blank.lastFocusedAt = 2000
    const priv = privateOff(f)
    const privBefore = localUrls(f, priv)
    const privateBefore = f.browser.tabs.privateTabs().map((t) => t.id)
    expect(privateBefore).toHaveLength(1)
    const id = f.browser.handleCommand(priv, 'page.open', { id: 'settings', section: 'privacy' })
    const tab = f.browser.tabs.tab(typeof id === 'string' ? id : undefined)
    expect(tab?.url).toBe('zen://settings/privacy')
    // In the blank window – the regular window used last – active there and in front.
    expect(localUrls(f, blank)).toContain('zen://settings/privacy')
    expect(f.browser.tabs.activeTabFor(blank)?.id).toBe(id)
    expect(f.browser.tabs.windowFor(tab?.id ?? '')).toBe(blank)
    expect(f.raised.get(blank.id)).toBe(1)
    expect(f.raised.get(f.win.id)).toBeUndefined()
    expect(f.raised.get(priv.id)).toBeUndefined()
    // The asking window's tab is not in that window: no opener, and a regular container.
    expect(tab?.openerTabId).toBeNull()
    expect(tab?.containerId).toBe(DEFAULT_CONTAINER_ID)
    expect(f.browser.tabs.isPrivate(tab!)).toBe(false)
    // The private window kept its one starter tab and nothing else; the other regular window
    // was not touched either.
    expect(localUrls(f, priv)).toEqual(privBefore)
    expect(f.browser.tabs.privateTabs().map((t) => t.id)).toEqual(privateBefore)
    expect(f.browser.tabs.activeTabFor(priv)?.id).toBe(priv.localSpace?.tabIds[0])
    expect(spaceUrls(f)).not.toContain('zen://settings/privacy')
    // Recency decides: with the synced window used last, the page goes there (one per window).
    f.win.lastFocusedAt = 3000
    const again = f.browser.handleCommand(priv, 'page.open', { id: 'settings' })
    expect(again).not.toBe(id)
    expect(spaceUrls(f)).toContain('zen://settings')
    expect(f.raised.get(f.win.id)).toBe(1)
    expect(localUrls(f, priv)).toEqual(privBefore)
  })

  it('makes a new regular window for the page when no regular window is alive', () => {
    const f = fixture({ windows: true })
    openSite(f, 'https://a.test/')
    const priv = privateOff(f)
    const privBefore = localUrls(f, priv)
    f.win.onClosing()
    f.win.host.close()
    f.win.onClosed()
    expect(f.browser.allWindows()).toEqual([priv])
    const id = f.browser.handleCommand(priv, 'page.open', { id: 'settings', section: 'look' })
    const windows = f.browser.allWindows()
    expect(windows).toHaveLength(2)
    const fresh = windows.find((w) => w !== priv)
    if (!fresh) throw new Error('a regular window was opened for the page')
    // What Ctrl+N makes: a synced window with the full chrome, not private, brought to the front.
    expect(fresh.kind).toBe('synced')
    expect(fresh.isPrivate).toBe(false)
    expect(fresh.chrome).toBe('full')
    expect(f.browser.tabs.activeTabFor(fresh)?.id).toBe(id)
    expect(f.browser.tabs.tab(typeof id === 'string' ? id : undefined)?.url).toBe(
      'zen://settings/look'
    )
    expect(f.browser.tabs.tab(typeof id === 'string' ? id : undefined)?.openerTabId).toBeNull()
    expect(f.raised.get(fresh.id)).toBe(1)
    expect(localUrls(f, priv)).toEqual(privBefore)
    expect(f.browser.tabs.privateTabs()).toHaveLength(1)
  })

  it('keeps one Settings tab: asked twice from the private window, the regular window’s is focused and moved to the section', () => {
    const f = fixture({ windows: true })
    openSite(f, 'https://a.test/')
    const priv = privateOff(f)
    const first = f.browser.handleCommand(priv, 'page.open', { id: 'settings', section: 'look' })
    // Something else in front in the regular window meanwhile.
    openSite(f, 'https://b.test/')
    expect(activeTab(f)?.url).toBe('https://b.test/')
    const again = f.browser.handleCommand(priv, 'page.open', { id: 'settings', section: 'about' })
    expect(again).toBe(first)
    expect(settingsTabs(f)).toHaveLength(1)
    expect(activeTab(f)?.id).toBe(first)
    expect(activeTab(f)?.url).toBe('zen://settings/about')
    expect(activeTab(f)?.canGoBack).toBe(true)
    expect(f.raised.get(f.win.id)).toBe(2)
    expect(localUrls(f, priv)).toHaveLength(1)
    expect(localUrls(f, priv)[0]).not.toContain('zen://settings')
  })

  it('leaves a private tab on its page when the address is typed into it: the page opens in the regular window', () => {
    const f = fixture({ windows: true })
    openSite(f, 'https://a.test/')
    const priv = privateOff(f)
    const privTab = f.browser.tabs.createTab({ url: 'https://p.test/', active: true }, priv)
    expect(f.browser.tabs.isPrivate(privTab)).toBe(true)
    // The TabManager's navigation of the private tab (`routeNavigation`).
    f.browser.tabs.navigate(privTab.id, 'zen://settings/look')
    expect(f.browser.tabs.tab(privTab.id)?.url).toBe('https://p.test/')
    expect(f.browser.tabs.activeTabFor(priv)?.id).toBe(privTab.id)
    expect(spaceUrls(f)).toContain('zen://settings/look')
    const settings = activeTab(f)
    expect(settings?.url).toBe('zen://settings/look')
    expect(settings?.openerTabId).toBeNull()
    expect(settings?.containerId).toBe(DEFAULT_CONTAINER_ID)
    expect(f.raised.get(f.win.id)).toBe(1)
    // The URL bar of the private window says the same.
    f.browser.handleCommand(priv, 'urlbar.submit', {
      input: 'zenium://settings/about',
      newTab: false,
      tabId: privTab.id,
      background: false
    })
    expect(f.browser.tabs.tab(privTab.id)?.url).toBe('https://p.test/')
    expect(settingsTabs(f)).toHaveLength(1)
    expect(activeTab(f)?.url).toBe('zen://settings/about')
    expect(localUrls(f, priv).filter((u) => u.startsWith('zen://settings'))).toHaveLength(0)
  })

  it('lets the private session end when the private window closes: no private tab is left behind', () => {
    const f = fixture({ windows: true })
    openSite(f, 'https://a.test/')
    const priv = privateOff(f)
    f.browser.tabs.createTab({ url: 'https://p.test/', active: true }, priv)
    const id = f.browser.handleCommand(priv, 'page.open', { id: 'settings', section: 'privacy' })
    expect(f.browser.tabs.privateTabs()).toHaveLength(2)
    expect(f.privateCleared.count).toBe(0)
    priv.onClosing()
    priv.host.close()
    priv.onClosed()
    expect(f.browser.allWindows()).toEqual([f.win])
    expect(f.browser.tabs.privateTabs()).toEqual([])
    expect(f.privateCleared.count).toBe(1)
    // Settings stays where it went, in the regular window.
    expect(f.browser.tabs.tab(typeof id === 'string' ? id : undefined)?.url).toBe(
      'zen://settings/privacy'
    )
    expect(activeTab(f)?.id).toBe(id)
  })

  it('resolves a popup whose opener is a private window to a regular window', () => {
    const f = fixture({ windows: true })
    openSite(f, 'https://a.test/')
    const priv = privateOff(f)
    // A private page's sized `window.open`: a toolbar-only window that is private itself.
    const popup = f.browser.createWindow({
      kind: 'private',
      from: priv,
      chrome: 'popup',
      bounds: { x: 80, y: 80, width: 500, height: 400 },
      empty: true
    })
    const inPopup = f.browser.tabs.createTab({ url: 'https://popup.test/', active: true }, popup)
    expect(f.browser.tabs.isPrivate(inPopup)).toBe(true)
    // The overlay's host is the private opener; a tab's host is the regular window.
    expect(f.browser.pages.hostWindowFor(popup)).toBe(priv)
    expect(f.browser.pages.tabWindowFor(popup)).toBe(f.win)
    expect(f.browser.pages.tabWindowFor(priv)).toBe(f.win)
    expect(f.browser.pages.tabWindowFor(f.win)).toBe(f.win)
    const id = f.browser.handleCommand(popup, 'page.open', { id: 'settings' })
    const tab = f.browser.tabs.tab(typeof id === 'string' ? id : undefined)
    expect(tab?.url).toBe('zen://settings')
    expect(tab?.openerTabId).toBeNull()
    expect(activeTab(f)?.id).toBe(id)
    expect(f.raised.get(f.win.id)).toBe(1)
    expect(popup.localSpace?.tabIds).toEqual([inPopup.id])
    expect(localUrls(f, priv)).toHaveLength(1)
    // No regular window left: the resolver says so and `open` makes one.
    f.win.onClosing()
    f.win.host.close()
    f.win.onClosed()
    expect(f.browser.pages.tabWindowFor(popup)).toBeNull()
    expect(f.browser.pages.tabWindowFor(priv)).toBeNull()
  })

  it('keeps a chrome page’s overlay over the private window that asked, on a host without page tabs', () => {
    const f = fixture({ windows: true, pageTabs: false })
    openSite(f, 'https://a.test/')
    const priv = privateOff(f)
    f.sent.length = 0
    const result = f.browser.handleCommand(priv, 'page.open', {
      id: 'settings',
      section: 'privacy'
    })
    expect(result).toBeNull()
    const overlays = f.sent.filter((s) => s.name === 'overlay.open')
    expect(overlays).toHaveLength(1)
    expect(overlays[0].winId).toBe(priv.id)
    expect(f.raised.size).toBe(0)
    expect(f.browser.allWindows()).toHaveLength(2)
  })
})

describe('a page asked for from a private tab (one window, private browsing as tabs)', () => {
  it('opens Settings as a regular-container tab that remembers the private tab as its opener', () => {
    const f = fixture({ privateTabs: true })
    openSite(f, 'https://a.test/')
    const privId = f.browser.tabs.newPrivateTab('https://p.test/', f.win)
    const priv = f.browser.tabs.tab(privId ?? undefined)
    if (!priv) throw new Error('a private tab opened')
    expect(priv.containerId).toBe(PRIVATE_CONTAINER_ID)
    expect(activeTab(f)?.id).toBe(priv.id)
    const id = openPage(f, 'privacy')
    const tab = f.browser.tabs.tab(id ?? undefined)
    expect(tab?.url).toBe('zen://settings/privacy')
    expect(tab?.containerId).toBe(DEFAULT_CONTAINER_ID)
    expect(f.browser.tabs.isPrivate(tab!)).toBe(false)
    // Back still works: the opener is the private tab, and it is left as it was.
    expect(tab?.openerTabId).toBe(priv.id)
    expect(activeTab(f)?.id).toBe(id)
    expect(f.browser.tabs.tab(priv.id)?.url).toBe('https://p.test/')
    expect(f.browser.tabs.tab(priv.id)?.containerId).toBe(PRIVATE_CONTAINER_ID)
    expect(f.browser.tabs.privateTabs().map((t) => t.id)).toEqual([priv.id])
    // Asked again from the private tab, the one Settings tab is reused.
    f.browser.tabs.activateTab(priv.id, f.win)
    expect(openPage(f, 'about')).toBe(id)
    expect(spaceUrls(f).filter((u) => u.startsWith('zen://settings'))).toHaveLength(1)
    // Typed into the private tab's bar: the private tab stays, the regular Settings tab moves.
    f.browser.tabs.activateTab(priv.id, f.win)
    f.browser.handleCommand(f.win, 'urlbar.submit', {
      input: 'zenium://settings/look',
      newTab: false,
      tabId: priv.id,
      background: false
    })
    expect(activeTab(f)?.id).toBe(id)
    expect(activeTab(f)?.url).toBe('zen://settings/look')
    expect(f.browser.tabs.tab(priv.id)?.url).toBe('https://p.test/')
    // Closing the private tab ends the private session even while Settings is open.
    f.browser.tabs.closeTab(priv.id, false, f.win)
    expect(f.browser.tabs.privateTabs()).toEqual([])
    expect(f.privateCleared.count).toBe(1)
    expect(f.browser.tabs.tab(id ?? undefined)?.url).toBe('zen://settings/look')
  })

  it('opens a deep link with a private tab in front as a regular-container tab', () => {
    const f = fixture({ privateTabs: true })
    openSite(f, 'https://a.test/')
    f.browser.tabs.newPrivateTab('https://p.test/', f.win)
    f.browser.openExternalUrl('zenium://settings/privacy', f.win, { fromIntent: true })
    const tab = activeTab(f)
    expect(tab?.url).toBe('zen://settings/privacy')
    expect(tab?.containerId).toBe(DEFAULT_CONTAINER_ID)
    expect(tab?.openerTabId).toBeNull()
    expect(tab?.fromIntent).toBe(true)
    expect(f.browser.tabs.privateTabs()).toHaveLength(1)
  })

  it('keeps a regular opener’s own container, default or not', () => {
    const f = fixture({ privateTabs: true })
    const work = f.browser.tabs.createTab(
      { url: 'https://work.test/', active: true, containerId: 'work' },
      f.win
    )
    expect(work.containerId).toBe('work')
    const id = openPage(f, 'privacy')
    const tab = f.browser.tabs.tab(id ?? undefined)
    expect(tab?.containerId).toBe('work')
    expect(tab?.openerTabId).toBe(work.id)
    f.browser.tabs.closeTab(id ?? '', false, f.win)
    const plain = openSite(f, 'https://a.test/')
    expect(plain.containerId).toBe(DEFAULT_CONTAINER_ID)
    const again = f.browser.tabs.tab(openPage(f) ?? undefined)
    expect(again?.containerId).toBe(DEFAULT_CONTAINER_ID)
    expect(again?.openerTabId).toBe(plain.id)
  })
})

describe('a chrome page tab has no view to attach (the guarantee for moves and tear-off)', () => {
  it('is whole without one: load, claim and claimVisible leave it as it is', () => {
    const f = fixture()
    openSite(f, 'https://a.test/')
    const id = openPage(f, 'look') ?? ''
    const tabs = f.browser.tabs
    expect(tabs.view(id)).toBeUndefined()
    expect(tabs.ensureLoaded(id, f.win)).toBeUndefined()
    expect(tabs.load(id, f.win)).toBeUndefined()
    expect(tabs.claim(id, f.win)).toBe(false)
    tabs.claimVisible(f.win)
    expect(tabs.ownerOf(id)).toBeUndefined()
    expect(f.viewsFor).not.toContain(id)
    // Shown all the same: the window resolves through what it shows, not through a view owner.
    expect(tabs.visibleTabIds(f.win)).toEqual([id])
    expect(tabs.windowFor(id)).toBe(f.win)
    expect(tabs.tab(id)?.discarded).toBe(false)
    expect(tabs.tab(id)?.loading).toBe(false)
    expect(tabs.tab(id)?.canGoBack).toBe(true)
  })

  it('moves into another window and shows there view-less, its section history intact', () => {
    const f = fixture({ windows: true })
    openSite(f, 'https://a.test/')
    const id = openPage(f, 'look') ?? ''
    const blank = f.browser.createWindow({ kind: 'unsynced', from: f.win })
    const local = blank.localSpace
    if (!local) throw new Error('a blank window has a local space')
    f.browser.handleCommand(blank, 'tab.moveToSpace', { tabId: id, spaceId: local.id })
    f.browser.tabs.activateTab(id, blank)
    f.browser.tabs.claimVisible(blank)
    expect(f.browser.tabs.tab(id)?.spaceId).toBe(local.id)
    expect(f.browser.tabs.visibleTabIds(blank)).toEqual([id])
    expect(f.browser.tabs.windowFor(id)).toBe(blank)
    expect(f.viewsFor).not.toContain(id)
    expect(f.browser.tabs.tab(id)?.url).toBe('zen://settings/look')
    expect(f.browser.tabs.tab(id)?.canGoBack).toBe(true)
    back(f, id)
    expect(f.browser.tabs.tab(id)?.url).toBe('zen://settings')
    // One per window: the window it left has none now, so opening there makes a new tab.
    const again = openPage(f)
    expect(again).not.toBe(id)
    expect(spaceUrls(f).filter((u) => u.startsWith('zen://settings'))).toHaveLength(1)
  })

  it('outlives the window that showed it when another window remains, and shows there', () => {
    const f = fixture({ windows: true })
    openSite(f, 'https://a.test/')
    const id = openPage(f, 'privacy') ?? ''
    const other = f.browser.createWindow({ kind: 'synced', from: f.win })
    f.win.onClosing()
    f.win.host.close()
    f.win.onClosed()
    expect(f.browser.allWindows()).toEqual([other])
    expect(f.browser.tabs.tab(id)).toBeDefined()
    expect(f.browser.tabs.tab(id)?.discarded).toBe(false)
    f.browser.tabs.activateTab(id, other)
    f.browser.tabs.claimVisible(other)
    expect(f.browser.tabs.visibleTabIds(other)).toEqual([id])
    expect(f.viewsFor).not.toContain(id)
    expect(f.browser.tabs.tab(id)?.url).toBe('zen://settings/privacy')
  })
})

describe('a restored session', () => {
  it('brings the Settings tab back on its section, loaded and without an opener', () => {
    const space = createSpace('Work', '')
    const site = createTabRecord({
      spaceId: space.id,
      containerId: 'default',
      url: 'https://a.test/'
    })
    const settings = createTabRecord({
      spaceId: space.id,
      containerId: 'default',
      url: 'zen://settings/privacy',
      openerTabId: site.id
    })
    space.tabIds = [site.id, settings.id]
    space.activeTabId = settings.id
    const f = fixture({
      profile: {
        version: 2,
        spaces: [space],
        tabs: [site, settings],
        essentialTabIds: [],
        activeSpaceId: space.id,
        settings: { onboardingDone: true }
      }
    })
    const restored = f.browser.tabs.tab(settings.id)
    expect(restored?.url).toBe('zen://settings/privacy')
    expect(restored?.title).toBe('Settings')
    expect(restored?.discarded).toBe(false)
    // Opener relationships are a session's own (Chrome forgets them too), and a restored tab
    // was restored by us, not sent by an app.
    expect(restored?.openerTabId).toBeNull()
    expect(restored?.fromIntent).toBe(false)
    expect(f.viewsFor).not.toContain(settings.id)
    // Its history starts afresh from the URL: the landing beneath the section.
    expect(restored?.canGoBack).toBe(true)
    back(f, settings.id)
    expect(f.browser.tabs.tab(settings.id)?.url).toBe('zen://settings')
    expect(f.browser.tabs.tab(settings.id)?.canGoBack).toBe(false)
    expect(f.browser.tabs.tab(site.id)).toBeDefined()
  })

  it('brings History, Bookmarks and Downloads back as page tabs, the query they were left on kept', () => {
    const space = createSpace('Work', '')
    const records = [
      ['zen://history?q=zen', 'History'],
      ['zen://bookmarks?folder=f1', 'Bookmarks'],
      ['zen://downloads', 'Downloads']
    ].map(([url]) => createTabRecord({ spaceId: space.id, containerId: 'default', url }))
    space.tabIds = records.map((t) => t.id)
    space.activeTabId = records[0].id
    const f = fixture({
      profile: {
        version: 2,
        spaces: [space],
        tabs: records,
        essentialTabIds: [],
        activeSpaceId: space.id,
        settings: { onboardingDone: true }
      }
    })
    for (const [i, [url, title]] of [
      ['zen://history?q=zen', 'History'],
      ['zen://bookmarks?folder=f1', 'Bookmarks'],
      ['zen://downloads', 'Downloads']
    ].entries()) {
      const restored = f.browser.tabs.tab(records[i].id)
      expect(restored?.url).toBe(url)
      expect(restored?.title).toBe(title)
      expect(restored?.discarded).toBe(false)
      expect(f.viewsFor).not.toContain(records[i].id)
      expect(f.browser.pages.isChromePage(restored!)).toBe(true)
      // No section beneath: the page is the whole history.
      expect(restored?.canGoBack).toBe(false)
    }
    // The restored tab is the window's one: a second open re-focuses it.
    openSite(f, 'https://a.test/')
    expect(f.browser.pages.open('downloads', undefined, f.win)).toBe(records[2].id)
  })
})

describe('a closed page tab (Recently closed, Ctrl+Shift+T)', () => {
  it('lands in Recently closed under its title and address, and comes back as a page on its query', () => {
    const f = fixture()
    openSite(f, 'https://a.test/')
    const id = f.browser.handleCommand(f.win, 'page.open', {
      id: 'history',
      query: { q: 'zen' }
    }) as string
    expect(f.browser.tabs.tab(id)?.url).toBe('zen://history?q=zen')
    f.browser.tabs.closeTab(id, true, f.win)
    expect(f.browser.tabs.tab(id)).toBeUndefined()
    // The entry the chrome lists (the History page's group, the tab search popover), whose
    // favicon slot draws the page's glyph from the address: no icon was ever fetched.
    const [entry] = f.browser.session.summaries()
    expect(entry).toMatchObject({
      kind: 'tab',
      title: 'History',
      url: 'zen://history?q=zen',
      favicon: null
    })
    f.browser.session.reopenClosed(f.win)
    const back = activeTab(f)
    expect(back?.url).toBe('zen://history?q=zen')
    expect(back?.title).toBe('History')
    expect(back && f.browser.pages.isChromePage(back)).toBe(true)
    expect(f.viewsFor).not.toContain(back?.id)
    // It is the window's History tab again: the shortcut re-focuses it rather than opening another.
    expect(f.browser.pages.open('history', undefined, f.win)).toBe(back?.id)
    expect(spaceUrls(f).filter((u) => u.startsWith('zen://history'))).toHaveLength(1)
  })
})

describe('the page tabs follow the window’s class (the class-change seam, W6-S1)', () => {
  function overlays(f: Fixture): unknown[] {
    return f.sent.filter((s) => s.name === 'overlay.open').map((s) => s.payload)
  }

  /** The chrome reports its layout, as `useFormFactorReport` does at mount and on every change. */
  function report(f: Fixture, formFactor: 'phone' | 'tablet' | 'desktop'): void {
    f.browser.handleCommand(f.win, 'window.formFactor', { formFactor })
  }

  /** A tablet-class window holding a site and, over it, the page tab `id` (a `page.open` on the tablet). */
  function tabletWith(
    id: string,
    query?: Record<string, string>
  ): { f: Fixture; site: Tab; tabId: string } {
    const f = fixture()
    report(f, 'tablet')
    const site = openSite(f, 'https://a.test/')
    const tabId = f.browser.handleCommand(f.win, 'page.open', { id, query }) as string
    expect(f.browser.tabs.tab(tabId)?.url).toBe(
      query ? `zen://${id}?${new URLSearchParams(query)}` : `zen://${id}`
    )
    expect(activeTab(f)?.id).toBe(tabId)
    return { f, site, tabId }
  }

  it('hands a tablet’s active zen://history tab to the phone’s History sheet when the window narrows into the phone class', () => {
    const { f, site, tabId } = tabletWith('history')
    const before = overlays(f).length
    report(f, 'phone')
    // The tab is gone – the phone can never open one – and the tab before it stands in front.
    expect(f.browser.tabs.tab(tabId)).toBeUndefined()
    expect(spaceUrls(f).some((u) => u.startsWith('zen://history'))).toBe(false)
    expect(activeTab(f)?.id).toBe(site.id)
    // Its page opens as the phone's sheet over it, as something that happened (reveal), not a toggle.
    expect(overlays(f).slice(before)).toEqual([
      { kind: 'history', folderId: undefined, reveal: true }
    ])
    // Handed over, not closed: nothing in Recently closed would put the tab back on the phone.
    expect(f.browser.session.summaries()).toEqual([])
    // On the phone the same ask stays the sheet; the model holds no page tab.
    expect(f.browser.pages.opensPageAsTab('history', f.win)).toBe(false)
  })

  it('does the same for the bookmarks manager (its folder as the panel’s) and for Downloads', () => {
    const bookmarks = tabletWith('bookmarks', { folder: 'f_work' })
    report(bookmarks.f, 'phone')
    expect(bookmarks.f.browser.tabs.tab(bookmarks.tabId)).toBeUndefined()
    expect(overlays(bookmarks.f).pop()).toEqual({
      kind: 'bookmarks',
      folderId: 'f_work',
      reveal: true
    })
    expect(activeTab(bookmarks.f)?.id).toBe(bookmarks.site.id)

    const downloads = tabletWith('downloads')
    report(downloads.f, 'phone')
    expect(downloads.f.browser.tabs.tab(downloads.tabId)).toBeUndefined()
    expect(overlays(downloads.f).pop()).toEqual({
      kind: 'downloads',
      folderId: undefined,
      reveal: true
    })
    expect(activeTab(downloads.f)?.id).toBe(downloads.site.id)
  })

  it('hands a tablet’s zen://reading-list tab to the phone’s Reading list panel the same way (HB-20)', () => {
    const { f, site, tabId } = tabletWith('reading-list')
    const before = overlays(f).length
    report(f, 'phone')
    expect(f.browser.tabs.tab(tabId)).toBeUndefined()
    expect(spaceUrls(f).some((u) => u.startsWith('zen://reading-list'))).toBe(false)
    expect(activeTab(f)?.id).toBe(site.id)
    expect(overlays(f).slice(before)).toEqual([
      { kind: 'reading-list', folderId: undefined, reveal: true }
    ])
    expect(f.browser.session.summaries()).toEqual([])
    // On the phone the ask is the panel, never a tab: the menu row's action and a typed address alike.
    expect(f.browser.pages.opensPageAsTab('reading-list', f.win)).toBe(false)
    expect(f.browser.pages.open('reading-list', null, f.win)).toBeNull()
    expect(overlays(f).pop()).toEqual({
      kind: 'reading-list',
      section: undefined,
      folderId: undefined
    })
    f.browser.actions.run('readingList.open', { sourceTabId: site.id, win: f.win })
    expect(overlays(f).pop()).toEqual({
      kind: 'reading-list',
      section: undefined,
      folderId: undefined
    })
    expect(spaceUrls(f).some((u) => u.startsWith('zen://reading-list'))).toBe(false)
    // Widened back to the tablet class, the page is a tab again, as the desktop's is.
    report(f, 'tablet')
    expect(f.browser.pages.opensPageAsTab('reading-list', f.win)).toBe(true)
    const again = f.browser.handleCommand(f.win, 'page.open', { id: 'reading-list' }) as string
    expect(f.browser.tabs.tab(again)?.url).toBe('zen://reading-list')
  })

  it('closes a page tab in the background without opening its sheet; the active one alone opens', () => {
    const { f, tabId: downloads } = tabletWith('downloads')
    const history = f.browser.handleCommand(f.win, 'page.open', { id: 'history' }) as string
    const site = openSite(f, 'https://b.test/')
    // History and Downloads stand behind the site the user is on.
    expect(activeTab(f)?.id).toBe(site.id)
    const before = overlays(f).length
    report(f, 'phone')
    expect(f.browser.tabs.tab(downloads)).toBeUndefined()
    expect(f.browser.tabs.tab(history)).toBeUndefined()
    expect(activeTab(f)?.id).toBe(site.id)
    expect(overlays(f).slice(before)).toEqual([])
    expect(f.browser.session.summaries()).toEqual([])

    // Two page tabs, the History one in front: both go, the front one's sheet opens.
    const g = tabletWith('downloads')
    const front = g.f.browser.handleCommand(g.f.win, 'page.open', { id: 'history' }) as string
    expect(activeTab(g.f)?.id).toBe(front)
    report(g.f, 'phone')
    expect(g.f.browser.tabs.tab(g.tabId)).toBeUndefined()
    expect(g.f.browser.tabs.tab(front)).toBeUndefined()
    expect(overlays(g.f).filter((o) => (o as { reveal?: boolean }).reveal)).toEqual([
      { kind: 'history', folderId: undefined, reveal: true }
    ])
  })

  it('leaves a page with a phone layout – Settings, on its section – exactly as it was', () => {
    const f = fixture()
    report(f, 'tablet')
    openSite(f, 'https://a.test/')
    const id = openPage(f, 'privacy') ?? ''
    const tab = f.browser.tabs.tab(id)
    const snapshot = { ...tab }
    const urls = spaceUrls(f)
    const before = overlays(f).length
    report(f, 'phone')
    expect(f.browser.tabs.tab(id)).toEqual(snapshot)
    expect(spaceUrls(f)).toEqual(urls)
    expect(activeTab(f)?.id).toBe(id)
    expect(overlays(f).slice(before)).toEqual([])
    // Its history is intact: back still lands on the landing page.
    back(f, id)
    expect(f.browser.tabs.tab(id)?.url).toBe('zen://settings')
  })

  it('changes nothing between the tablet and the desktop classes, or for a report of the class the window has', () => {
    const f = fixture({ windows: true })
    openSite(f, 'https://a.test/')
    const id = f.browser.handleCommand(f.win, 'page.open', { id: 'history' }) as string
    const urls = spaceUrls(f)
    const before = overlays(f).length
    // The desktop's chrome reports the class the window started in.
    report(f, 'desktop')
    // A touch screen with a keyboard (DeX docking) is the tablet class; the desktop again after.
    report(f, 'tablet')
    report(f, 'desktop')
    expect(f.browser.tabs.tab(id)?.url).toBe('zen://history')
    expect(spaceUrls(f)).toEqual(urls)
    expect(activeTab(f)?.id).toBe(id)
    expect(overlays(f).slice(before)).toEqual([])
    expect(f.browser.session.summaries()).toEqual([])
  })

  it('hands a restored tablet profile’s page tab over at the chrome’s first report on a phone (the restore seam)', () => {
    const space = createSpace('Work', '')
    const site = createTabRecord({
      spaceId: space.id,
      containerId: 'default',
      url: 'https://a.test/'
    })
    const history = createTabRecord({
      spaceId: space.id,
      containerId: 'default',
      url: 'zen://history?q=zen'
    })
    space.tabIds = [site.id, history.id]
    space.activeTabId = history.id
    const f = fixture({
      profile: {
        version: 2,
        spaces: [space],
        tabs: [site, history],
        essentialTabIds: [],
        activeSpaceId: space.id,
        settings: { onboardingDone: true }
      }
    })
    // Restored as the tablet left it: the window's class is the desktop's until the chrome reports.
    expect(f.browser.tabs.tab(history.id)?.url).toBe('zen://history?q=zen')
    expect(activeTab(f)?.id).toBe(history.id)
    report(f, 'phone')
    expect(f.browser.tabs.tab(history.id)).toBeUndefined()
    expect(activeTab(f)?.id).toBe(site.id)
    expect(overlays(f).pop()).toEqual({ kind: 'history', folderId: undefined, reveal: true })
    expect(f.browser.session.summaries()).toEqual([])
    // The same profile on a tablet keeps its tab.
    const g = fixture({
      profile: {
        version: 2,
        spaces: [space],
        tabs: [site, history],
        essentialTabIds: [],
        activeSpaceId: space.id,
        settings: { onboardingDone: true }
      }
    })
    report(g, 'tablet')
    expect(g.browser.tabs.tab(history.id)?.url).toBe('zen://history?q=zen')
    expect(overlays(g)).toEqual([])
  })

  it('leaves a blank tab in place of a page tab that was all its space had, the sheet over it', () => {
    const f = fixture()
    report(f, 'tablet')
    const first = activeTab(f)
    const id = f.browser.handleCommand(f.win, 'page.open', { id: 'history' }) as string
    if (first) f.browser.tabs.closeTab(first.id, true, f.win)
    expect(spaceUrls(f)).toEqual(['zen://history'])
    report(f, 'phone')
    expect(f.browser.tabs.tab(id)).toBeUndefined()
    expect(spaceUrls(f)).toEqual(['zen://blank'])
    expect(activeTab(f)?.url).toBe('zen://blank')
    expect(overlays(f).pop()).toEqual({ kind: 'history', folderId: undefined, reveal: true })
  })

  it('unpins a pinned page tab rather than resetting it to its page', () => {
    const { f, site, tabId } = tabletWith('history')
    f.browser.tabs.togglePin(tabId, f.win)
    expect(f.browser.tabs.tab(tabId)?.pinned).toBe(true)
    report(f, 'phone')
    expect(f.browser.tabs.tab(tabId)).toBeUndefined()
    expect(activeTab(f)?.id).toBe(site.id)
    expect(overlays(f).pop()).toEqual({ kind: 'history', folderId: undefined, reveal: true })
  })

  it('leaves a page with no surface in the new layout – the task manager, the desktop’s alone – as the tab it is', () => {
    // A desktop host whose primary pointer is a finger (a Windows tablet PC): the chrome reports
    // the tablet class, then the phone one as the window narrows under 600 px on its short side.
    // Nothing holds the task manager on either, and nothing is handed anything: the tab stays,
    // and so does everything around it.
    const f = fixture({ windows: true })
    const home = openSite(f, 'https://a.test/')
    const tasks = f.browser.tabs.createTab({ url: 'zen://tasks', active: true }, f.win)
    expect(f.browser.pages.isChromePage(tasks)).toBe(true)
    const urls = spaceUrls(f)
    const before = overlays(f).length
    for (const formFactor of ['desktop', 'tablet', 'phone', 'desktop'] as const) {
      report(f, formFactor)
      expect(f.browser.tabs.tab(tasks.id)?.url).toBe('zen://tasks')
      expect(spaceUrls(f)).toEqual(urls)
      expect(activeTab(f)?.id).toBe(tasks.id)
    }
    expect(f.browser.tabs.tab(home.id)).toBeDefined()
    expect(overlays(f).slice(before)).toEqual([])
    expect(f.browser.session.summaries()).toEqual([])
  })

  it('touches nothing in a page window, whatever class its pointer gives it (the task manager’s window, W5-18)', () => {
    // `formFactorFor`: a popup, app or page window is never a phone, and a tablet under a coarse
    // pointer – the pointer's class, not a layout the window chose. Its one tab is the host's own
    // placement (`openInWindow`), so the first report of a coarse-pointer desktop leaves it be:
    // no close, no blank tab in its place, no overlay asked of a chrome that has none. The
    // pointer is the device's, so the browser window behind it – whose class `opensAsTab` reads
    // for a page window (`hostWindowFor`) – reports the tablet too.
    const f = fixture({ windows: true })
    openSite(f, 'https://a.test/')
    const win = f.browser.openTaskManager(f.win)
    expect(win?.chrome).toBe('page')
    if (!win) return
    const tab = f.browser.tabs.activeTabFor(win)
    expect(tab?.url).toBe('zen://tasks')
    const tabs = Object.keys(f.browser.state.model.tabs).length
    const before = f.sent.filter((s) => s.winId === win.id && s.name === 'overlay.open').length
    for (const formFactor of ['tablet', 'desktop', 'tablet'] as const) {
      report(f, formFactor)
      f.browser.handleCommand(win, 'window.formFactor', { formFactor })
      expect(win.formFactor).toBe(formFactor)
      expect(f.browser.pages.opensAsTab(INTERNAL_PAGES.tasks, win)).toBe(formFactor === 'desktop')
      expect(f.browser.tabs.activeTabFor(win)?.id).toBe(tab?.id)
      expect(f.browser.tabs.visibleTabIds(win)).toEqual([tab?.id])
    }
    expect(Object.keys(f.browser.state.model.tabs)).toHaveLength(tabs)
    expect(
      f.sent.filter((s) => s.winId === win.id && s.name === 'overlay.open').slice(before)
    ).toEqual([])
  })

  /** The chrome's hand-back as `useStageContinuity` runs it: the overlay up as the window widens becomes the tab again. */
  function handBack(f: Fixture, id: string): string {
    report(f, 'tablet')
    return f.browser.handleCommand(f.win, 'page.open', { id, handedBack: true }) as string
  }

  // The fixture's space opens with its new tab page; the rows below read from it.
  const NEWTAB = 'zen://newtab'
  const A = 'https://a.test/'
  const B = 'https://b.test/'
  const C = 'https://c.test/'

  it('brings the handed-over page back at the slot its tab had when the window widens again (the chrome’s hand-back), not beside the active tab', () => {
    const { f, tabId } = tabletWith('history')
    const b = openSite(f, B)
    f.browser.tabs.activateTab(tabId, f.win)
    expect(spaceUrls(f)).toEqual([NEWTAB, A, 'zen://history', B])
    report(f, 'phone')
    expect(spaceUrls(f)).toEqual([NEWTAB, A, B])
    // The slot is kept on the window, with the page and the space it stood in.
    expect(f.win.handedPage).toEqual({
      pageId: 'history',
      spaceId: f.win.activeSpace().id,
      index: 2
    })
    // The user moves on to b on the phone; a page opened by hand would land after it.
    f.browser.tabs.activateTab(b.id, f.win)
    const back = handBack(f, 'history')
    expect(spaceUrls(f)).toEqual([NEWTAB, A, 'zen://history', B])
    expect(activeTab(f)?.id).toBe(back)
    expect(f.browser.tabs.tab(back)?.openerTabId).toBe(b.id)
    // The slot is spent: the next hand-back finds nothing to go back to.
    expect(f.win.handedPage).toBeNull()
  })

  it('reads the slot in the row the narrowing leaves: the other page tabs handed over, which never come back, are out of it', () => {
    const { f, tabId: downloads } = tabletWith('downloads')
    const history = f.browser.handleCommand(f.win, 'page.open', { id: 'history' }) as string
    const b = openSite(f, B)
    f.browser.tabs.moveTab(downloads, { section: 'regular', index: 1 }, f.win)
    f.browser.tabs.activateTab(history, f.win)
    expect(spaceUrls(f)).toEqual([NEWTAB, 'zen://downloads', A, 'zen://history', B])
    report(f, 'phone')
    expect(spaceUrls(f)).toEqual([NEWTAB, A, B])
    expect(f.win.handedPage?.index).toBe(2)
    f.browser.tabs.activateTab(b.id, f.win)
    handBack(f, 'history')
    // Between a and b, where it stood – not at the row's end, where its old count would put it.
    expect(spaceUrls(f)).toEqual([NEWTAB, A, 'zen://history', B])
  })

  it('opens the page beside the active tab, as any page opens, when the hand-back is not the one the slot was kept for', () => {
    // A page opened by hand on the tablet after the narrowing is no hand-back: the ordinary
    // placement, the slot left for the hand-back that may still come.
    const byHand = tabletWith('history')
    const b1 = openSite(byHand.f, B)
    byHand.f.browser.tabs.activateTab(byHand.tabId, byHand.f.win)
    report(byHand.f, 'phone')
    byHand.f.browser.tabs.activateTab(b1.id, byHand.f.win)
    report(byHand.f, 'tablet')
    byHand.f.browser.handleCommand(byHand.f.win, 'page.open', { id: 'history' })
    expect(spaceUrls(byHand.f)).toEqual([NEWTAB, A, B, 'zen://history'])
    expect(byHand.f.win.handedPage?.index).toBe(2)

    // The slot no longer fits: the row of regular tabs grew shorter than it on the phone.
    const shorter = tabletWith('history')
    openSite(shorter.f, B)
    const c = openSite(shorter.f, C)
    shorter.f.browser.tabs.moveTab(shorter.tabId, { section: 'regular', index: 4 }, shorter.f.win)
    shorter.f.browser.tabs.activateTab(shorter.tabId, shorter.f.win)
    expect(spaceUrls(shorter.f)).toEqual([NEWTAB, A, B, C, 'zen://history'])
    report(shorter.f, 'phone')
    expect(shorter.f.win.handedPage?.index).toBe(4)
    shorter.f.browser.tabs.closeTab(c.id, true, shorter.f.win)
    shorter.f.browser.tabs.activateTab(shorter.site.id, shorter.f.win)
    expect(spaceUrls(shorter.f)).toEqual([NEWTAB, A, B])
    handBack(shorter.f, 'history')
    // Beside a, not clamped to the row's end.
    expect(spaceUrls(shorter.f)).toEqual([NEWTAB, A, 'zen://history', B])
    expect(shorter.f.win.handedPage).toBeNull()

    // The slot was another page's: History went, and it is Downloads' panel up as the window widens.
    const other = tabletWith('history')
    const b3 = openSite(other.f, B)
    other.f.browser.tabs.activateTab(other.tabId, other.f.win)
    report(other.f, 'phone')
    other.f.browser.tabs.activateTab(b3.id, other.f.win)
    handBack(other.f, 'downloads')
    expect(spaceUrls(other.f)).toEqual([NEWTAB, A, B, 'zen://downloads'])
    expect(other.f.win.handedPage).toBeNull()

    // Nothing was handed over (the panel was opened by hand on the phone): the same placement.
    const fresh = fixture()
    report(fresh, 'tablet')
    const a4 = openSite(fresh, A)
    openSite(fresh, B)
    fresh.browser.tabs.activateTab(a4.id, fresh.win)
    expect(fresh.win.handedPage).toBeNull()
    handBack(fresh, 'history')
    expect(spaceUrls(fresh)).toEqual([NEWTAB, A, 'zen://history', B])
  })

  it('keeps no slot for a pinned page tab (unpinned to go) or one that went in the background, and forgets an older slot at the next hand-over', () => {
    const pinned = tabletWith('history')
    pinned.f.browser.tabs.togglePin(pinned.tabId, pinned.f.win)
    report(pinned.f, 'phone')
    expect(pinned.f.win.handedPage).toBeNull()

    // History in front is kept; Downloads behind it is not the one the overlay opens for, and
    // it never comes back: the slot is History's place in the row without it.
    const { f, tabId: downloads } = tabletWith('downloads')
    const history = f.browser.handleCommand(f.win, 'page.open', { id: 'history' }) as string
    expect(activeTab(f)?.id).toBe(history)
    expect(spaceUrls(f)).toEqual([NEWTAB, A, 'zen://downloads', 'zen://history'])
    report(f, 'phone')
    expect(f.browser.tabs.tab(downloads)).toBeUndefined()
    expect(spaceUrls(f)).toEqual([NEWTAB, A])
    expect(f.win.handedPage).toEqual({
      pageId: 'history',
      spaceId: f.win.activeSpace().id,
      index: 2
    })
    // The slot is not taken up: a later hand-over with a site in front forgets it.
    report(f, 'tablet')
    const site = openSite(f, B)
    f.browser.handleCommand(f.win, 'page.open', { id: 'history' })
    f.browser.tabs.activateTab(site.id, f.win)
    report(f, 'phone')
    expect(f.win.handedPage).toBeNull()
  })

  it('takes the slot with a hand-back that finds the page’s tab standing, and moves nothing', () => {
    const { f, tabId } = tabletWith('history')
    const b = openSite(f, B)
    f.browser.tabs.activateTab(tabId, f.win)
    report(f, 'phone')
    // The user opened History as a tab by hand once the window widened; the hand-back that
    // follows (the chrome's panel closing into its tab) re-focuses that tab and spends the slot.
    report(f, 'tablet')
    f.browser.tabs.activateTab(b.id, f.win)
    const opened = f.browser.handleCommand(f.win, 'page.open', { id: 'history' }) as string
    expect(spaceUrls(f)).toEqual([NEWTAB, A, B, 'zen://history'])
    expect(handBack(f, 'history')).toBe(opened)
    expect(spaceUrls(f)).toEqual([NEWTAB, A, B, 'zen://history'])
    expect(f.win.handedPage).toBeNull()
  })
})

// ---------------------------------------------------------------------------
// Document pages: the same route with a page view (the new tab page, once the desktop
// registers it). Tried here with a registry the desktop's entries would look like.
// ---------------------------------------------------------------------------

// `welcome` stands in for the new tab page: `zen://newtab` is an alias `inputToUrl` folds into
// `zen://blank` today, and the shared normaliser only knows the pages in the real registry.
const TRIAL: InternalPageRegistry = {
  ...INTERNAL_PAGES,
  welcome: {
    id: 'welcome',
    title: 'Welcome',
    render: 'document',
    singleton: false,
    pill: { showStar: false },
    splittable: true,
    sections: []
  },
  // A singleton document page with a section, standing in for none in the real registry (whose
  // Downloads is a chrome page without sections since pass 6).
  library: {
    id: 'library',
    title: 'Library',
    render: 'document',
    singleton: true,
    glyph: 'download',
    pill: { showStar: true },
    splittable: true,
    sections: [{ id: 'active', label: 'Active', keywords: [] }]
  }
}

describe('a document page on the same route', () => {
  it('opens in a tab with a page view every time (singleton: false), an opener remembered', () => {
    const f = fixture({ pages: TRIAL })
    const site = openSite(f, 'https://a.test/')
    const first = f.browser.handleCommand(f.win, 'page.open', { id: 'welcome' }) as string
    const second = f.browser.handleCommand(f.win, 'page.open', { id: 'welcome' }) as string
    expect(first).not.toBe(second)
    expect(f.browser.tabs.tab(first)?.url).toBe('zen://welcome')
    // The page's title until the document reports its own.
    expect(f.browser.tabs.tab(first)?.title).toBe('Welcome')
    expect(f.browser.tabs.tab(first)?.openerTabId).toBe(site.id)
    // Its page is a document: the view loads it, and the view's history is the tab's.
    expect(f.viewsFor).toContain(first)
    expect(f.loaded).toContain('zen://welcome')
    expect(spaceUrls(f).filter((u) => u === 'zen://welcome')).toHaveLength(2)
  })

  it('is a tab on a host without page tabs too: only chrome pages fall back to an overlay', () => {
    const f = fixture({ pages: TRIAL, pageTabs: false })
    openSite(f, 'https://a.test/')
    const id = f.browser.handleCommand(f.win, 'page.open', { id: 'library' })
    expect(typeof id).toBe('string')
    expect(activeTab(f)?.url).toBe('zen://library')
    expect(f.sent.filter((s) => s.name === 'overlay.open')).toHaveLength(0)
  })

  it('keeps one per window when asked, focusing it from a typed address in another tab', () => {
    const f = fixture({ pages: TRIAL })
    const site = openSite(f, 'https://a.test/')
    const id = f.browser.handleCommand(f.win, 'page.open', { id: 'library' }) as string
    f.browser.tabs.activateTab(site.id, f.win)
    // (The canonical form: `inputToUrl` only knows the alias for pages in the real registry.)
    f.browser.handleCommand(f.win, 'urlbar.submit', {
      input: 'zen://library/active',
      newTab: false,
      tabId: site.id,
      background: false
    })
    expect(activeTab(f)?.id).toBe(id)
    expect(f.browser.tabs.tab(id)?.url).toBe('zen://library/active')
    expect(f.browser.tabs.tab(site.id)?.url).toBe('https://a.test/')
    expect(spaceUrls(f).filter((u) => u.startsWith('zen://library'))).toHaveLength(1)
    // Loaded by the view, as a document: no section history of the service's own.
    expect(f.loaded).toContain('zen://library/active')
    expect(f.browser.tabs.tab(id)?.canGoBack).toBe(false)
  })

  it('loads a typed address for a page with no tab to reuse in the tab it was typed into', () => {
    const f = fixture({ pages: TRIAL })
    const site = openSite(f, 'https://a.test/')
    f.browser.handleCommand(f.win, 'urlbar.submit', {
      input: 'zen://welcome',
      newTab: false,
      tabId: site.id,
      background: false
    })
    expect(activeTab(f)?.id).toBe(site.id)
    expect(f.browser.tabs.tab(site.id)?.url).toBe('zen://welcome')
  })

  it('navigates a document page to a section through its view', () => {
    const f = fixture({ pages: TRIAL })
    openSite(f, 'https://a.test/')
    const id = f.browser.handleCommand(f.win, 'page.open', { id: 'library' }) as string
    f.browser.handleCommand(f.win, 'page.navigate', { tabId: id, section: 'active' })
    expect(f.browser.tabs.tab(id)?.url).toBe('zen://library/active')
    expect(f.loaded.at(-1)).toBe('zen://library/active')
  })
})

describe('the History page’s folded device groups (ID-28)', () => {
  it('holds the fold for the session and tells every window when it moves', () => {
    const f = fixture({ pageTabs: true, windows: true })
    const other = f.browser.createWindow({ kind: 'synced', from: f.win })
    expect(f.browser.handleCommand(f.win, 'history.foldedDevices', undefined)).toEqual([])

    f.browser.handleCommand(f.win, 'history.foldDevice', { deviceId: 'phone', folded: true })
    f.browser.handleCommand(other, 'history.foldDevice', { deviceId: 'work', folded: true })
    // Folding what is folded already is no change: nothing is sent.
    f.browser.handleCommand(f.win, 'history.foldDevice', { deviceId: 'phone', folded: true })
    expect(f.browser.handleCommand(other, 'history.foldedDevices', undefined)).toEqual([
      'phone',
      'work'
    ])
    const changed = f.sent.filter((s) => s.name === 'history.foldedDevicesChanged')
    expect(changed.map((s) => [s.winId, s.payload])).toEqual([
      [f.win.id, ['phone']],
      [other.id, ['phone']],
      [f.win.id, ['phone', 'work']],
      [other.id, ['phone', 'work']]
    ])

    f.browser.handleCommand(other, 'history.foldDevice', { deviceId: 'phone', folded: false })
    expect(f.browser.handleCommand(f.win, 'history.foldedDevices', undefined)).toEqual(['work'])
    expect(f.sent.filter((s) => s.name === 'history.foldedDevicesChanged').at(-1)?.payload).toEqual(
      ['work']
    )
  })
})

describe('the History page’s hidden devices (history-21, the heading menu’s Hide Device)', () => {
  it('holds the hidden set for the session, tells every window, and Show hidden devices empties it', () => {
    const f = fixture({ pageTabs: true, windows: true })
    const other = f.browser.createWindow({ kind: 'synced', from: f.win })
    expect(f.browser.handleCommand(f.win, 'history.hiddenDevices', undefined)).toEqual([])

    f.browser.handleCommand(f.win, 'history.hideDevice', { deviceId: 'phone', hidden: true })
    f.browser.handleCommand(other, 'history.hideDevice', { deviceId: 'work', hidden: true })
    // Hiding what is hidden already is no change: nothing is sent.
    f.browser.handleCommand(f.win, 'history.hideDevice', { deviceId: 'phone', hidden: true })
    expect(f.browser.handleCommand(other, 'history.hiddenDevices', undefined)).toEqual([
      'phone',
      'work'
    ])
    const changed = (): Array<[string, unknown]> =>
      f.sent
        .filter((s) => s.name === 'history.hiddenDevicesChanged')
        .map((s) => [s.winId, s.payload])
    expect(changed()).toEqual([
      [f.win.id, ['phone']],
      [other.id, ['phone']],
      [f.win.id, ['phone', 'work']],
      [other.id, ['phone', 'work']]
    ])
    // The folds are another set: hiding folded nothing.
    expect(f.browser.handleCommand(f.win, 'history.foldedDevices', undefined)).toEqual([])

    // One device shown again by id; then the row: every hidden device back, one word to each window.
    f.browser.handleCommand(other, 'history.hideDevice', { deviceId: 'phone', hidden: false })
    expect(f.browser.handleCommand(f.win, 'history.hiddenDevices', undefined)).toEqual(['work'])
    f.browser.handleCommand(f.win, 'history.showHiddenDevices', undefined)
    expect(f.browser.handleCommand(other, 'history.hiddenDevices', undefined)).toEqual([])
    expect(changed().slice(-2)).toEqual([
      [f.win.id, []],
      [other.id, []]
    ])
    // With nothing hidden the row has nothing to do: no word goes out.
    const before = changed().length
    f.browser.handleCommand(f.win, 'history.showHiddenDevices', undefined)
    expect(changed().length).toBe(before)
  })
})
