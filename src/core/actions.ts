import type { SavePageFormat, ShortcutAction } from '../shared/types'
import { screenshotFileName } from '../shared/capture'
import { resolveDownloadSettings } from '../shared/downloads'
import { pathToFileUrl } from '../shared/launchArgs'
import { ISSUES_URL } from '../shared/links'
import { savePageMimeType, suggestedSavePageName } from '../shared/savePage'
import { BLANK_URL } from '../shared/url'
import type { Browser } from './browser'
import { selectionQuery } from './find'
import type { ZenWindow } from './window'

/** How long Ctrl+F waits for the page to report its selection before the bar opens without it. */
const SELECTION_GRACE_MS = 150

export type AnyAction =
  | ShortcutAction
  | 'settings.open'
  | 'theme.open'
  | 'history.open'
  | 'bookmarks.open'
  | 'readingList.add'
  | 'readingList.remove'
  | 'readingList.toggleRead'
  | 'readingList.markAllRead'
  | 'readingList.open'
  | 'downloads.open'
  | 'tab.freezeOthers'
  | 'tab.wakeAll'
  | 'tab.moveToNewWindow'
  | 'page.toggleMuteSite'
  | 'resources.trim'
  | 'resources.open'
  | 'passwords.open'
  | 'translate.open'
  | 'search.manageEngines'

export interface ActionContext {
  /** Tab whose web contents produced the key event (null for the chrome). */
  sourceTabId: string | null
  /** Window the action applies to. */
  win: ZenWindow
}

/**
 * The actions that are a page window's own (`WindowChrome` `page`: the task manager's window,
 * which has no tabs, sidebar or toolbar for the rest to act on): the task manager's (the window
 * itself comes to the front), closing and minimising it, Find (the page's own field), Quit and
 * the browser console. Every other action asked with a page window in front runs on the browser
 * window behind it (`Actions.run`), and no other chord runs from its keyboard
 * (`KeyboardHandler.handle`) – as Chrome's task manager leaves the browser's keys to the browser.
 */
export const PAGE_WINDOW_ACTIONS: ReadonlySet<string> = new Set([
  'tasks.open',
  'window.close',
  'window.minimize',
  'find.open',
  'app.quit',
  'devtools.browserConsole'
])

/**
 * Actions a page window answers with one of its own: Close Tab (⌘W / Ctrl+W, the menu bar's
 * File › Close Tab) closes the window – one page, no strip to close a tab from, as Chrome's task
 * manager closes on ⌘W – and never a tab of the browser window behind it.
 */
const PAGE_WINDOW_STAND_INS: ReadonlyMap<string, AnyAction> = new Map([
  ['tab.close', 'window.close']
])

/**
 * What a page window runs for `action`: the action when it is the window's own, its stand-in
 * when it has one, null when it is the browser's (to run behind the window, or not at all from
 * its keyboard).
 */
export function pageWindowAction(action: AnyAction): AnyAction | null {
  if (PAGE_WINDOW_ACTIONS.has(action)) return action
  return PAGE_WINDOW_STAND_INS.get(action) ?? null
}

/**
 * Executes keyboard-shortcut / Command Bar actions. Anything that needs UI (URL bar, panels)
 * is delegated to the renderer through events.
 */
export class Actions {
  constructor(private readonly browser: Browser) {}

  run(asked: AnyAction, ctx: ActionContext): void {
    const { tabs, state } = this.browser
    // With a page window in front (the task manager), an action that is not the window's own –
    // the menu bar's File › New Tab, say – is the browser's: it runs on the browser window
    // behind the page window, brought to the front for it. Close Tab is the window's, as its
    // Close Window (`pageWindowAction`).
    const own = ctx.win.chrome === 'page' ? pageWindowAction(asked) : asked
    const action: AnyAction = own ?? asked
    const win = own ? ctx.win : this.browserWindowBehind(ctx.win)
    const active = tabs.activeTabFor(win)
    const glance = win.glance
    // Shortcuts pressed while a Glance page is focused act on the glance page for navigation.
    const target =
      ctx.sourceTabId && glance?.tabId === ctx.sourceTabId ? tabs.tab(ctx.sourceTabId) : active

    switch (action) {
      // --- compact mode ---
      case 'compact.toggle':
        return this.browser.toggleCompactMode(win)
      case 'compact.toggleSidebar':
        return this.browser.toggleCompactSidebarPersistent(win)
      case 'sidebar.toggle':
        return this.browser.emit('sidebar.toggle', undefined, win)

      // --- spaces ---
      case 'space.next':
        return this.browser.cycleSpaceIn(win, 1)
      case 'space.prev':
        return this.browser.cycleSpaceIn(win, -1)
      case 'space.closeUnpinned':
        return tabs.closeUnpinned(undefined, win)
      case 'space.new':
        if (win.localSpace) return
        return this.browser.emit('space.new', undefined, win)

      // --- split view ---
      case 'split.grid':
        return tabs.toggleSplitLayout('grid', win)
      case 'split.vertical':
        return tabs.toggleSplitLayout('vertical', win)
      case 'split.horizontal':
        return tabs.toggleSplitLayout('horizontal', win)
      case 'split.unsplit':
        return tabs.unsplit(undefined, undefined, win)
      case 'split.newEmpty':
        return tabs.newEmptySplit(win)
      case 'split.nextPane':
        return tabs.cyclePane(1, win)
      case 'split.prevPane':
        return tabs.cyclePane(-1, win)
      case 'split.swap':
        return tabs.swapPanes(undefined, win)

      // --- tabs ---
      case 'tab.new':
        return this.browser.openNewTab(win)
      case 'tab.close':
        if (glance && ctx.sourceTabId === glance.tabId)
          return this.browser.emit('glance.leave', { outcome: 'close' }, win)
        if (active) void tabs.requestClose(active.id, false, win)
        return
      case 'tab.reopenClosed':
        return tabs.reopenClosed(win)
      case 'tab.duplicate':
        if (active) tabs.duplicate(active.id, win)
        return
      case 'tab.next':
        return tabs.cycleTab(1, win)
      case 'tab.prev':
        return tabs.cycleTab(-1, win)
      case 'tab.selectLast':
        return tabs.selectTabByIndex(-1, win)
      case 'tab.moveBackward':
      case 'tab.moveForward': {
        // From the chrome with the keyboard on a strip row (tabs-34), the row's tab moves; from
        // a page, or with the keyboard elsewhere in the chrome, the active tab does. The chrome
        // hears where it landed once it holds the state that draws it there: the live region says
        // it and the keyboard goes back onto the moved row.
        const row = ctx.sourceTabId === null ? tabs.tab(win.stripFocusTabId) : undefined
        const moving = row ?? active
        if (!moving) return
        const moved = tabs.moveTabBy(moving.id, action === 'tab.moveBackward' ? -1 : 1, win)
        if (!moved) return
        const result = { ...moved, focused: row !== undefined }
        state.afterBroadcast(() => this.browser.emit('tab.moved', result, win))
        return
      }
      case 'tab.moveToStart':
        return tabs.moveActiveTabToEdge('start', win)
      case 'tab.moveToEnd':
        return tabs.moveActiveTabToEdge('end', win)
      case 'tab.togglePin':
        if (active) tabs.togglePin(active.id, win)
        return
      case 'tab.resetPinned':
        if (active) tabs.resetPinned(active.id, true, win)
        return
      case 'tab.copyUrl':
        if (target) tabs.copyUrl(target.id, false)
        return
      case 'tab.copyUrlMarkdown':
        if (target) tabs.copyUrl(target.id, true)
        return
      case 'tab.search':
        // Chrome's tab search: the chrome opens the popover from the sidebar's top row.
        return this.browser.emit('tabsearch.open', undefined, win)
      case 'glance.expand':
        // The chrome animates the card out to the frame and runs the expand (`glance.leave`).
        return win.glance
          ? this.browser.emit('glance.leave', { outcome: 'expand' }, win)
          : undefined

      // --- resource governor ---
      case 'tab.freezeOthers':
        void this.browser.governor.freezeOthers()
        return
      case 'tab.wakeAll':
        void this.browser.governor.wakeAll()
        return
      case 'resources.trim':
        void this.browser.governor.trim()
        return
      case 'resources.open':
        this.browser.pages.open('settings', 'resources', win)
        return

      // --- navigation ---
      case 'nav.back':
        if (target) tabs.goBack(target.id)
        return
      case 'nav.forward':
        if (target) tabs.goForward(target.id)
        return
      case 'nav.reload':
        if (target) tabs.reload(target.id)
        return
      case 'nav.reloadSkipCache':
        if (target) tabs.reload(target.id, true)
        return
      case 'nav.stop':
        if (target) tabs.stop(target.id)
        return
      case 'nav.home': {
        // Chrome's IDC_HOME (settings-32): the homepage's own page when the setting names one,
        // else the new tab page – the served page with its field ready where it is on, the
        // blank tab with the bar open elsewhere (`NewTabService.homeDestination`).
        const { page } = this.browser.newTab.homeDestination()
        if (page && active) {
          tabs.navigate(active.id, page)
          return
        }
        const home = this.browser.newTab.homeUrl()
        if (active) tabs.navigate(active.id, home ?? BLANK_URL)
        if (home && active) {
          this.browser.state.afterBroadcast(() =>
            this.browser.emit('newtab.opened', { tabId: active.id }, win)
          )
        } else {
          this.browser.emit('urlbar.toggle', { mode: 'edit', text: '' }, win)
        }
        return
      }

      // --- keyboard panes / url bar / find ---
      // The key's source says where the keyboard is: a page's view, or the chrome document (the
      // renderer then reads its focused element).
      case 'focus.nextPane':
      case 'focus.prevPane':
        return this.browser.emit(
          'focus.pane',
          {
            move: action === 'focus.nextPane' ? 'next' : 'prev',
            from: ctx.sourceTabId === null ? 'chrome' : 'page'
          },
          win
        )
      case 'focus.toolbar':
        return this.browser.emit('focus.pane', { pane: 'toolbar' }, win)
      case 'focus.bookmarksBar':
        return this.browser.emit('focus.pane', { pane: 'bookmarks' }, win)
      case 'urlbar.focus':
        return this.browser.emit('urlbar.toggle', { mode: 'edit' }, win)
      case 'urlbar.search':
        return this.browser.emit('urlbar.toggle', { mode: 'search' }, win)
      case 'urlbar.pasteAndGo':
        void this.browser.pasteAndGo(target?.id ?? null, false, win)
        return
      case 'urlbar.pasteAndSearch':
        void this.browser.pasteAndGo(target?.id ?? null, true, win)
        return
      case 'find.open':
        if (target) void this.openFind(target.id, win)
        return
      case 'find.next':
        if (target) this.openFindAgain(target.id, 'next', win)
        return
      case 'find.prev':
        if (target) this.openFindAgain(target.id, 'prev', win)
        return
      case 'find.useSelection':
        if (target) void this.useSelectionForFind(target.id, win)
        return

      // --- page operations ---
      case 'page.savePage':
        if (target) void this.savePage(target.id, win)
        return
      case 'page.openFile':
        void this.openFile(target?.id ?? null, win)
        return
      case 'page.emailLink':
        if (target && /^https?:/.test(target.url))
          this.browser.platform.shell.openExternal(
            `mailto:?subject=${encodeURIComponent(target.title || target.url)}&body=${encodeURIComponent(target.url)}`
          )
        return
      case 'page.print':
        if (target) tabs.view(target.id)?.print()
        return
      case 'page.printPreview':
        if (target) this.browser.print.open(target.id, win)
        return
      case 'page.viewSource':
        if (target && !target.url.startsWith('zen://'))
          tabs.createTab(
            { url: `view-source:${target.url}`, active: true, afterTabId: target.id },
            win
          )
        return
      case 'page.fullscreen':
        return this.browser.toggleFullscreen(win)
      case 'page.readerMode':
        if (target) this.browser.reader.toggle(target.id, win)
        return
      case 'translate.open':
        if (target) void this.browser.translate.open(target.id, win)
        return
      case 'page.pip':
        if (target) void this.browser.mediaSession.togglePictureInPicture(target.id, win)
        return
      case 'page.caretBrowsing':
        void this.browser.caretBrowsing.toggle(win)
        return
      case 'page.screenshot':
        if (target) void this.screenshot(target.id, win)
        return
      case 'page.captureFullPage':
        if (target) void this.screenshot(target.id, win, { fullPage: true })
        return
      // Web capture is the desktop chrome's overlay (`shared/capture.ts` is its engine); the
      // phone and the tablet, which have no overlay for it, take the visible page instead.
      case 'capture.start':
        if (!target) return
        if (win.formFactor === 'desktop') {
          this.browser.emit('capture.start', { tabId: target.id }, win)
        } else {
          void this.screenshot(target.id, win)
        }
        return
      case 'page.toggleMute':
        if (target) tabs.toggleMute(target.id)
        return
      case 'page.toggleMuteSite':
        if (target) tabs.toggleMuteSite(target.id)
        return
      case 'tab.moveToNewWindow':
        if (active) tabs.moveTabToNewWindow(active.id, null, win)
        return
      case 'zoom.in':
        if (target) tabs.adjustZoom(target.id, 1)
        return
      case 'zoom.out':
        if (target) tabs.adjustZoom(target.id, -1)
        return
      case 'zoom.reset':
        if (target) tabs.resetZoom(target.id)
        return

      // --- history & bookmarks ---
      case 'bookmark.add':
        if (target) this.browser.starTab(target.id, win)
        return
      case 'bookmark.allTabs':
        return this.browser.bookmarkTabs(win)
      case 'bookmark.toggleBar':
        return this.browser.toggleBookmarksBar(win)
      // History, the bookmarks manager and Downloads are pages (`shared/internalPages.ts`): a
      // tab on the desktop and the tablet, re-focused on a second press, the phone's panel or
      // sheet where the page is not a tab – one route, the `PageService` deciding.
      case 'bookmark.sidebar':
      case 'bookmark.library':
      case 'bookmarks.open':
        this.browser.pages.open('bookmarks', undefined, win)
        return
      case 'history.sidebar':
      case 'history.open':
        this.browser.pages.open('history', undefined, win)
        return
      // The reading list (W6-1): the row actions act on the page in front – the one the star's
      // menu and the tab's menu name – and the list itself is a page like the manager's.
      case 'readingList.add':
        if (target) this.browser.addTabToReadingList(target.id, win)
        return
      case 'readingList.remove':
        if (target) this.browser.readingList.removeUrl(target.url)
        return
      case 'readingList.toggleRead': {
        const entry = target ? this.browser.readingList.findByUrl(target.url) : null
        if (entry) this.browser.readingList.toggleRead(entry.id)
        return
      }
      case 'readingList.markAllRead':
        this.browser.readingList.markAllRead()
        return
      case 'readingList.open':
        this.browser.pages.open('reading-list', undefined, win)
        return
      case 'downloads.open':
        this.browser.pages.open('downloads', undefined, win)
        return
      // Chrome's Delete browsing data: the dialog is the chrome's (`ClearBrowsingDataDialog`, the
      // History page's and Settings › Privacy's entry too); the core only asks for it.
      case 'privacy.clearBrowsingData':
        this.browser.emit('clearBrowsingData.open', undefined, win)
        return
      case 'settings.open':
        this.browser.pages.open('settings', undefined, win)
        return
      // Chrome's "Manage search engines" action: Settings › Search, the page the pill menu's
      // Manage Search Engines… row opens (omnibox-39).
      case 'search.manageEngines':
        this.browser.pages.open('settings', 'search', win)
        return
      case 'addons.open':
        return this.browser.emit('overlay.open', { kind: 'addons' }, win)
      // Chrome's Help › Report an issue…: the issue tracker in the system browser, the Help
      // rows' command (`ISSUES_URL`).
      case 'help.reportIssue':
        this.browser.platform.shell.openExternal(ISSUES_URL)
        return
      case 'passwords.open':
        if (!state.capabilities.passwords) return
        return this.browser.emit('overlay.open', { kind: 'passwords' }, win)
      case 'boost.new':
        if (target && /^https?:/.test(target.url))
          return this.browser.emit('overlay.open', { kind: 'boosts' }, win)
        return this.browser.toast('Boosts work on web pages only.', 'info', win)
      case 'theme.open':
        if (win.localSpace) return
        return this.browser.emit('theme.open', { spaceId: win.activeSpaceId }, win)

      // --- devtools ---
      case 'devtools.toggle':
        if (target) tabs.toggleDevtools(target.id)
        return
      case 'devtools.inspector':
        if (target) tabs.toggleDevtools(target.id, 'inspect')
        return
      case 'devtools.console':
        if (target) tabs.toggleDevtools(target.id, 'console')
        return
      case 'devtools.browserConsole':
        if (state.capabilities.devtools) win.host.openChromeDevTools()
        return
      // Chrome's Shift+Esc: the task manager in its own window on a host with windows, as
      // Chrome's and Edge's (one per profile; focused when open); as the `zen://tasks` page tab
      // on a host with one window – where a layout with no page tabs drops the ask
      // (`PageService.open` returns null there).
      case 'tasks.open':
        this.browser.openTaskManager(win)
        return

      // --- windows ---
      case 'window.new':
        this.browser.openWindow('synced', win)
        return
      case 'window.newUnsynced':
        this.browser.openWindow('unsynced', win)
        return
      case 'window.newPrivate':
        this.browser.openWindow('private', win)
        return
      case 'window.close':
        void this.browser.requestWindowClose(win)
        return
      case 'window.minimize':
        win.host.minimize()
        return
      // Chrome's Name window…: the prompt is the chrome's (`windowName/NameWindowDialog`); the
      // core asks for it and takes the answer as `window.setName`. The desktop's alone: a phone
      // or tablet window has no title bar and no window switcher to show a name, so a chord
      // bound to it there (the row is listed on the desktop layout only) does nothing.
      case 'window.name':
        if (win.formFactor !== 'desktop') return
        this.browser.emit('windowName.open', undefined, win)
        return
      case 'window.duplicate':
        this.browser.duplicateWindow(win)
        return
      case 'menu.app':
        // The renderer opens the menu from its button so Escape leaves the keyboard there.
        this.browser.emit('menu.app', undefined, win)
        return
      case 'app.quit':
        void this.browser.requestQuit()
        return

      default: {
        const m = /^space\.switch(\d+)$/.exec(action)
        if (m) {
          const space = state.model.spaces[Number(m[1]) - 1]
          if (space && !win.localSpace) tabs.switchSpace(space.id, win)
          return
        }
        const t = /^tab\.select(\d)$/.exec(action)
        if (t) {
          tabs.selectTabByIndex(Number(t[1]) - 1, win)
          return
        }
        console.warn('[zen] unknown action', action)
      }
    }
  }

  /** The browser window a page window's action runs on (`Browser.browserWindowFor`), in front. */
  private browserWindowBehind(pageWindow: ZenWindow): ZenWindow {
    const target = this.browser.browserWindowFor(pageWindow)
    if (target !== pageWindow && target.alive) {
      target.host.show()
      target.host.focus()
    }
    return target
  }

  // --- find in page -----------------------------------------------------------------

  /**
   * Ctrl+F: the bar opens with a short selection from the page, else the last query (Chrome's
   * prepopulate order). Reading the selection asks the page, so the bar waits for its answer or
   * the grace period, whichever comes first.
   */
  private async openFind(tabId: string, win: ZenWindow): Promise<void> {
    const selection = await this.pageSelection(tabId)
    if (!win.alive) return
    const text = selection || this.browser.find.queryFor(tabId)
    this.browser.emit('find.open', { tabId, text }, win)
  }

  /** F3 / Ctrl+G with the bar open or closed: search on with the last query at once. */
  private openFindAgain(tabId: string, again: 'next' | 'prev', win: ZenWindow): void {
    const text = this.browser.find.queryFor(tabId)
    this.browser.emit('find.open', { tabId, text, again }, win)
  }

  /**
   * macOS "Use Selection for Find" (Cmd+E): the selection becomes the query Find Next searches
   * for, without the bar opening; an open bar takes the text over. Nothing selected: no change.
   */
  private async useSelectionForFind(tabId: string, win: ZenWindow): Promise<void> {
    const selection = await this.pageSelection(tabId)
    if (!selection || !win.alive) return
    this.browser.find.remember(tabId, selection)
    this.browser.emit('find.selection', { tabId, text: selection }, win)
  }

  /** The page's selection as a find query ('' when there is none, it is a passage, or the page does not answer). */
  private async pageSelection(tabId: string): Promise<string> {
    const view = this.browser.tabs.view(tabId)
    if (!view || view.isDestroyed()) return ''
    const raw = await Promise.race([
      view.executeJavaScript('String(window.getSelection())').catch(() => ''),
      new Promise<string>((resolve) => setTimeout(() => resolve(''), SELECTION_GRACE_MS))
    ])
    return selectionQuery(raw)
  }

  /**
   * Save Page As in one of Chrome's three formats (CT-27; the Save Page As submenu's rows on a
   * host with `capabilities.savePageFormats`). A save that went through is remembered as the
   * format Ctrl+S (`page.savePage`) saves in next, as Edge's dialog remembers its last format; a
   * cancelled dialog remembers nothing.
   */
  savePageAs(tabId: string, win: ZenWindow, format: SavePageFormat): void {
    void this.savePage(tabId, win, format)
  }

  /**
   * The save itself. Without a format (the shortcut, the context menu's row on a host without
   * formats, the phone's Download Page) the last-used one is asked for; a host with one archive
   * format writes that whatever is asked and answers with the archive's path, so the downloads
   * record's type comes from the saved file, not the request.
   */
  private async savePage(tabId: string, win: ZenWindow, format?: SavePageFormat): Promise<void> {
    const tab = this.browser.tabs.tab(tabId)
    const view = this.browser.tabs.view(tabId)
    if (!tab || !view) return
    const settings = resolveDownloadSettings(this.browser.state.settings)
    const chosen = format ?? settings.savePageFormat
    try {
      const path = await view.savePage(suggestedSavePageName(tab.title, chosen), chosen)
      if (!path) return
      if (format && format !== settings.savePageFormat)
        this.browser.updateSettings({ downloads: { savePageFormat: format } }, win)
      this.browser.downloads.addCompleted(path, savePageMimeType(path), {
        containerId: tab.containerId,
        private: win.isPrivate
      })
      this.browser.toast('Page saved', 'info', win)
    } catch (error) {
      this.browser.toast(`Could not save page: ${(error as Error).message}`, 'error', win)
    }
  }

  /** Chrome's Ctrl+O: a local file opens in the current tab (a new one where there is none). */
  private async openFile(tabId: string | null, win: ZenWindow): Promise<void> {
    const pick = this.browser.platform.dialogs.pickFiles
    if (!pick) return
    const paths = await pick({ title: 'Open File' }, win)
    if (paths.length === 0) return
    const [first, ...rest] = paths.map((path) => pathToFileUrl(path))
    const tab = tabId ? this.browser.tabs.tab(tabId) : undefined
    if (tab && !tab.pinned && !tab.essential) this.browser.tabs.navigate(tab.id, first)
    else this.browser.tabs.createTab({ url: first, active: true }, win)
    for (const url of rest) this.browser.tabs.createTab({ url, active: false }, win)
  }

  /**
   * "Take Screenshot" saves the visible area; "Capture Full Page" (Edge's) the whole document
   * beyond the viewport, which the host paints through its capture path (CDP's
   * `captureBeyondViewport` on Electron, the WebView drawn strip by strip on Android) and cuts
   * at its texture limit rather than fails. Either lands in Downloads as a PNG.
   *
   * On a host with a gallery (`platform.screenshots`, Android; SH-07) Take Screenshot is
   * Chrome's flow instead: the page flashes, the picture goes to the gallery under
   * Pictures/Zenium and the chrome shows the preview card (`screenshot.saved`) with Share,
   * Delete and Capture more – the whole page, from the card, in the editor (SH-08). Capture Full
   * Page keeps the Downloads path there too: it is the desktop's item.
   */
  private async screenshot(
    tabId: string,
    win: ZenWindow,
    options: { fullPage?: boolean } = {}
  ): Promise<void> {
    const tab = this.browser.tabs.tab(tabId)
    const view = this.browser.tabs.view(tabId)
    if (!view) return
    const gallery = this.browser.platform.screenshots
    if (gallery && !options.fullPage) {
      const saved = await gallery.capture(tabId)
      if (saved) this.browser.emit('screenshot.saved', { ...saved, tabId }, win)
      else this.browser.toast('Could not capture the page', 'error', win)
      return
    }
    // The one screenshot name rule (`shared/capture.ts`): the capture UI's Save names its files the same way.
    const path = await view.screenshot(screenshotFileName(this.browser.capture.now()), options)
    if (path) {
      this.browser.downloads.addCompleted(path, 'image/png', {
        containerId: tab?.containerId,
        private: win.isPrivate
      })
      this.browser.toast('Screenshot saved to Downloads', 'info', win)
    } else {
      this.browser.toast('Could not capture the page', 'error', win)
    }
  }
}
