import type {
  AppWindowInfo,
  BookmarkImportResult,
  BookmarkNode,
  ColorScheme,
  CommandArgs,
  CommandName,
  CommandResult,
  DownloadChangeKind,
  DownloadItem,
  DownloadSettings,
  EventName,
  Events,
  Folder,
  FolderColor,
  KeyBinding,
  MediaState,
  ReadingListEntry,
  Rect,
  SearchEngine,
  Settings,
  SettingsPatch,
  ShareAction,
  SharePayload,
  Shortcut,
  Space,
  Tab,
  TabSection,
  ToastAction,
  WindowChrome,
  WindowKind,
  WindowPromptDownloads
} from '../shared/types'
import { CONTENT_SETTINGS } from '../shared/contentSettings'
import { BrowserState, type PersistedWindow } from './state'
import { FaviconService } from './favicons'
import { HistoryService } from './history'
import { OmniboxShortcutsService } from './omniboxShortcuts'
import { SessionService } from './session'
import { InactiveTabsService, sanitizeArchiveDays } from './inactiveTabs'
import { NewTabService } from './newtab'
import { BookmarkService } from './bookmarks'
import { ReadingListService } from './readingList'
import { BookmarkUndoStack, type BookmarkUndone } from './bookmarkUndo'
import { DownloadService, isQuarantined } from './downloads'
import { AUTOMATIC_DOWNLOADS_PERMISSION, DownloadLimiter } from './downloadLimiter'
import { resolveDownloadSettings } from '../shared/downloads'
import { sanitizeMotionScale } from '../shared/motionScale'
import { PermissionService } from './permissions'
import { PermissionPromptService } from './permissionPrompts'
import { PrivacyService } from './privacy'
import { UnusedPermissionsService } from './unusedPermissions'
import { resetSettings } from './settingsReset'
import { PopupBlocker } from './popups'
import { ExternalLaunches } from './external'
import { SecurityPromptService } from './security'
import { DeviceChooserService } from './deviceChooser'
import { PageDialogService } from './pageDialogs'
import { WindowPrompts } from './windowPrompts'
import { QuitHoldService } from './quitHold'
import { TabManager, bookmarkFaviconOf, isTabSection } from './tabs'
import { TabDragController, parseDropKey } from './tabDrag'
import { surfaceMounted, ZenWindow } from './window'
import { Actions, type AnyAction } from './actions'
import { KeyboardHandler } from './keys'
import { Menus, directedNavigationHistory, linkCopyItem } from './menus'
import { SuggestionService } from './suggestions'
import { sanitizeResourceSettings } from './resources/switches'
import { AgentService } from './agent/service'
import { sanitizeAgentSettings } from './agent/settings'
import { BoostService } from './boosts'
import { ReaderService } from './reader'
import { LiveFolderService } from './livefolders'
import { ModService } from './mods'
import { SyncEngine } from './sync/engine'
import { SiteInfoService } from './siteInfo'
import { SiteDataService } from './siteData'
import { TranslateService } from './translate/service'
import { PrintService } from './print'
import { CaptureService } from './capture'
import { PdfViewerService } from './pdf'
import { ContentRulesService } from './contentRules'
import { PageControls } from './pageControls'
import { SpellcheckService } from './spellcheck'
import { LanguagesService } from './languages'
import { PageFontsService } from './pageFonts'
import { FindMemory } from './find'
import { FullscreenService } from './fullscreen'
import { WebAppService } from './webapp'
import { MediaSessionService } from './mediaSession'
import { CaretBrowsing } from './caretBrowsing'
import { ReadAloudService } from './readAloud'
import { SelectionMenuService } from './selectionMenu'
import { DefineService } from './define'
import { WebNotificationService } from './webNotifications'
import { ScreenCaptureService } from './screenCapture'
import { ShareService } from './share'
import { GameService } from './game'
import { TextFragments } from './textFragments'
import { GeolocationService } from './geolocation'
import { ClipboardReadService } from './clipboardRead'
import { UpdateService } from './updates'
import { ExternalProtocolService } from './externalProtocols'
import { PasswordService } from './credentials/service'
import { AutofillService } from './autofill'
import { addressFormat, countries } from './credentials/address'
import { ConnectivityService } from './connectivity'
import { MANAGED_MENU_WAIT_MS, ManagedService } from './managed'
import { DefaultBrowserService } from './defaultBrowser'
import { spacesExportFolder } from './import/exportSpaces'
import { ImportService } from './import/service'
import { LinkedBrowsers } from './import/linkedBrowsers'
import { BackgroundWork } from './background/work'
import { BlockingService } from './blocking/service'
import { ProtectionService } from './protection/service'
import { NoExtensions, NoSync, NoUpdateHost, NoopGovernor } from './hostDefaults'
import {
  activeSpace,
  createFolder,
  createLocalSpace,
  createSpace,
  cycleSpace,
  deleteFolder,
  getSpace,
  nextFolderColor,
  orderedTabsForSpace,
  regularFolderTabs,
  reorderContainer,
  reorderSpace,
  sectionIndexOf,
  tabVisibleIn
} from './model'
import {
  BLANK_URL,
  displayHost,
  displayUrl,
  extensionPageOf,
  getDomain,
  inputToUrl,
  isBlankTabUrl,
  isEmptyTabUrl,
  isNewTabUrl,
  isWebPageUrl,
  presentedUrl,
  titleForUrl
} from '../shared/url'
import type { VoiceStartOutcome } from '../shared/voice'
import type { QrStartOutcome } from '../shared/qrScan'
import { openAllPrompt, sortedByNameOrder, toggledBookmarksBarMode } from '../shared/bookmarkViews'
import { PageService } from './pages'
import { TaskService } from './tasks'
import {
  buildSearchUrl,
  isPickableSearchEngine,
  matchKeyword,
  sanitizeSearchEngines,
  searchChoiceEngine,
  withDefaultSearchEngineActive
} from '../shared/search'
import { SearchEngineService } from './searchEngines'
import {
  isSearchChoiceEngine,
  normalizeRegion,
  searchChoiceListRegion,
  searchChoiceRecord,
  searchChoiceShownFor
} from './searchChoice'
import {
  chooserTitleForText,
  chooserTitleForUrl,
  routeSharedIntent,
  sharedFields,
  type ShareChooser,
  type SharedIntent,
  type SharedRoute
} from '../shared/shareTarget'
import type { ImagePost } from '../shared/imageUpload'
import { copyConfirmation } from '../shared/clipboard'
import { IMAGE_URL_PREFIX } from '../shared/zenPages'
import { sanitizeGameBestScore } from '../shared/game/bridge'
import { sanitizeAppProxySettings } from '../shared/appProxy'
import { DEFAULT_CONTAINER_ID, PRIVATE_CONTAINER_ID, sanitizePrivateDevice } from '../shared/types'
import { newFolderName } from '../shared/formFactor'
import {
  DEFAULT_SETTINGS,
  ONBOARDING_ESSENTIALS,
  sanitizeAutofillSettings,
  sanitizePasswordSettings
} from '../shared/defaults'
import { sanitizeNewTabSettings } from '../shared/newTab'
import { sanitizePhoneBar } from '../shared/phoneBar'
import { sanitizeMenuOrder } from '../shared/menuOrder'
import { sanitizeHomepage } from '../shared/homepage'
import { effectiveStartup, sanitizeStartupSettings, type EffectiveStartup } from './startup'
import {
  PRIVATE_THEME,
  captionColors,
  editedTheme,
  resolveTheme,
  rgbToHex,
  themeForNewSpace
} from '../shared/theme'
import { newId } from '../shared/ids'
import { sanitizeAppIcon } from '../shared/appIcon'
import { sanitizeUpdateSettings } from '../shared/updates'
import { sanitizePromoState } from '../shared/defaultBrowser'
import { sanitizeIphState } from '../shared/iph'
import { displayModeFor, type DisplayMode } from '../shared/displayMode'
import { sanitizeBlockingSettings } from '../shared/blocking'
import { isShortcutPreset } from '../shared/shortcuts'
import { sanitizeDevtoolsDock } from '../shared/devtoolsDock'
import {
  sanitizeClearBrowsingDataRange,
  sanitizePreloadPages,
  sanitizePrivacySettings
} from '../shared/privacy'
import { sanitizeSpellcheck } from '../shared/spellcheck'
import { sanitizeReaderPreferences } from '../shared/reader'
import { sanitizeFontSettings } from '../shared/fonts'
import { sanitizeLanguages } from '../shared/languages'
import { sanitizeToolbarPins } from '../shared/toolbarPins'
import { formatWindowTitle } from '../shared/windowTitle'
import { isShortcutRecord } from '../shared/webApp'
import type { ExtensionHost, Governor, PageMessage, Platform, SyncHost } from './platform'
import { JsonStore } from './store/JsonStore'

/**
 * How long a quit waits for the profile's final writes to land. Nothing of the profile is at
 * stake past it: the final documents were written synchronously; a host whose storage stalls
 * must not hold the quit up for good.
 */
const QUIT_SETTLE_TIMEOUT_MS = 3_000

export type DownloadChangeListener = (item: DownloadItem, kind: DownloadChangeKind) => void

type CommandHandlers = {
  [K in CommandName]: (
    args: CommandArgs<K>,
    win: ZenWindow
  ) => CommandResult<K> | Promise<CommandResult<K>>
}

const FOCUS_CHROME_EVENTS = new Set<EventName>([
  'urlbar.toggle',
  'newtab.opened',
  'newtab.shortcutDialog',
  'overlay.open',
  'find.open',
  'zoom.open',
  'mediahub.open',
  'siteInfo.open',
  'extensions.open',
  'reader.preferences',
  'theme.open',
  'space.new',
  'space.edit',
  'tab.startRename',
  'folder.startRename',
  'folder.edit',
  'folder.confirmDelete',
  'tab.editPinnedUrl',
  'tab.pickIcon',
  'menu.show',
  'menu.app',
  'tabsearch.open',
  'overview.open',
  'overview.command',
  'bookmark.star',
  'bookmark.edit',
  'webapp.install',
  'translate.selection',
  'import.open',
  'clearBrowsingData.open',
  'windowName.open',
  'capture.start'
])

/**
 * The browser: wires every service together and implements the command surface the chrome talks
 * to. Owns every window; the tab model is shared between them (Zen's window sync).
 *
 * Platform neutral – hosts plug in through `Platform` and call `handleCommand(win, …)` for the
 * chrome's commands, `handlePageMessage` for page-script messages and `keys.handle` for keys.
 */
export class Browser {
  readonly state: BrowserState
  readonly history: HistoryService
  /** The favicon cache (HB-47): the icons history rows, bookmarks and tabs draw offline. */
  readonly favicons: FaviconService
  /** Typed text → chosen destination memory, the omnibox's shortcuts provider (omnibox-03). */
  readonly omniboxShortcuts: OmniboxShortcutsService
  /**
   * The new tab page on both platforms: `zen://newtab`'s state and the pages preloaded for
   * Ctrl+T (desktop), the shortcuts, the removed hosts and the background image (both).
   */
  readonly newTab: NewTabService
  readonly bookmarks: BookmarkService
  /** The user's bookmark edits that can be taken back (bookmarks-31). */
  readonly bookmarkUndo: BookmarkUndoStack
  /** Pages saved for later (W6-1, Chrome's reading list; `core/readingList.ts`). */
  readonly readingList: ReadingListService
  readonly downloads: DownloadService
  private readonly downloadListeners = new Set<DownloadChangeListener>()
  readonly permissions: PermissionService
  /** The permission prompts the chrome shows, queued per tab. */
  readonly permissionPrompts: PermissionPromptService
  /** Clear browsing data and Safety check. */
  readonly privacy: PrivacyService
  /** The unused-sites permissions sweep's schedule and setting (PS-41). */
  readonly unusedPermissions: UnusedPermissionsService
  /** Pop-up blocking: user activation per tab and what was blocked. */
  readonly popups: PopupBlocker
  /** Links that leave for another application (hosts whose engine does not gate them itself). */
  readonly external: ExternalLaunches
  /** HTTP authentication and client-certificate prompts. */
  readonly security: SecurityPromptService
  /** The device choosers of Web Bluetooth, WebUSB, Web Serial and WebHID, and Bluetooth pairing. */
  readonly devices: DeviceChooserService
  /** `alert` / `confirm` / `prompt` and "Leave site?" dialogs of pages, shown by the chrome. */
  readonly pageDialogs: PageDialogService
  /** Window-modal questions ("Close N tabs?", "Quit Zenium?"), shown by a window's chrome. */
  readonly windowPrompts: WindowPrompts
  /** The macOS hold-to-quit ("Hold ⌘Q to Quit", session-08), shown by a window's chrome. */
  readonly quitHold: QuitHoldService
  readonly tabs: TabManager
  /** A sidebar tab drag in flight, followed across windows (drops into them, tear-offs). */
  readonly tabDrag: TabDragController
  /** Internal pages (Settings) as tabs of their own, or as overlays where the host has no page tabs. */
  readonly pages: PageService
  /** Recently closed tabs and windows (Ctrl+Shift+T, the app menu's submenu, the history page). */
  readonly session: SessionService
  /** Inactive tabs (TAB-20): the archive tabs idle past the threshold move into, and its passes. */
  readonly inactiveTabs: InactiveTabsService
  readonly actions: Actions
  readonly keys: KeyboardHandler
  readonly menus: Menus
  readonly suggestions: SuggestionService
  readonly boosts: BoostService
  readonly reader: ReaderService
  readonly liveFolders: LiveFolderService
  readonly extensions: ExtensionHost
  readonly mods: ModService
  readonly sync: SyncHost
  readonly governor: Governor
  /** The task manager page's process list and its End process (`zen://tasks`). */
  readonly tasks: TaskService
  /** The MCP server AI agents connect to. */
  readonly agents: AgentService
  /** Release checks against GitHub and the download / install flow. */
  readonly updates: UpdateService
  /** Connection, cookies, storage and permissions of a tab's site (the site-information sheet). */
  readonly siteInfo: SiteInfoService
  /** Per-site cookie exceptions, clear browsing data on exit and the site-data viewer. */
  readonly siteData: SiteDataService
  /** Links that leave the web: the confirm sheet and the remembered per-scheme choices. */
  readonly externalProtocols: ExternalProtocolService
  /** The encrypted credential vault and everything the password manager does with it. */
  readonly passwords: PasswordService
  /** In-page autofill: save / update prompts, the account picker, addresses, cards, passkey records. */
  readonly autofill: AutofillService
  /** The system's browser role: are we the default, and should we be asking to become it. */
  readonly defaultBrowser: DefaultBrowserService
  /** The device's connectivity: the offline banner's state and the error pages that reload themselves. */
  readonly connectivity: ConnectivityService
  /** The managed configuration behind the app menu's "Managed Browser" row and `zen://management` (TB-13). */
  readonly managed: ManagedService
  /** Chrome's "Import bookmarks and settings": other browsers' profiles and picked files (ID-23). */
  readonly imports: ImportService
  /** Settings › Import › Keep in sync: other browsers on this computer followed in the background. */
  readonly linkedBrowsers: LinkedBrowsers
  /**
   * The heavy parsing and hashing of the services' downloads (the filter lists, the Safe Browsing
   * feeds), in the host's worker where it has one, and the demo harness's hold on the startup
   * sweeps (`performance.releaseBackgroundWork`).
   */
  readonly background: BackgroundWork
  /** Ad and tracker blocking: the rule engine, its lists and the blocked-request counters. */
  readonly blocking: BlockingService
  /** Safe Browsing, HTTPS-only mode, secure DNS, third-party cookies and the GPC / DNT signals. */
  readonly protection: ProtectionService
  /** The per-site content settings the hosts enforce at the load path (images, JavaScript, …). */
  readonly contentRules: ContentRulesService
  /** Offline page translation: detection, offers, the engine and its models. */
  readonly translate: TranslateService
  /** The print preview (`zen://print`) on hosts whose engine has none of its own. */
  readonly print: PrintService
  /** Web capture: the page's picture for the chrome's capture UI, its copy and its save. */
  readonly capture: CaptureService
  /** The inline PDF viewer (`zen://pdf`) on hosts whose engine cannot draw a PDF. */
  readonly pdf: PdfViewerService
  /** Desktop site, dark theme for sites and page zoom, remembered per site (Chrome's page controls). */
  readonly pageControls: PageControls
  readonly spellcheck: SpellcheckService
  /** The preferred languages: the pages' `Accept-Language`, translate's and spellcheck's defaults (CT-41). */
  readonly languages: LanguagesService
  /** The page fonts and the minimum font size in every page view (CT-25). */
  readonly pageFonts: PageFontsService
  /** The theme source last handed to the host (`ThemeHost.setSource`), so a sync merge's change reaches it too. */
  private themeSource: ColorScheme | null = null
  /** The last find-in-page query per tab and profile-wide (what the bar reopens with). */
  readonly find = new FindMemory()
  /** Fullscreen hints (F11, a page's element) and the Esc hold that leaves the window's fullscreen. */
  readonly fullscreen: FullscreenService
  /** Web app manifests, "Add to Home screen" and the ambient install prompt. */
  readonly webApps: WebAppService
  /** The pages' media as the OS controls and the in-app player see it (the Media Session). */
  readonly mediaSession: MediaSessionService
  /** Caret browsing (F7, CT-34): the profile's one state, told to every page's view. */
  readonly caretBrowsing: CaretBrowsing
  /** Read aloud: the one session's text, playback and highlight state over the host's speech engine. */
  readonly readAloud: ReadAloudService
  /** The mini menu over a settled text selection (CT-39): the one model, from the page's report. */
  readonly selectionMenu: SelectionMenuService
  /** Define (CT-39): the word's definitions through Wiktionary's REST endpoint, cached a day. */
  readonly define: DefineService
  /** Web Notifications of pages on hosts whose engine lacks the API (the page script's polyfill). */
  readonly webNotifications: WebNotificationService
  /** The user's search engines: OpenSearch discovery, the Settings > Search form, the clipboard row's reads. */
  readonly searchEngines: SearchEngineService
  /** The screen-capture picker (MW-19). */
  readonly screenCapture: ScreenCaptureService
  /** The chrome's share sheet (MW-21). */
  readonly shares: ShareService
  /** Links to a highlight: the selection's `#:~:text=` directive, made by the page (SH-11). */
  readonly textFragments: TextFragments
  /** Roll's best score, the profile's and synced, answered to the pages that carry the game (ERR-03). */
  readonly game: GameService
  /** The network location provider behind `navigator.geolocation` where the engine has none (MW-04). */
  readonly geolocation: GeolocationService
  /** `navigator.clipboard.read()` behind the `clipboard-read` prompt where the engine refuses every read (MW-38). */
  readonly clipboardRead: ClipboardReadService
  readonly windows = new Map<string, ZenWindow>()
  /**
   * The pages' utility windows by page id (`WindowChrome` `page`; the task manager's, W5-18): one
   * per page per profile, as Chrome's and Edge's task manager is one window – a second request
   * brings the open one to the front (`openPageWindow`).
   */
  private readonly pageWindows = new Map<string, ZenWindow>()
  /** Set by `shutdown()`: the app is going away, windows close without further questions. */
  quitting = false
  /** Set by `onHostTeardown()`: the host is gone under the running browser; the profile is frozen. */
  hostGone = false
  private readonly handlers: CommandHandlers
  /** Close checks in flight per window, so a second request joins the first instead of asking twice. */
  private readonly closeChecks = new Map<string, Promise<boolean>>()
  private quitCheck: Promise<boolean> | null = null
  /** Images shared into the browser, shown by `zen://image?id=…` while the app runs. */
  private readonly sharedImages = new Map<string, string>()
  /**
   * The share whose chooser is up (MW-63): one at a time – a newer share takes it over – with
   * the direct route its house row runs, the fields an installed app's target would take, and
   * the chooser as the chrome draws it (`UIState.shareChooser` of its window's snapshot: a
   * share that cold-starts the app lands before the chrome has subscribed to any event, so the
   * chooser is state, drawn whenever the chrome comes up, not an event it could miss).
   */
  private shareChooser: {
    requestId: string
    route: SharedRoute
    intent: SharedIntent
    win: ZenWindow
    chooser: ShareChooser
  } | null = null
  /**
   * The fresh tab a window is to announce once its chrome is up (`revealFreshTab`: the new tab
   * page's own announcement, or the URL bar in new-tab mode), by window id – the tab the blank /
   * private start or `openFreshTab` made before the chrome could hear of it. Armed on the TAB,
   * not the window: a launch that carries a URL takes that tab (`openLaunchUrls`) or puts a
   * page beside it before the chrome is ready, and the bar then stays closed over the page
   * (`onChromeReady`), as Chrome launched with a URL shows the page and no omnibox dropdown.
   * `url` is the page the tab was made on, for the "still fresh" reading there.
   */
  private readonly urlbarOnReady = new Map<string, { tabId: string; url: string }>()
  /**
   * Tabs the URL bar is holding user input for (W8-F15), by tab id – the renderer's `urlbar.input`
   * signal: the desktop bar's field, over a fresh new tab page or in edit mode, differs from the
   * page's own text (a draft the user typed). In memory only: this window's moment, not persisted
   * and not synced, cleared on the tab's close (`forgetBarInput`). {@link freshTabIn} reads it so
   * a tab being typed into is not a fresh empty one a launch URL may take, as Chrome's omnibox
   * carries its `user_input_in_progress` per tab and a typed-into new tab page is never written
   * over by a launch URL there.
   */
  private readonly barInput = new Set<string>()
  /** The shortcut table last handed to the host (`syncShortcuts`). */
  private syncedShortcuts: Shortcut[] | null = null
  /**
   * The session's browser windows are still to open: the run began on an app window alone
   * (`start({ windows: false })`), and they come up the first time a browser window is needed.
   */
  private startupWindowsPending = false
  /** `start({ restoreLastSession: true })`: the last session comes back over the setting. */
  private restoreLastSessionForced = false
  /**
   * The startup this launch follows (`startupPlan`), settled once in `start()` so the windows
   * that open later (`startupWindowsPending`) do what the boot's forgetting of the session did.
   */
  private launchStartup: EffectiveStartup | null = null

  constructor(readonly platform: Platform) {
    this.state = new BrowserState(
      platform.io,
      platform.info.os,
      platform.capabilities,
      platform.info.version
    )
    this.state.liveWindows = () => this.allWindows()
    // A profile without a preferred languages list starts from the OS's languages (CT-41).
    this.state.systemLocales = platform.info.locales ?? []
    // The OS's region, for the EEA's search-engine choice screen (W6-2); a fact the state
    // carries, read by the chrome at its first render – no startup step of its own.
    this.state.searchChoiceRegion = normalizeRegion(platform.info.region)
    this.state.load()
    const performance = platform.performance
    this.background = new BackgroundWork({
      worker: performance?.createBackgroundWorker?.bind(performance) ?? null,
      hold: performance?.holdBackgroundWork?.bind(performance) ?? null
    })
    if (platform.theme) {
      const theme = platform.theme
      // Pages follow Zenium's appearance (CT-23): the engine's theme source is the setting, so
      // every page's `prefers-color-scheme` reads Light / Dark / the OS with the chrome
      // (`setThemeSource` also takes the engine's reading into `systemDark`).
      this.setThemeSource(this.state.settings.colorScheme)
      theme.onChanged(() => {
        const dark = theme.systemDark()
        if (dark === this.state.systemDark) return
        this.state.systemDark = dark
        this.state.commitVolatile()
      })
      // The OS accent colour (settings-116): a fact the state carries for the chrome's accent
      // (`Settings.useSystemAccent`), read at boot and again as the OS changes it.
      if (theme.systemAccent) {
        this.state.systemAccent = theme.systemAccent()
        theme.onAccentChanged?.(() => {
          const accent = theme.systemAccent?.() ?? null
          if (accent === this.state.systemAccent) return
          this.state.systemAccent = accent
          this.state.commitVolatile()
        })
      }
    }
    this.history = new HistoryService(platform.io)
    this.favicons = new FaviconService(platform.io)
    this.omniboxShortcuts = new OmniboxShortcutsService(platform.io)
    // Clearing history clears what the omnibox learned from it (Chromium's ShortcutsBackend
    // follows the history service's deletions), and the cached icons of the pages nobody keeps
    // (Chrome expires the favicons no URL references; the bookmarks' and the open tabs' stay).
    this.history.onChange((kind) => {
      if (kind !== 'clear') return
      this.omniboxShortcuts.clear()
      this.favicons.forget(this.referencedFavicons())
    })
    this.bookmarks = new BookmarkService(this.state)
    this.bookmarkUndo = new BookmarkUndoStack(this.bookmarks)
    this.readingList = new ReadingListService(this.state)
    this.downloads = new DownloadService(
      platform.io,
      platform.downloads,
      (item, kind) => {
        this.state.commitVolatile()
        this.emitDownload('download.changed', { item, kind }, item.private)
        for (const listener of this.downloadListeners) listener(item, kind)
      },
      {
        os: platform.info.os,
        settings: () => resolveDownloadSettings(this.state.settings),
        referrerFamiliar: (referrer) => this.history.visitedBeforeToday(referrer),
        onDanger: (item) => this.emitDownload('download.danger', { id: item.id }, item.private),
        onBegin: (item, init) => this.pdf.onDownloadBegin(item, init),
        // The `automatic-downloads` row (PS-71) over the tab's page, the pop-up blocker's
        // activation clock and the permission store (read as transfers start: the services it
        // names are built below).
        limiter: new DownloadLimiter({
          page: (tabId) => {
            const tab = this.tabs.tab(tabId)
            if (!tab) return null
            return tab.containerId === PRIVATE_CONTAINER_ID
              ? { url: tab.url, privateContainerId: tab.containerId }
              : { url: tab.url }
          },
          activatedAt: (tabId) => this.popups.activation(tabId).lastActivatedAt(),
          setting: (url, details) =>
            this.permissions.resolve(AUTOMATIC_DOWNLOADS_PERMISSION, url, details),
          ask: (url, details) =>
            this.permissions.decide(AUTOMATIC_DOWNLOADS_PERMISSION, url, details)
        })
      }
    )
    this.state.downloadsFor = (win) => ({
      downloads: this.downloads.visibleTo(win.isPrivate),
      downloadsProgress: this.downloads.aggregateProgress(win.isPrivate ? {} : { private: false })
    })
    this.permissionPrompts = new PermissionPromptService(() => this.state.commitVolatile())
    this.permissions = new PermissionService(
      platform.io,
      platform.permissionPrompts ?? this.permissionPrompts
    )
    this.permissions.subscribe(() => this.state.commitVolatile())
    this.popups = new PopupBlocker(this)
    this.external = new ExternalLaunches(this)
    this.security = new SecurityPromptService(this)
    this.devices = new DeviceChooserService(this)
    this.pageDialogs = new PageDialogService(this)
    this.windowPrompts = new WindowPrompts(this)
    this.quitHold = new QuitHoldService(this)
    this.pageControls = new PageControls(this)
    this.fullscreen = new FullscreenService(this)
    this.pages = new PageService(this)
    this.tabs = new TabManager(this)
    // A site's mute is its `sound` setting: tabs follow every change of it, from wherever it came.
    this.permissions.subscribe((change) => {
      if (change.permission === 'sound') this.tabs.followSoundSetting(change.origin)
      // The session carries the site's `background-video` answer to the Android host: a change
      // reaches it at once, before the next background transition.
      if (change.permission === 'background-video') this.mediaSession.followBackgroundVideoSetting()
      // Likewise the site's `auto-picture-in-picture` answer, which Android's auto-enter obeys.
      if (change.permission === 'auto-picture-in-picture')
        this.mediaSession.followAutoPictureInPictureSetting()
    })
    this.tabs.migrateMutedHosts()
    this.tabDrag = new TabDragController(this)
    this.session = new SessionService(this)
    this.inactiveTabs = new InactiveTabsService(this)
    this.history.onChange((kind) => {
      for (const w of this.allWindows()) w.send('history.changed', { kind })
      // The mac History menu lists the pages last visited: a visit, a deletion or a clear
      // redraws it (a no-op on hosts without a menu bar).
      this.menus.scheduleApplicationMenu()
    })
    // The chrome keeps its own copy of the favicon index (one read at start, then the deltas):
    // the rows resolve their icons from it without a hop per row.
    this.favicons.onChange((change) => {
      for (const w of this.allWindows()) w.send('favicons.changed', change)
    })
    this.newTab = new NewTabService(this)
    this.governor = platform.createGovernor?.(this) ?? new NoopGovernor(this)
    this.tasks = new TaskService(this, platform.tasks ?? null)
    this.actions = new Actions(this)
    this.keys = new KeyboardHandler(this)
    this.menus = new Menus(this)
    this.suggestions = new SuggestionService(this)
    this.boosts = new BoostService(this)
    this.reader = new ReaderService(this)
    this.liveFolders = new LiveFolderService(this)
    this.extensions = platform.createExtensions?.(this) ?? new NoExtensions(this)
    this.mods = new ModService(this)
    this.sync = platform.sync ? new SyncEngine(this, platform.sync) : new NoSync(this)
    this.agents = new AgentService(this)
    this.permissions.agentPrompts = this.agents.permissionPrompts()
    // A session's END that emptied its space hands the user's window back (W7-F3): the agent's
    // `zen_session end` and the record's close (DELETE, Disconnect, the parked limit, shutdown).
    // A park is not an end – the idle sweep's timer, no action of anyone's; the session may
    // resume and its space refill – and a window the user stands on never flips under them.
    this.agents.onSessionReleased = (_session, reason) => {
      if (reason !== 'park') this.leaveEmptyAgentSpaces()
    }
    this.updates = new UpdateService(
      this,
      platform.createUpdateHost?.(this) ?? new NoUpdateHost(platform)
    )
    this.siteInfo = new SiteInfoService(this)
    this.siteData = new SiteDataService(this)
    this.externalProtocols = new ExternalProtocolService(this)
    this.passwords = new PasswordService(this, platform.passwords)
    this.autofill = new AutofillService(this)
    this.defaultBrowser = new DefaultBrowserService(this)
    this.connectivity = new ConnectivityService(this)
    this.managed = new ManagedService(this)
    this.imports = new ImportService(this)
    this.linkedBrowsers = new LinkedBrowsers(this)
    this.blocking = new BlockingService(this)
    this.protection = new ProtectionService(this)
    this.contentRules = new ContentRulesService(this)
    this.translate = new TranslateService(this)
    this.spellcheck = new SpellcheckService(this)
    this.languages = new LanguagesService(this)
    this.pageFonts = new PageFontsService(this)
    this.print = new PrintService(this)
    this.capture = new CaptureService(this)
    this.pdf = new PdfViewerService(this)
    this.privacy = new PrivacyService(this)
    this.unusedPermissions = new UnusedPermissionsService(this)
    this.webApps = new WebAppService(this, platform.io)
    this.mediaSession = new MediaSessionService(this)
    this.caretBrowsing = new CaretBrowsing(this)
    this.readAloud = new ReadAloudService(this)
    this.selectionMenu = new SelectionMenuService(this)
    this.define = new DefineService(this)
    this.webNotifications = new WebNotificationService(this)
    this.searchEngines = new SearchEngineService(this)
    this.screenCapture = new ScreenCaptureService(this)
    this.shares = new ShareService(this)
    this.textFragments = new TextFragments(this)
    this.game = new GameService(this)
    this.geolocation = new GeolocationService(this)
    this.clipboardRead = new ClipboardReadService(this)
    this.state.extras = (win) => ({
      boosts: this.boosts.all(),
      zappingTabId: this.boosts.zappingTabId(),
      liveFolders: this.liveFolders.all(),
      extensions: this.extensions.list(),
      extensionUpdates: this.extensions.updateCheck(),
      sidePanel: this.extensions.sidePanel(win),
      mods: this.mods.all(),
      webApps: this.webApps.installed(),
      sync: this.sync.status(),
      agents: this.agents.list(),
      awayAgents: this.agents.away(),
      agentServer: this.agents.serverStatus(),
      agentSkills: this.agents.skillStatus(),
      agentClients: this.agents.clientsStatus(),
      updates: this.updates.status(),
      passwords: this.passwords.status(),
      defaultBrowser: this.defaultBrowser.status(),
      network: this.connectivity.status(),
      blockedPopups: this.popups.all(),
      permissionRules: this.permissions.rules(),
      revokedUnusedPermissions: this.permissions.revokedUnused(),
      permissionDefaults: this.permissions.defaults(CONTENT_SETTINGS.map((s) => s.id)),
      lastSafetyCheck: this.privacy.lastSafetyCheck(),
      permissionPrompts: this.permissionPrompts.list(),
      securityPrompts: this.security.list(),
      deviceChoosers: this.devices.list(),
      devicePairings: this.devices.listPairings(),
      deviceGrants: this.permissions.deviceGrants(),
      pageDialogs: this.pageDialogs.list(),
      closingTabIds: this.tabs.closingTabIds(),
      screenCaptureRequests: this.screenCapture.list(),
      shareRequests: this.shares.listFor(win),
      shareChooser: this.shareChooserFor(win),
      crashRestore: this.session.crashRestoreOffer(),
      autofill: this.autofill.uiState(),
      blocking: this.blocking.status(),
      privacy: this.protection.status(),
      siteData: this.siteData.status(),
      translate: this.translate.uiState(),
      spellcheck: this.spellcheck.uiState(),
      readAloud: this.readAloud.uiState(),
      selectionMenu: this.selectionMenu.uiState(win),
      import: this.imports.uiState(),
      linkedBrowsers: this.linkedBrowsers.status()
    })
    this.handlers = this.commandHandlers()
  }

  // ---------------------------------------------------------------------------
  // Windows
  // ---------------------------------------------------------------------------

  allWindows(): ZenWindow[] {
    return [...this.windows.values()].filter((w) => w.alive)
  }

  /**
   * The window the user is interacting with (creates one when none is open, e.g. on macOS). A
   * page's utility window (the task manager, `WindowChrome` `page`) is passed over: it holds its
   * one page and no strip, so what asks for "the window" – a notification's click, a PDF, a
   * protocol handler's tab – lands in a browser window as it would with Chrome's task manager
   * in front.
   */
  focusedWindow(): ZenWindow {
    const alive = this.allWindows().filter((w) => w.chrome !== 'page')
    const focused = alive.find((w) => w.host.isFocused())
    if (focused) return focused
    const recent = [...alive].sort((a, b) => b.lastFocusedAt - a.lastFocusedAt)[0]
    return recent ?? this.openBrowserWindow()
  }

  /**
   * A browser window when none is alive: the session's windows when a run that began on an app
   * window alone (`--app=`) has not opened them yet, else a new synced window.
   */
  private openBrowserWindow(): ZenWindow {
    if (this.startupWindowsPending) {
      const opened = this.openStartupWindows()
      if (opened[0]) return opened[0]
    }
    return this.createWindow({ kind: 'synced' })
  }

  /** User-facing "new window" (capability gated – Android has exactly one window). */
  openWindow(kind: WindowKind, from?: ZenWindow): ZenWindow | null {
    if (!this.state.capabilities.windows) {
      this.toast('Multiple windows are not available on this device.', 'info', from)
      return null
    }
    return this.createWindow({ kind, from })
  }

  /** "Open in New Window" / "Open in New Private Window": a window of `kind` showing `url`. */
  openUrlInWindow(url: string, kind: WindowKind, from?: ZenWindow): void {
    if (!this.state.capabilities.windows) {
      // One window only: the next best thing is a new tab.
      this.tabs.createTab({ url, active: true }, from)
      return
    }
    const win = this.createWindow({ kind, from, empty: true })
    this.tabs.createTab({ url, active: true }, win)
  }

  /**
   * The task manager (Shift+Esc, More Tools › Task Manager, the palette's row): its own window
   * on a host with windows, as Chrome's and Edge's task manager is a window of its own – one per
   * profile, brought to the front when it is open already ({@link openPageWindow}); the
   * `zen://tasks` page tab where it always was on a host with one window (the phone:
   * `capabilities.windows` is false there). The page typed into a tab still renders as the page.
   * Returns the window when one opened or came to the front, null for the tab.
   */
  openTaskManager(from?: ZenWindow): ZenWindow | null {
    if (!this.state.capabilities.windows) {
      this.pages.open('tasks', undefined, from)
      return null
    }
    return this.openPageWindow('tasks', from)
  }

  /**
   * A chrome page's utility window (`WindowChrome` `page`): one per page per profile, holding
   * the page as its one tab and no browser chrome. Open already: shown (out of the taskbar if it
   * was minimised) and focused, whatever window asked. Else an unsynced window with a local
   * space of its own and no starter tab, placed where the page's window last stood on this
   * device (`state.pageWindowsDevice`, kept by `rememberPageWindowBounds`) or – the first time –
   * centred over the window that asked at the host's default size, with the page tab created in
   * it. Not a browser window: `browserWindowFor` looks past it to its opener, it is never part
   * of the session, and it closes with the last browser window (`onWindowClosed`). Null for a
   * page this host has not got or would draw in a view (`PageService.openInWindow`).
   */
  openPageWindow(pageId: string, from?: ZenWindow): ZenWindow | null {
    const open = this.pageWindows.get(pageId)
    if (open?.alive && !open.isClosing) {
      open.host.show()
      open.host.focus()
      return open
    }
    const placement = this.state.pageWindowsDevice[pageId] ?? null
    const page = Object.prototype.hasOwnProperty.call(this.pages.pages, pageId)
      ? this.pages.pages[pageId]
      : undefined
    const win = this.createWindow({
      kind: 'unsynced',
      from: from?.alive ? from : undefined,
      chrome: 'page',
      bounds: placement?.bounds ?? null,
      displayId: placement?.displayId ?? null,
      // The frame reads the page's title from its first paint (the tab titles it the same way).
      title: page ? formatWindowTitle(page.title, false) : undefined,
      empty: true
    })
    if (this.pages.openInWindow(pageId, win) === null) {
      win.closeApproved = true
      win.host.close()
      return null
    }
    this.pageWindows.set(pageId, win)
    win.host.focus()
    return win
  }

  /** The page id a page window (`WindowChrome` `page`) holds; null for any other window. */
  pageWindowIdOf(win: ZenWindow): string | null {
    for (const [id, w] of this.pageWindows) if (w === win) return id
    return null
  }

  /**
   * A page window moved or was resized (`ZenWindow.onBoundsChanged`): where it stands is kept
   * with the device, so it comes back there – the normal bounds (a maximised window keeps the
   * ones it goes back to) and the display they lie on.
   */
  rememberPageWindowBounds(win: ZenWindow, bounds: Rect | null, displayId: number | null): void {
    const id = this.pageWindowIdOf(win)
    if (!id || !bounds) return
    const kept = this.state.pageWindowsDevice[id]
    if (
      kept &&
      kept.displayId === displayId &&
      kept.bounds.x === bounds.x &&
      kept.bounds.y === bounds.y &&
      kept.bounds.width === bounds.width &&
      kept.bounds.height === bounds.height
    )
      return
    this.state.pageWindowsDevice[id] = { bounds: { ...bounds }, displayId }
    this.state.commit()
  }

  /**
   * The pages' utility windows go with the last browser window – the task manager is the
   * browser's, and a utility window left alone would keep the app up with nothing to manage
   * (Chrome's closes with its browser). Each closes at once: one chrome page, nothing to ask.
   */
  private closePageWindows(): void {
    for (const win of this.pageWindows.values()) {
      if (!win.alive || win.isClosing) continue
      win.closeApproved = true
      win.host.close()
    }
  }

  /**
   * Duplicate Window (session-19): a second window like `win` – its kind, its space, its compact
   * state – cascaded from it, `win` itself untouched. A synced window's tabs are the model's,
   * shared by every synced window: the duplicate shows the same space with the same tab
   * selected, and the held-tab rule decides which window holds each page. A blank or private
   * window's tabs are its own: the duplicate gets copies – the addresses in their order, pinned
   * as the originals are, the same tab selected – as fresh loads on demand, not the pages' state
   * (a private page's state stays in its window). Toolbar-only popups and app windows have no
   * tab strip to duplicate, and a host with one window nothing to duplicate into: null.
   */
  duplicateWindow(win: ZenWindow): ZenWindow | null {
    if (!this.state.capabilities.windows || win.chrome !== 'full') return null
    const source = win.activeSpace()
    const selected = win.selectedTabIn(source)
    const dup = this.createWindow({ kind: win.kind, from: win, empty: true })
    if (!win.localSpace) {
      if (selected) dup.select(dup.activeSpace(), selected)
      this.state.commit()
      return dup
    }
    const m = this.state.model
    const copies: Tab[] = []
    let selectedCopy: Tab | undefined
    for (const id of source.tabIds) {
      const tab = m.tabs[id]
      if (!tab) continue
      const copy = this.tabs.createTab(
        { url: tab.url, pinned: tab.pinned, active: false, load: false },
        dup
      )
      copies.push(copy)
      if (id === selected) selectedCopy = copy
    }
    const shown = selectedCopy ?? copies[0]
    if (shown) this.tabs.activateTab(shown.id, dup)
    else this.openFreshTab(dup)
    return dup
  }

  /**
   * A web app in a standalone window of its own – `zenium --app=<url>`, what an installed app's
   * launcher runs (MW-23, Chrome's app window): no browser chrome, the app's name and icon on the
   * frame, one page that stays inside the app's scope (a navigation out of it opens in a browser
   * tab, `TabManager.onWillNavigate`). The record lends its name, icon, id and remembered bounds:
   * the one `appId` names (the core's own launches – `WebAppService.launch`, a share, the move
   * into the window at install), else the one a launcher's `--app=<url>` is of
   * (`WebAppService.appForLaunch`: the shortcut made for exactly `url`, else the installed app
   * whose scope holds it). A shortcut has no scope, so its window is bounded as the window of a
   * URL no app claims is, by the URL's origin; a URL no app claims opens under its host's name
   * with its origin as the scope. Hosts with one window open the URL as a tab instead. Returns
   * the window, or null when the URL cannot be a page.
   */
  openAppWindow(
    url: string,
    opts: { from?: ZenWindow; post?: ImagePost; appId?: string } = {}
  ): ZenWindow | null {
    if (!/^https?:\/\//i.test(url)) return null
    if (!this.state.capabilities.windows) {
      this.openExternalUrl(url)
      return null
    }
    const record =
      opts.appId === undefined
        ? this.webApps.appForLaunch(url)
        : this.webApps.pinnedById(opts.appId)
    const origin = new URL(url).origin + '/'
    const app: AppWindowInfo = record
      ? {
          name: record.name,
          icon: record.icon ?? null,
          scope: isShortcutRecord(record) ? origin : record.scope,
          appId: record.id,
          startUrl: record.startUrl
        }
      : {
          name: displayHost(url) || url,
          icon: null,
          scope: origin,
          appId: null,
          startUrl: url
        }
    const win = this.createWindow({
      kind: 'unsynced',
      from: opts.from,
      chrome: 'app',
      app,
      bounds: record?.bounds ?? null,
      empty: true
    })
    // A share handed to the app (MW-63) may arrive as a POST: the body rides the first load.
    this.tabs.createTab({ url, active: true, post: opts.post }, win)
    return win
  }

  /**
   * The `display-mode` a page reports (`shared/displayMode`): Chrome's answer for the window
   * holding its live page – `fullscreen` while that window is, `standalone` in an app window,
   * `browser` elsewhere. `browser` for a tab with no page or window yet.
   */
  displayModeFor(tabId: string): DisplayMode {
    const win = this.tabs.ownerOf(tabId) ?? this.tabs.windowsShowing(tabId)[0]
    if (!win?.alive) return 'browser'
    return displayModeFor(win.windowState(), tabId)
  }

  /**
   * A window's pages may answer a different `display-mode` now (it went fullscreen or came back,
   * a page entered or left element fullscreen, a page arrived from another window): tell them,
   * so a page's `matchMedia('(display-mode: …)')` listeners hear the change as they would in Chrome.
   */
  pushDisplayMode(win: ZenWindow): void {
    for (const [tabId, view] of this.tabs.viewsOwnedBy(win))
      view.postToPage?.({ type: 'display-mode', mode: this.displayModeFor(tabId) })
  }

  /**
   * The browser window a page asked for from `win` opens in: `win` itself with the full chrome;
   * from a toolbar-only popup or an app window (one page, no tab strip) the browser window it was
   * opened from, else the browser window used last, else a new one. Chrome opens a popup's
   * chrome://settings and an app window's out-of-scope links in the browser the same way.
   */
  browserWindowFor(win: ZenWindow): ZenWindow {
    if (win.chrome === 'full') return win
    for (let w = win.opener; w; w = w.opener) if (w.alive && w.chrome === 'full') return w
    const full = this.allWindows().filter((w) => w.chrome === 'full' && !w.isClosing)
    const recent = full.sort((a, b) => b.lastFocusedAt - a.lastFocusedAt)[0]
    if (recent) return recent
    if (!this.state.capabilities.windows) return win
    // A private popup keeps its pages private; anything else goes to the browser proper – the
    // session's windows when an app launched on its own (`--app=`) has not opened them yet.
    if (win.isPrivate) return this.createWindow({ kind: 'private', from: win, empty: true })
    return this.openBrowserWindow()
  }

  createWindow(opts: {
    kind: WindowKind
    from?: ZenWindow
    persisted?: PersistedWindow
    /** Toolbar-only chrome for a page's sized popup (default: the full sidebar chrome). */
    chrome?: WindowChrome
    /**
     * Where to place the window: where a popup asked to be, or where a reopened window was; full
     * windows without bounds cascade from `from`.
     */
    bounds?: Rect | null
    /** The display `bounds` were saved on (a page window coming back where it stood), if known. */
    displayId?: number | null
    /**
     * The title the frame carries from its first paint, when the caller knows it (a page
     * window's page title); default: the product's, until the first tab titles the window.
     */
    title?: string
    /**
     * Start without the starter tab – blank / private windows' empty tab, the fresh tab a synced
     * window opens when its space has none (`ensureFirstTab`): the caller adds the tabs, or
     * adopts a page right away.
     */
    empty?: boolean
    /** The web app of a standalone window (`chrome` `app`): name, icon and scope. */
    app?: AppWindowInfo | null
  }): ZenWindow {
    const m = this.state.model
    const id = opts.persisted?.id ?? newId('window')
    const from = opts.from
    let localSpace: Space | null = null
    let activeSpaceId: string
    if (opts.kind === 'synced') {
      const fromSpace = from && !from.localSpace ? from.activeSpaceId : undefined
      activeSpaceId = opts.persisted?.activeSpaceId ?? fromSpace ?? m.activeSpaceId
      if (!getSpace(m, activeSpaceId)) activeSpaceId = activeSpace(m).id
    } else {
      // Zen: a blank window inherits the container (and look) of the space it was opened from.
      const origin = from && !from.localSpace ? from.activeSpace() : activeSpace(m)
      const isPrivate = opts.kind === 'private'
      localSpace = createLocalSpace(
        id,
        isPrivate ? 'Private' : 'Blank Window',
        isPrivate ? '🕶️' : '',
        isPrivate ? PRIVATE_CONTAINER_ID : origin.containerId,
        isPrivate ? PRIVATE_THEME : origin.theme
      )
      m.localSpaces[localSpace.id] = localSpace
      activeSpaceId = localSpace.id
    }
    const chrome = opts.chrome ?? 'full'
    const app = chrome === 'app' ? (opts.app ?? null) : null
    const win = new ZenWindow(this, {
      id,
      kind: opts.kind,
      chrome,
      material: this.state.capabilities.windowMaterial
        ? this.state.settings.windowMaterial
        : 'none',
      bounds: opts.persisted?.bounds ?? opts.bounds ?? null,
      displayId: opts.persisted?.displayId ?? opts.displayId ?? null,
      maximized: opts.persisted?.maximized ?? false,
      activeSpaceId,
      lastUserSpaceId: opts.persisted?.lastUserSpaceId ?? from?.lastUserSpaceId ?? null,
      selection: opts.persisted?.selection ?? {},
      // Toolbar-only popups and app windows have no sidebar or toolbar to hide.
      compact:
        chrome !== 'full'
          ? false
          : (opts.persisted?.compact ??
            from?.compactEnabled ??
            this.state.settings.compactMode.enabled),
      localSpace,
      cascadeFrom: opts.bounds ? undefined : from,
      opener: from,
      app,
      name: opts.persisted?.name ?? null
    })
    this.windows.set(id, win)
    const theme = resolveTheme(win.activeSpace().theme, this.darkScheme())
    win.host = this.platform.windows.create(win, {
      bounds: win.initialBounds,
      displayId: win.initialDisplayId,
      maximized: win.initialMaximized,
      cascadeFrom: win.cascadeFrom,
      // The title the frame carries until its first tab titles it: the same formatter's, so a
      // private window reads "Zenium (Private)" from its first frame, as its title bar will.
      title: opts.title ?? formatWindowTitle(null, win.isPrivate, app?.name),
      chrome,
      material: win.material,
      backgroundColor: rgbToHex(theme.averageColor),
      captionColors: captionColors(theme),
      app
    })
    this.governor.watchWindow(win)
    if (localSpace && !opts.empty) {
      // Blank / private windows start with an empty tab (the new tab page when it is on) and
      // the URL bar open over it once the chrome is up.
      const url = this.newTab.homeUrl() ?? BLANK_URL
      const tab = this.tabs.createTab({ url, active: true, load: false }, win)
      win.select(localSpace, tab.id)
      this.urlbarOnReady.set(win.id, { tabId: tab.id, url })
    } else if (!localSpace && !opts.empty) {
      // A synced window into a space with nothing in it (New Window, the first browser window
      // of a run that began on an app window) comes up with a tab all the same, as Chrome's do.
      this.ensureFirstTab(win)
    }
    this.state.commit()
    return win
  }

  /** Native caption buttons follow the theme of the space each window shows. */
  private syncCaptionColors(): void {
    const dark = this.darkScheme()
    for (const win of this.allWindows()) {
      if (!win.host.setCaptionColors) continue
      win.host.setCaptionColors(captionColors(resolveTheme(win.activeSpace().theme, dark)))
    }
  }

  /** Whether the chrome renders dark: the Appearance setting, or the OS scheme when it follows it. */
  darkScheme(): boolean {
    const scheme = this.state.settings.colorScheme
    if (scheme === 'system') return this.state.systemDark ?? false
    return scheme === 'dark'
  }

  /** The chrome of `win` finished loading for the first time. */
  onChromeReady(win: ZenWindow): void {
    if (this.state.settings.onboardingDone && !this.session.holdsPages())
      this.tabs.claimVisible(win)
    const armed = this.urlbarOnReady.get(win.id)
    if (armed !== undefined) {
      this.urlbarOnReady.delete(win.id)
      setTimeout(() => {
        if (!win.alive) return
        // The fresh tab's announcement is the fresh tab's alone: only while it is still the tab
        // in front and still on the page it was made on. A URL the launch carried into it
        // (`openLaunchUrls`), or a page opened beside it before the chrome was ready, is the
        // content, and nothing opens over it (W8-F14 – the bar used to open over the launched
        // page, bound to no tab).
        const tab = this.tabs.activeTabFor(win)
        if (!tab || tab.id !== armed.tabId) return
        const fresh = isEmptyTabUrl(armed.url) ? isEmptyTabUrl(tab.url) : tab.url === armed.url
        if (fresh) this.revealFreshTab(tab, win)
      }, 150)
    }
    this.newTab.onChromeReady(win)
    // Whatever loading the profile changed under the user is said once, in the first window.
    const notices = this.state.migrationNotices.splice(0)
    if (notices.length)
      setTimeout(() => notices.forEach((message) => this.toast(message, 'info', win)), 600)
  }

  onWindowFocused(win: ZenWindow): void {
    if (this.state.settings.onboardingDone && !this.session.holdsPages())
      this.tabs.claimVisible(win)
    this.defaultBrowser.onForeground()
  }

  /**
   * `win` comes up on a fresh empty tab with the URL bar open – how a session that starts over
   * begins ("restore previous session" off, or the last session's pages declined after a crash).
   */
  openFreshTab(win: ZenWindow): void {
    // As for Ctrl+T (`openNewTab`): an enabled extension's new-tab override wins (Chrome).
    const override = win.isPrivate ? null : this.extensions.newTabUrl()
    const url = override ?? this.newTab.homeUrl() ?? BLANK_URL
    const tab = this.tabs.createTab({ url, active: true, load: false }, win)
    if (!win.chromeReady) {
      this.urlbarOnReady.set(win.id, { tabId: tab.id, url })
      return
    }
    setTimeout(() => {
      if (!win.alive) return
      this.revealFreshTab(tab, win)
    }, 150)
  }

  /**
   * The chrome's part of a fresh tab: the new tab page's own announcement when it is on and the
   * tab is on it (its search box takes focus), the URL bar in new-tab mode over anything else.
   */
  private revealFreshTab(tab: Tab, win: ZenWindow): void {
    if (this.newTab.enabled && isEmptyTabUrl(tab.url))
      this.emit('newtab.opened', { tabId: tab.id }, win)
    else this.emit('urlbar.toggle', { mode: 'new-tab' }, win)
  }

  /**
   * Chrome's rule at a window's creation: a normal window never comes up without a tab. `win`
   * was just made – at startup, by New Window, as the first browser window of a run that began
   * on an app window – showing a space with no tab of its own the window can show (a first boot,
   * a restored window whose space lost its tabs), so it gets one fresh tab (`openFreshTab`: the
   * new tab page, or an enabled extension's override). A window whose space has tabs is left as
   * restored, and so is the empty space the user makes later by closing a space's last tab (Zen's
   * "This space is empty" – a matter of design, not of this rule). Windows without a tab strip
   * (a page's sized popup, a web app's window) are their caller's to fill.
   *
   * A host without the new tab page (the phone: `newTabPage` off) is left as it was: its fresh
   * tab would be the blank page, which its chrome draws itself and never places as a page view –
   * the boot's READY, armed on the active tab, would wait for a placement that never comes and
   * the splash would hold to the host's watchdog. Its window comes up with no tab, the chrome's
   * own empty surface in the content area and the first run ending in the omnibox
   * (`onboarding.complete` → `openNewTab`), exactly as before this rule.
   *
   * An empty agents' space is never seeded (W7-F3): a window standing on one – left there by a
   * foreground agent session whose tabs closed – goes back to the user's space first
   * (`leaveEmptyAgentSpace`), and the fresh tab, when that space has none either, opens there.
   */
  ensureFirstTab(win: ZenWindow): void {
    if (!win.alive || win.chrome !== 'full') return
    if (!this.state.capabilities.newTabPage) return
    if (this.tabs.activeTabFor(win) || this.hasOwnTab(win)) return
    if (this.leaveEmptyAgentSpace(win) && (this.tabs.activeTabFor(win) || this.hasOwnTab(win)))
      return
    this.openFreshTab(win)
  }

  /** The window's active space has a tab of its own the window can show. */
  private hasOwnTab(win: ZenWindow): boolean {
    const m = this.state.model
    return win.activeSpace().tabIds.some((id) => {
      const tab = m.tabs[id]
      return tab !== undefined && tabVisibleIn(tab, win.id)
    })
  }

  /**
   * The user's space for a window standing on an agents' one: the last user space it was on
   * (`ZenWindow.lastUserSpaceId`, recorded when it moved onto the agent's space) while that
   * exists and is still a user's, else the first space that is not an agent's; null when every
   * space is an agent's. Local (blank / private window) spaces are never in question.
   */
  userSpaceFor(win: ZenWindow): Space | null {
    const m = this.state.model
    const user = (s: Space | undefined): s is Space =>
      s !== undefined && !s.windowId && !this.agents.isAgentSpace(s.id)
    const last = m.spaces.find((s) => s.id === win.lastUserSpaceId)
    if (user(last)) return last
    return m.spaces.find((s) => user(s)) ?? null
  }

  /**
   * W7-F3: an empty agent-owned space (`AgentService.isAgentSpace`) never stays the window's
   * active space – when an agent session's end empties the space it had the user's window on
   * (`onSessionReleased` with an `end` or `close`; never a `park`, which is no end and may
   * resume), and when a window is restored onto one (`ensureFirstTab`;
   * `ProfileState.ensureValid` already moved a remembered window), the window returns to the
   * last user space it was on (`userSpaceFor`). True when the window moved. Nothing moves while
   * the browser quits – the agents' `stop` releases every session on the way out, and the
   * session's windows are being remembered as they stand – or once the host is gone.
   */
  leaveEmptyAgentSpace(win: ZenWindow): boolean {
    if (this.quitting || this.hostGone || !win.alive || win.localSpace) return false
    const space = win.activeSpace()
    if (space.tabIds.length > 0 || !this.agents.isAgentSpace(space.id)) return false
    const home = this.userSpaceFor(win)
    if (!home || home.id === space.id) return false
    this.tabs.switchSpace(home.id, win)
    return true
  }

  /** Every window standing on an empty agents' space goes back to the user's (`leaveEmptyAgentSpace`). */
  private leaveEmptyAgentSpaces(): void {
    for (const win of this.allWindows()) this.leaveEmptyAgentSpace(win)
  }

  onWindowClosing(win: ZenWindow): void {
    this.windowPrompts.cancelForWindow(win)
    this.quitHold.onWindowClosing(win)
    this.tabs.releaseWindow(win, this.quitting)
  }

  /**
   * The host is going away under the running browser – Android's Activity destroyed for a
   * relaunch or a configuration change – while the process, and this core with it, live on for
   * a moment. Not a quit: nothing is asked, nothing is stopped, and above all nothing is written
   * from here on. The host flushed the profile at `pause`; the core booting in the host that
   * follows reads it, and a write that this core still had in it would land over that read with
   * a state the teardown itself made (a tab closed because its view went with the host). So the
   * tabs learn that their views die with the host, not with their pages, and the state freezes.
   * Idempotent.
   */
  onHostTeardown(): void {
    if (this.hostGone) return
    this.hostGone = true
    this.tabs.onHostTeardown()
    this.state.freeze()
  }

  // ---------------------------------------------------------------------------
  // Closing windows and quitting, the way the user asks for it
  // ---------------------------------------------------------------------------

  /**
   * Close a window as the user asked (Ctrl+Shift+W, the caption button, the menu): first the
   * warning about its tabs (when more than one closes and the setting is on), then every page
   * whose `beforeunload` objects gets to ask "Leave site?", one after the other. The window
   * closes once everything agreed; resolves true then. Hosts route their native close request
   * here and close for real only once `win.closeApproved` is set.
   */
  async requestWindowClose(win: ZenWindow): Promise<boolean> {
    if (!win.alive || win.isClosing) return false
    if (win.closeApproved || this.quitting) {
      win.closeApproved = true
      win.host.close()
      return true
    }
    let check = this.closeChecks.get(win.id)
    if (!check) {
      check = this.confirmWindowClose(win).finally(() => this.closeChecks.delete(win.id))
      this.closeChecks.set(win.id, check)
    }
    if (!(await check) || !win.alive) return false
    win.closeApproved = true
    win.host.close()
    return true
  }

  /**
   * Close every private window (the private window's app menu and the macOS Window menu,
   * profiles-25), which ends the private session with the last of them. Each closes as the
   * user's own close would – its tab-count warning, its downloads, its pages' `beforeunload` –
   * the other windows first and the asking one last, so what was asked from stays in view
   * until the rest have gone; a refusal along the way keeps the rest open. Resolves true once
   * every one closed.
   */
  async closePrivateWindows(from?: ZenWindow): Promise<boolean> {
    const targets = this.allWindows().filter((w) => w.isPrivate)
    const ordered = [...targets.filter((w) => w !== from), ...targets.filter((w) => w === from)]
    for (const win of ordered) {
      if (!win.alive || win.isClosing) continue
      if (!(await this.requestWindowClose(win))) return false
    }
    return true
  }

  private async confirmWindowClose(win: ZenWindow): Promise<boolean> {
    const count = this.tabs.closingTabCount(win)
    const warnTabs = this.state.settings.warnOnCloseWindow && count > 1
    const downloads = this.downloadsEndedByClosing(win)
    if (warnTabs || downloads) {
      const asked = await this.windowPrompts.ask(win, 'close-tabs', warnTabs ? count : 0, downloads)
      if (!asked) return false
    }
    if (this.quitting) return true
    return this.confirmUnloadAll(this.tabs.viewsClosingWith(win), [win])
  }

  /**
   * The downloads in progress that closing `win` would end (downloads-35, Chrome's "Download is
   * in progress" on the last window): every one when it is the last window and closing it quits
   * (every desktop but macOS, where the app stays up without a window), the private ones when it
   * is the last private window (the private session ends with it, and its transfers with the
   * session). Null when none would.
   */
  private downloadsEndedByClosing(win: ZenWindow): WindowPromptDownloads | null {
    // A page window (the task manager) closes with the last browser window: it keeps nothing up.
    const others = this.allWindows().filter((w) => w !== win && w.chrome !== 'page')
    if (others.length === 0 && this.state.platform !== 'darwin') return this.downloadsEndedByQuit()
    if (win.isPrivate && !others.some((w) => w.isPrivate)) {
      const count = this.downloads.activeCount({ private: true })
      return count > 0 ? { count, end: 'private-window' } : null
    }
    return null
  }

  /**
   * The downloads in progress that quitting would end – every one that is running: the private
   * ones for good, the others parked as interrupted by `shutdown` to be resumed next launch.
   */
  private downloadsEndedByQuit(): WindowPromptDownloads | null {
    const count = this.downloads.activeCount()
    return count > 0 ? { count, end: 'quit' } : null
  }

  /**
   * Quit as the user asked (Ctrl+Q, the app menu, the Dock): the warning about the open tabs
   * (the window setting applies – closing the last window is quitting), then every objecting
   * page's "Leave site?". The app quits once everything agreed. Hosts route their own quit
   * requests here and quit for real only once `quitting` is set (`shutdown`). A quit the user
   * confirmed by holding the chord (`QuitHoldService`, `held`) skips the tab-count question –
   * the hold was the confirmation (design language v2 §10.5) – and keeps the rest.
   *
   * A request that is not the hold's while the chord's press is in progress – a hold running,
   * or one that fired whose keys are still down – is refused: the chord that arms the hold is
   * left unconsumed so its release can be seen (`KeyboardHandler`), and on macOS Chromium hands
   * an unconsumed ⌘Q and each of its repeats on to the menu bar, whose Quit role asks to quit at
   * once – that request is the chord's own, and the hold decides it (a fired hold already has
   * its own request in flight; a repeat's must not ask the questions again once it is refused).
   */
  async requestQuit(from?: ZenWindow, { held = false }: { held?: boolean } = {}): Promise<boolean> {
    if (this.quitting) return true
    if (!held && this.quitHold.engaged) return false
    if (!(await this.prepareQuit(from, held))) return false
    // Every request that waited on the same check quits once.
    if (this.quitting) return true
    this.shutdown()
    await this.settled()
    this.platform.app.quit()
    return true
  }

  /**
   * The quit's checks without the quit: the open-tabs warning, every page's "Leave site?",
   * then the clear-on-exit – true once everything agreed, false on the first "Cancel" or
   * "Stay". `requestQuit`'s first half, and on its own what a restart that is a quit (an
   * in-place update, `UpdateService.install`) runs before the host swaps the installation and
   * ends the process itself.
   */
  async prepareQuit(from?: ZenWindow, held = false): Promise<boolean> {
    if (this.quitting) return true
    if (!this.quitCheck) {
      // Clear browsing data on exit once the quit is agreed, with a budget: what does not
      // finish in time is owed to the next launch (`SiteDataService.runOnExit` writes the
      // marker first). Part of the check, so a second request during the run waits for it
      // rather than asking again; ahead of `shutdown`, so what the run clears from the core's
      // own stores goes into the profile's final write.
      this.quitCheck = this.confirmQuit(from, held)
        .then(async (agreed) => {
          if (agreed) await this.siteData.runOnExit()
          return agreed
        })
        .finally(() => {
          this.quitCheck = null
        })
    }
    return this.quitCheck
  }

  /** Whether a document of the profile is still being written (`settled` waits for it). */
  get writing(): boolean {
    return JsonStore.busy
  }

  /**
   * Resolves once the profile's final writes have landed – `shutdown` wrote synchronously, but a
   * debounced write that had already started lands after it and is followed by a repeat of the
   * final document (`JsonStore.flushSync`); the process must not go away before that repeat has.
   * Bounded, so a stalled disk cannot keep the app from quitting.
   */
  settled(): Promise<void> {
    return new Promise((resolve) => {
      const timer = setTimeout(resolve, QUIT_SETTLE_TIMEOUT_MS)
      void JsonStore.idle().then(() => {
        clearTimeout(timer)
        resolve()
      })
    })
  }

  private async confirmQuit(from?: ZenWindow, held = false): Promise<boolean> {
    const windows = this.allWindows()
    if (windows.length === 0) return true
    const win = from?.alive ? from : this.focusedWindow()
    const count = this.tabs.openTabCount()
    const warnTabs = !held && this.state.settings.warnOnCloseWindow && count > 1
    // The downloads a quit ends are asked about in the same prompt as the tabs (downloads-35).
    const downloads = this.downloadsEndedByQuit()
    if (warnTabs || downloads) {
      if (!(await this.windowPrompts.ask(win, 'quit', warnTabs ? count : 0, downloads)))
        return false
    }
    if (this.quitting) return true
    const tabIds = windows.flatMap((w) => [...this.tabs.viewsOwnedBy(w).keys()])
    return this.confirmUnloadAll(tabIds, windows)
  }

  /**
   * Whether every page of `tabIds` may be unloaded: each one that objects asks "Leave site?" in
   * turn (Chrome's order). The first "Stay" ends it – the pages that went by then stay unloaded
   * in their tabs, and the ones on screen come back.
   */
  private async confirmUnloadAll(tabIds: string[], windows: ZenWindow[]): Promise<boolean> {
    for (const tabId of tabIds) {
      if (this.quitting) return true
      if (await this.tabs.confirmUnload(tabId, true)) continue
      for (const win of windows) if (win.alive) this.tabs.claimVisible(win)
      return false
    }
    return true
  }

  onWindowClosed(win: ZenWindow): void {
    this.windows.delete(win.id)
    this.tabDrag.onWindowClosed(win)
    this.fullscreen.onWindowClosed(win)
    this.mediaSession.onWindowClosed(win)
    this.newTab.onWindowClosed(win)
    this.webApps.onWindowClosed(win)
    for (const w of this.allWindows()) w.selection.delete(win.localSpace?.id ?? '')
    if (win.isPrivate) this.endPrivateSessionIfOver()
    const pageId = this.pageWindowIdOf(win)
    if (pageId) this.pageWindows.delete(pageId)
    // The last browser window went (a popup or an app window may stay: they are the pages'
    // own): the pages' utility windows go with it, and the app ends as it did without them – on
    // Windows and Linux. On macOS the app lives on without windows, and a task manager standing
    // alone is a state the platform has (Chrome's stays too): it is left up.
    else if (
      win.chrome === 'full' &&
      !this.quitting &&
      this.state.platform !== 'darwin' &&
      !this.allWindows().some((w) => w.chrome === 'full' && !w.isClosing)
    )
      this.closePageWindows()
    if (this.allWindows().length === 0) {
      this.governor.stop()
      this.newTab.destroyAll()
      this.tabs.destroyAll()
      this.platform.app.lastWindowClosed()
      return
    }
    if (!this.quitting) this.state.commit()
  }

  /** A private tab closed (hosts with `capabilities.privateTabs`). */
  onPrivateTabClosed(): void {
    this.endPrivateSessionIfOver()
    this.syncPrivateSession()
  }

  /**
   * A private tab opened or closed: the host's presence for the session (Android's "Close all
   * private tabs" notification) follows the count.
   */
  syncPrivateSession(): void {
    this.platform.privateSession?.setOpenTabs(this.tabs.privateTabs().length)
  }

  /**
   * The private session ends – private transfers stop, the engine's private partition is wiped –
   * once no private window and no private tab is left.
   */
  private endPrivateSessionIfOver(): void {
    if (this.allWindows().some((w) => w.isPrivate)) return
    if (this.tabs.privateTabs().length > 0) return
    this.downloads.endPrivateSession()
    // Certificates proceeded past in private windows are forgotten with the session, as in Chrome,
    // and so are the permission prompts answered in them.
    this.security.certificateExceptions.forgetContainer(PRIVATE_CONTAINER_ID)
    this.permissions.forgetContainer(PRIVATE_CONTAINER_ID)
    void this.platform.sessions.clearPrivate()
  }

  /** Something (dock, launcher, intent) asked for a window while none is open. */
  ensureWindow(): ZenWindow {
    if (this.allWindows().length === 0) this.governor.start()
    return this.focusedWindow()
  }

  /**
   * A browser window for a page from outside (the command line, another app's link): the
   * focused one, or the browser window behind a focused popup or app window – never the app
   * window itself, whose one page is the app's.
   */
  ensureBrowserWindow(): ZenWindow {
    return this.browserWindowFor(this.ensureWindow())
  }

  /**
   * A navigation that turned into a download leaves its tab without a committed document (and
   * without a renderer to route shortcuts through). Like Chrome, close such a tab when it was
   * opened only for the download; otherwise just make sure the keyboard keeps working.
   */
  onDownloadStarted(sourceTabId: string | null): void {
    const win = sourceTabId ? this.tabs.windowFor(sourceTabId) : this.focusedWindow()
    // A PDF the tab navigated to opens in the tab's own viewer once it is down
    // (`PdfViewerService`): as in Chrome Android the tab stays for it, and no Downloads surface
    // comes over the page – the sheet would take the fingers meant for the viewer.
    if (sourceTabId && this.pdf.expects(sourceTabId)) return
    // Firefox shows the downloads panel whenever a download begins; the desktop chrome decides
    // from `download.changed` instead (Chrome-style button, or the bubble when
    // `Settings.downloads.openPanelOnStart` asks for it). A single-window host (Android) keeps
    // the sheet where Downloads is a sheet – the phone layout; a tablet, whose Downloads is a
    // page tab as the desktop's, gets nothing over the page (Chrome opens no tab for a
    // download). Let any tab switch paint first so the sheet can dim a snapshot of the page
    // behind it. A sheet already up stays up with the new row on top (`reveal`: the chrome
    // toggles only a repeat request of the user's).
    if (!this.state.capabilities.windows && !this.pages.opensPageAsTab('downloads', win)) {
      setTimeout(
        () => this.pages.open('downloads', undefined, win, undefined, { reveal: true }),
        200
      )
    }
    const tab = this.tabs.tab(sourceTabId)
    const view = sourceTabId ? this.tabs.view(sourceTabId) : undefined
    if (!tab || !view) return
    // What the tab keeps: nothing when no document ever committed (a link's new tab that went
    // straight to the download), and nothing of the user's when it is the blank page a new tab
    // holds until an address is typed into it – the address typed there turned into this
    // download, and the tab would stay behind titled with the download's host over an empty
    // page (BUG-030 / downloads-01). Chrome's rule for both: a tab opened for the download alone
    // closes; one with a past keeps it.
    const kept = view.getURL()
    if (view.hasDocument() && !isBlankTabUrl(kept)) {
      // The document stays, the new tab page's included (Chrome keeps that tab too). The typed
      // address never became the tab's: its row and address bar go back to the document.
      if (kept && tab.url !== kept) {
        tab.url = kept
        tab.title = view.getTitle() || titleForUrl(kept)
        this.state.commit()
      }
      return
    }
    if (!tab.pinned && !tab.essential && !view.canGoBack()) {
      this.tabs.closeTab(tab.id)
    } else {
      win.focusChrome()
    }
  }

  /**
   * Bring the browser up. `windows: false` leaves the session's browser windows unopened – a run
   * that begins with `--app=<url>` shows the app's window alone, as Chrome does, and opens the
   * browser proper the first time something asks for a browser window. `restoreLastSession`
   * (the desktop's `--restore-last-session`) brings the last session back on this launch
   * whatever "Restore previous session" says, as the switch overrides Chrome's startup setting.
   */
  start(options: { windows?: boolean; restoreLastSession?: boolean } = {}): void {
    this.restoreLastSessionForced = options.restoreLastSession === true
    if (this.state.settings.pinnedResetOnStartup) {
      for (const tab of Object.values(this.state.model.tabs)) {
        if ((tab.pinned || tab.essential) && tab.pinnedUrl) tab.url = tab.pinnedUrl
      }
    }
    this.state.subscribe(() => {
      for (const win of this.allWindows()) {
        win.send('state', this.state.snapshot(win))
        win.updateTitle()
      }
      this.syncCaptionColors()
      // A sync merge writes the appearance without `updateSettings`: the pages follow it too.
      this.setThemeSource(this.state.settings.colorScheme)
      // The table is rebuilt (a new array) when the preset or the overrides change, from
      // Settings or from another device: hosts with their own copy get it then.
      if (this.state.shortcuts !== this.syncedShortcuts) this.syncShortcuts()
      // The menu bar (macOS) reflects the front window and the model: enabled states, the
      // compact mode check, recently closed entries, the bookmarks bar.
      this.menus.scheduleApplicationMenu()
      // Open new tab pages follow the model (shortcuts, most visited, theme) live.
      this.newTab.push()
      // The left pane's link rule follows the splits (a swap, a pane joining or leaving).
      this.tabs.syncSplitLinkFlags()
    })
    // An extension taking or releasing a privacy setting (`chrome.privacy`) changes the effective
    // policy without a settings change: the service that pushes a document to the hosts re-reads.
    // The services that read at the decision (credentials, autofill, suggestions) need no push.
    this.state.onExtensionControlsChange(() => this.protection.onExtensionControlsChanged())
    // Rule sets load synchronously so the first page is protected.
    this.blocking.start()
    // After the blocking store is attached: HTTPS-only mode's set is persisted like the others.
    this.protection.start()
    // The load-path content rules reach the host before the first page view is made, so a
    // restored tab's first navigation already has its site's answers (PS-63, PS-64).
    this.contentRules.start()
    // A clear on exit the last close left owed runs now, off the boot path.
    this.siteData.start()
    // The pages' languages and fonts reach the host before the first page view is made, so the
    // restored tabs' first requests and layouts carry the settings (CT-41, CT-25).
    this.languages.start()
    this.pageFonts.start()
    this.platform.sessions.applyUserProxy?.(this.state.settings.proxy)
    // Unless the startup continues where the last session left off, its tabs are forgotten at
    // once, whether or not a window opens now (the New Tab page, or the startup pages, come up
    // in the one window kept – Settings › On startup).
    this.launchStartup = this.startupPlan()
    if (this.launchStartup.mode !== 'continue') this.state.forgetSession()
    if (options.windows === false) this.startupWindowsPending = true
    else this.openStartupWindows()
    // The host may have come up under another icon (a fresh install with a restored profile,
    // a launcher alias flipped back by an update); the persisted choice wins.
    this.platform.app.setAppIcon?.(this.state.settings.appIcon)
    this.governor.start()
    // The archive's first pass is armed for later, off the boot path (TAB-20).
    this.inactiveTabs.start()
    // The unused-sites permissions sweep's first run likewise (PS-41); then daily.
    this.unusedPermissions.start()
    this.liveFolders.start()
    void this.extensions.start()
    this.sync.start()
    this.linkedBrowsers.start()
    this.agents.start()
    this.updates.start()
    this.passwords.start()
    this.autofill.start()
    this.defaultBrowser.start()
    this.connectivity.start()
    this.translate.start()
    this.spellcheck.start()
    this.syncShortcuts()
    this.pageControls.push()
    this.state.commit()
  }

  /**
   * The session's browser windows, as Settings › On startup says (`startupPlan`): "Continue
   * where you left off" restores every synced window (and the space each one was in); the other
   * two choices keep one window, which starts on the New Tab page or on the startup pages. Either
   * way no window comes up without a tab (`ensureFirstTab`): a first boot, or a restored window
   * whose space has no tabs, opens on the new tab page, as Chrome never presents a normal window
   * with none (the extensions that read `tabs.query({ active: true })[0]` at their first breath
   * count on it). Returns the windows opened.
   */
  private openStartupWindows(): ZenWindow[] {
    this.startupWindowsPending = false
    const startup = this.launchStartup ?? this.startupPlan()
    const restoreSession = startup.mode === 'continue'
    const restore =
      restoreSession && this.state.capabilities.windows
        ? this.state.restoredWindows
        : this.state.restoredWindows.slice(0, 1)
    const opened: ZenWindow[] = []
    // `empty`: the first tab is this function's – after the crash handling below has had its
    // say, so a run that "never" restores its pages starts on the one fresh tab, not two.
    if (restore.length === 0) opened.push(this.createWindow({ kind: 'synced', empty: true }))
    for (const persisted of restore)
      opened.push(this.createWindow({ kind: 'synced', persisted, empty: true }))
    if (startup.mode === 'pages') {
      this.openStartupPages(opened[0], startup.pages)
    } else if (!restoreSession) {
      this.openFreshTab(opened[0])
    } else if (this.state.uncleanExit && this.state.platform !== 'android') {
      // The last run crashed (or was killed): its pages are offered, not loaded. Android ends
      // most runs by killing the process – that is its normal exit, and the pages just come back.
      this.session.onUncleanStart()
    }
    for (const win of opened) this.ensureFirstTab(win)
    return opened
  }

  /**
   * `win` comes up on the startup pages ("Open a specific page or set of pages", or an enabled
   * extension's `startup_pages`): one tab per page in the list's order after any pinned tabs the
   * profile kept, the first active and loading, the rest loading behind it under the governor's
   * concurrency, as Chrome's `StartupBrowserCreator` opens them. Each tab is placed after the one
   * before it, so the order holds whatever the new-tab position setting says.
   */
  private openStartupPages(win: ZenWindow, pages: readonly string[]): void {
    let previous: Tab | null = null
    for (const url of pages) {
      previous = this.tabs.createTab(
        { url, active: previous === null, afterTabId: previous?.id, joinGroup: false },
        win
      )
    }
  }

  /**
   * What this launch opens on (`effectiveStartup`): the launch's `--restore-last-session` over
   * everything, as Chrome's switch overrides the startup setting; else an enabled extension's
   * `startup_pages` over the user's own choice, when the host lets extensions hold it. A host
   * without windows (the phone) knows two boots alone, the last session back or one fresh tab:
   * `pages` reads as `continue` there – the boot a 0.4.x "Restore previous session" on gave it.
   */
  startupPlan(): EffectiveStartup {
    if (this.restoreLastSessionForced) return { mode: 'continue', pages: [], control: null }
    const windows = this.state.capabilities.windows
    const override = windows ? (this.extensions.startupPagesOverride?.() ?? null) : null
    const plan = effectiveStartup(this.state.settings, override)
    if (plan.mode === 'pages' && !windows) return { mode: 'continue', pages: [], control: null }
    return plan
  }

  // ---------------------------------------------------------------------------
  // Helpers used across services
  // ---------------------------------------------------------------------------

  emit<K extends EventName>(
    name: K,
    payload: Events[K],
    win: ZenWindow = this.focusedWindow()
  ): void {
    // Events that open chrome UI need keyboard focus in the chrome, not in the page.
    if (FOCUS_CHROME_EVENTS.has(name)) win.focusChrome()
    win.send(name, payload)
  }

  /**
   * A toast in `win`'s chrome (the focused window's without one); `action`, when given, is its
   * one trailing action – the command the chrome runs on the pick (§9.33's action clock), and
   * `duration` its clock in ms where the kind's default is not the rule's (§9.33's 8 s for an
   * Undo). A toast without either is sent as it always was.
   */
  toast(
    message: string,
    kind: 'info' | 'error' = 'info',
    win?: ZenWindow,
    action?: ToastAction,
    duration?: number
  ): void {
    this.emit(
      'toast',
      {
        message,
        kind,
        ...(action ? { action } : {}),
        ...(duration !== undefined ? { duration } : {})
      },
      win
    )
  }

  /**
   * The user asked for a new tab (Ctrl+T, the sidebar button, the menus). As in Chrome, an
   * extension the user opted in that holds the `chrome_url_overrides.newtab` override wins: its
   * page opens as the tab (never in private windows, which extensions do not run in). Otherwise
   * the new tab page opens (`zen://newtab`, preloaded) with the URL bar over it – or, with the
   * page turned off, the URL bar alone in new-tab mode.
   */
  openNewTab(win: ZenWindow = this.focusedWindow()): void {
    const url = win.isPrivate ? null : this.extensions.newTabUrl()
    if (url) {
      this.tabs.createTab({ url, active: true }, win)
      return
    }
    this.newTab.open(win)
  }

  /**
   * The Home button (TB-15: the phone bar's optional item, the app menu's icon-row glyph): the
   * tab goes to the homepage (`NewTabService.homepageUrl`) – the user's page, or the new tab
   * page at rest, Chrome's Home showing it without the keyboard (the page's own field is the
   * way in). Nothing runs with the homepage off, where no Home button is drawn. The desktop's
   * Home (`nav.home`: Alt+Home, the menu bar, the toolbar's button) reads the same setting
   * through `NewTabService.homeDestination`, where `off` reads as the new tab page (settings-32).
   */
  goHome(tabId: string, win: ZenWindow): void {
    const url = this.newTab.homepageUrl()
    const tab = this.tabs.tab(tabId)
    if (!url || !tab) return
    this.emit('urlbar.close', undefined, win)
    if (tab.url === url && isEmptyTabUrl(url)) return
    this.tabs.navigate(tabId, url)
  }

  /**
   * Settings › Privacy and Security › Lock private tabs when you leave Zenium (INC-05 / SET-17):
   * the switch, device-local (`state.privateDevice`, never synced, the `newTabDevice` write
   * shape: replaced whole, sanitised). The lock itself is the phone host's and stays in memory;
   * the host reads the switch off the state it is sent.
   */
  private setPrivateLockOnLeave(enabled: boolean): void {
    const { state } = this
    state.privateDevice = sanitizePrivateDevice({ ...state.privateDevice, lockOnLeave: enabled })
    state.commit()
  }

  /**
   * Host-side listeners for the engine's `download.changed` (the desktop shell's taskbar
   * progress and completion notifications); windows get the same event over IPC.
   */
  onDownloadChange(listener: DownloadChangeListener): () => void {
    this.downloadListeners.add(listener)
    return () => this.downloadListeners.delete(listener)
  }

  /** Download events go to every window; private downloads only to private windows. */
  private emitDownload<K extends 'download.changed' | 'download.danger'>(
    name: K,
    payload: Events[K],
    isPrivate: boolean
  ): void {
    for (const win of this.allWindows()) {
      if (isPrivate && !win.isPrivate) continue
      win.send(name, payload)
    }
  }

  /** A page's DOM is ready: inject its Boost and check whether Reader View applies. */
  onPageReady(tabId: string): void {
    this.boosts.apply(tabId)
    void this.reader.detect(tabId)
    this.readAloud.onPageReady(tabId)
    this.translate.onPageReady(tabId)
    this.autofill.onPageReady(tabId)
  }

  onNavigated(tabId: string, inPage = false): void {
    const tab = this.tabs.tab(tabId)
    if (tab) {
      // A new document answers for itself at its dom-ready (`onPageReady` → `reader.detect`);
      // a move within the same document (`pushState`, a hash) keeps the answer, as Chrome keeps
      // a page's distillability across same-document navigations.
      if (!inPage) tab.readerable = false
      this.webApps.onNavigated(tabId, tab.url, inPage)
      this.webNotifications.onNavigated(tabId, tab.url, inPage)
    }
    // An action popup goes when the page under it navigates; a tab no window shows navigating
    // behind it leaves it open, as Chrome's does (Read Aloud's popup opens its player in a
    // background tab and reads the page through it; the popup closing dropped the reading).
    if (!inPage && this.tabs.windowsShowing(tabId).length > 0) this.extensions.closePopup()
    this.translate.onNavigated(tabId)
    this.autofill.onNavigated(tabId)
    this.fullscreen.onNavigated(tabId)
    this.geolocation.onNavigated(tabId, inPage)
    this.readAloud.onNavigated(tabId, inPage)
    this.selectionMenu.onNavigated(tabId, inPage)
    if (!inPage) {
      this.screenCapture.cancelForTab(tabId)
      this.shares.cancelForTab(tabId)
    }
  }

  /**
   * The media list (`UIState.media`): every audible tab, plus – on hosts whose page script
   * reports the Media Session – what its controls show. The session for the OS controls is
   * pushed to the host alongside; a closed tab drops out of both.
   */
  updateMedia(): void {
    const media: MediaState[] = this.mediaSession.refresh()
    const before = JSON.stringify(this.state.media)
    this.state.media = media
    if (before !== JSON.stringify(media)) this.state.commitVolatile()
  }

  /** Zen: compact mode is per window; the last toggle is remembered for the next start. */
  toggleCompactMode(win: ZenWindow): void {
    win.compactEnabled = !win.compactEnabled
    win.compactSidebarPersistent = false
    win.compactSidebarRevealed = false
    this.state.settings.compactMode.enabled = win.compactEnabled
    this.state.commit()
  }

  setCompactMode(win: ZenWindow, enabled: boolean): void {
    win.compactEnabled = enabled
    if (!enabled) {
      win.compactSidebarPersistent = false
      win.compactSidebarRevealed = false
    }
    this.state.settings.compactMode.enabled = enabled
    this.state.commit()
  }

  toggleCompactSidebarPersistent(win: ZenWindow): void {
    if (!win.compactEnabled) {
      win.compactEnabled = true
      win.compactSidebarPersistent = true
      this.state.settings.compactMode.enabled = true
    } else {
      win.compactSidebarPersistent = !win.compactSidebarPersistent
    }
    win.compactSidebarRevealed = win.compactSidebarPersistent
    this.state.commit()
  }

  toggleFullscreen(win: ZenWindow): void {
    win.host.setFullScreen(!win.host.isFullScreen())
  }

  /** Ctrl+D without a star dialog: add to the default folder, or remove every copy again. */
  toggleBookmark(tabId: string, win: ZenWindow = this.tabs.windowFor(tabId)): void {
    const tab = this.tabs.tab(tabId)
    if (!tab || !this.bookmarkable(tab.url)) return
    if (this.bookmarks.has(tab.url)) {
      this.deleteBookmarks(
        this.bookmarks.findByUrl(tab.url).map((n) => n.id),
        win
      )
      return
    }
    const node = this.bookmarks.create({
      title: tab.customTitle ?? tab.title,
      url: tab.url,
      favicon: bookmarkFaviconOf(tab, this.tabs.isPrivate(tab))
    })
    if (node) this.toast(`Bookmark added to ${this.bookmarks.pathLabel(node.id)}`, 'info', win)
  }

  /**
   * What the star and Ctrl+D take: a site, and an internal page whose registry entry keeps the
   * star (`pill.showStar` – Chrome bookmarks chrome://settings); no other `zen://` document.
   */
  bookmarkable(url: string): boolean {
    return !url.startsWith('zen://') || this.pages.pageAt(url)?.pill.showStar === true
  }

  /**
   * The star: bookmark the page into the default folder when it is not bookmarked yet, then let
   * the star dialog rename, refile or remove it. A second press edits the existing bookmark
   * instead of adding another one.
   */
  starTab(tabId: string, win: ZenWindow = this.tabs.windowFor(tabId)): void {
    const tab = this.tabs.tab(tabId)
    if (!tab || !this.bookmarkable(tab.url)) return
    let node: BookmarkNode | null = this.bookmarks.findByUrl(tab.url)[0] ?? null
    const created = !node
    if (!node) {
      node = this.bookmarks.create({
        title: tab.customTitle ?? tab.title,
        url: tab.url,
        favicon: bookmarkFaviconOf(tab, this.tabs.isPrivate(tab))
      })
    }
    if (!node) return
    // The dialog reads the node from the window's state; a new node must get there first.
    const payload = { tabId, nodeId: node.id, created }
    this.state.afterBroadcast(() => this.emit('bookmark.star', payload, win))
  }

  /**
   * "Bookmark all tabs": Chrome asks for the new folder's name and place first. The dialog comes
   * back through `createBookmarksFromTabs`. The window's current space, or the given tabs.
   */
  bookmarkTabs(win: ZenWindow, tabIds?: readonly string[]): void {
    const space = win.activeSpace()
    const list = tabIds
      ? tabIds.map((id) => this.tabs.tab(id)).filter((t): t is Tab => Boolean(t))
      : orderedTabsForSpace(
          this.state.model,
          space,
          this.state.settings.containerSpecificEssentials,
          win.id
        )
    const pages = list.filter((t) => t.url && !t.url.startsWith('zen://'))
    if (pages.length === 0) {
      this.toast('There are no pages to bookmark.', 'info', win)
      return
    }
    // A whole space is offered under the space's name alone – its icon is its picture, not a
    // character of the name or a leading glyph in the field (§9.12, pr-386 gate 1); picked tabs
    // count.
    const defaultTitle = tabIds ? `${pages.length} tabs` : space.name
    this.emit('bookmark.allTabs', { tabIds: pages.map((t) => t.id), defaultTitle }, win)
  }

  /**
   * One new folder with a bookmark per page among `tabIds`, in tab order, and a toast saying so
   * – unless `quiet`, for a caller that toasts the result itself (the phone overview's Bookmark
   * all adds Open to its); with no page to file the toast is the core's either way, since
   * nothing came back for the caller to report.
   */
  createBookmarksFromTabs(
    tabIds: readonly string[],
    title: string,
    parentId: string,
    win: ZenWindow,
    quiet = false
  ): BookmarkNode | null {
    const list = tabIds.map((id) => this.tabs.tab(id)).filter((t): t is Tab => Boolean(t))
    const folder = this.bookmarks.bookmarkTabs(
      list,
      title.trim() || `${list.length} tabs`,
      parentId
    )
    if (!folder) {
      this.toast('There are no pages to bookmark.', 'info', win)
      return null
    }
    if (quiet) return folder
    const count = this.bookmarks.getChildren(folder.id).length
    this.toast(
      `Bookmarked ${count} ${count === 1 ? 'tab' : 'tabs'} in “${folder.title}”`,
      'info',
      win
    )
    return folder
  }

  /** Ctrl+Shift+B, the bar's own menu, the app menu: show the bar for good or hide it for good. */
  toggleBookmarksBar(win: ZenWindow): void {
    const tab = this.tabs.activeTabFor(win)
    const mode = toggledBookmarksBarMode(this.state.settings.bookmarksBar, tab?.url ?? null)
    this.setBookmarksBarMode(mode, win)
  }

  setBookmarksBarMode(mode: Settings['bookmarksBar'], win: ZenWindow): void {
    this.updateSettings({ bookmarksBar: mode }, win)
  }

  /**
   * Cut or copy bookmarks: the app's clipboard takes the nodes, the host clipboard the pages'
   * addresses as text (Chrome), one per line, so they paste into any text field.
   */
  clipBookmarks(ids: readonly string[], mode: 'cut' | 'copy'): void {
    if (mode === 'cut') this.bookmarks.cut(ids)
    else this.bookmarks.copy(ids)
    const urls = ids
      .map((id) => this.bookmarks.get(id))
      .filter((n): n is BookmarkNode => n?.type === 'url' && Boolean(n.url))
      .map((n) => n.url ?? '')
    if (urls.length) this.platform.clipboard.writeText(urls.join('\n'))
  }

  /** The bar folder menu's "Sort by name": folders first, then bookmarks, A to Z, in one move. */
  sortBookmarkFolder(folderId: string): boolean {
    const order = sortedByNameOrder(this.bookmarks.tree, folderId)
    return order ? this.bookmarkUndo.move(order, folderId, 0) : false
  }

  /**
   * Delete bookmarks and folders as the user asked (the manager, the bar, the star dialog's
   * Remove, Ctrl+D or a tab row's Remove Bookmark on a bookmarked page): undoable, and the window
   * hears of it for the toast whose Undo brings them back (bookmarks-31) – unless `quiet`, for a
   * caller whose own undo UI already spoke (the phone panels' deferred deletes); the delete is
   * on the undo stack all the same.
   */
  deleteBookmarks(ids: readonly string[], win: ZenWindow, quiet = false): void {
    const removal = this.bookmarkUndo.remove(ids)
    if (removal && !quiet) this.emit('bookmark.deleted', removal, win)
  }

  /**
   * Take back the newest bookmark edit, or the one `token` names: every window hears which, so
   * the toast of a delete undone from the manager (or another window) goes down with it.
   */
  undoBookmarkEdit(token?: number): BookmarkUndone | null {
    const undone = this.bookmarkUndo.undo(token)
    if (undone) {
      const word = { token: undone.token, kind: undone.kind }
      for (const w of this.allWindows()) w.send('bookmark.undone', word)
    }
    return undone
  }

  /**
   * Do the newest undone bookmark edit again (the bar menu's Redo, the manager's Ctrl+Shift+Z /
   * Ctrl+Y; context-menus-109). A delete done again is a delete: the window that asked gets its
   * toast with Undo, as for the first one.
   */
  redoBookmarkEdit(win: ZenWindow): BookmarkUndone | null {
    const redone = this.bookmarkUndo.redo()
    if (!redone) return null
    if (redone.removal) this.emit('bookmark.deleted', redone.removal, win)
    const { kind, token, ids, parentId } = redone
    return { kind, token, ids, parentId }
  }

  /** Open the bookmarks below the given nodes in a new window (private when asked). */
  async openBookmarksInWindow(
    ids: readonly string[],
    isPrivate: boolean,
    win: ZenWindow
  ): Promise<void> {
    const urls = await this.bookmarkUrlsToOpen(ids, win)
    if (urls.length === 0) return
    const target = this.openWindow(isPrivate ? 'private' : 'synced', win)
    if (!target) return
    urls.forEach((url, i) => this.tabs.createTab({ url, active: i === 0 }, target))
  }

  /**
   * The pages below the given nodes, each once; 15 or more ask first (Chrome's
   * `OPEN_ALL_PROMPT_AT`), and only pages that do open count as used. The desktop asks with its
   * §9.23 confirmation over the window (`WindowPrompts`, as "Close N tabs?" is asked); the
   * phone and the tablet keep the host's own dialog.
   */
  private async bookmarkUrlsToOpen(ids: readonly string[], win: ZenWindow): Promise<string[]> {
    const seen = new Set<string>()
    const nodes: BookmarkNode[] = []
    for (const id of ids) {
      for (const node of this.bookmarks.tree.urlsUnder(id)) {
        if (!node.url || seen.has(node.id)) continue
        seen.add(node.id)
        nodes.push(node)
      }
    }
    const prompt = openAllPrompt(nodes.length)
    if (prompt) {
      const agreed =
        win.formFactor === 'desktop'
          ? await this.windowPrompts.ask(win, 'open-bookmarks', nodes.length)
          : await this.platform.dialogs.confirm(prompt, win)
      if (!agreed) return []
    }
    nodes.forEach((node) => this.bookmarks.touch(node.id))
    return nodes.map((node) => node.url ?? '')
  }

  /** Open a bookmark in the given tab (or a new one) and remember that it was used. */
  openBookmark(
    id: string,
    newTab: boolean,
    tabId: string | null,
    win: ZenWindow,
    background = false
  ): void {
    const node = this.bookmarks.get(id)
    if (!node || node.type !== 'url' || !node.url) return
    this.bookmarks.touch(id)
    // Same path as a typed URL so space routing applies; `background` is the new tab behind.
    this.submitUrlbar(node.url, newTab || background, tabId, background, win)
  }

  // ---------------------------------------------------------------------------
  // Reading list (W6-1)
  // ---------------------------------------------------------------------------

  /**
   * Save the tab's page for later (the star's menu, the tab's menu, the app menu's row, the
   * command bar's Add to Reading List): the page's title and favicon as the tab has them (no
   * favicon from a private tab, as a bookmark takes none), with a toast as Bookmark This Page
   * gives one. A page already in the list is marked unread again and comes to the top. Null
   * for a tab without a page the list holds (`zen://`, a blank tab).
   */
  addTabToReadingList(
    tabId: string,
    win: ZenWindow = this.tabs.windowFor(tabId)
  ): ReadingListEntry | null {
    const tab = this.tabs.tab(tabId)
    if (!tab || !this.readingList.canAdd(tab.url)) return null
    return this.saveToReadingList(
      tab.url,
      tab.customTitle ?? tab.title,
      bookmarkFaviconOf(tab, this.tabs.isPrivate(tab)),
      win
    )
  }

  /**
   * Save a link for later (the page menu's Add Link to Reading List): the link's address under
   * its text, or its host when the link has none; no favicon – the page was never loaded, so
   * the list's row resolves one from the favicon cache by address, as a closed page's row does.
   * Null for a link the list does not hold (a file, a mail link).
   */
  addLinkToReadingList(url: string, text: string, win: ZenWindow): ReadingListEntry | null {
    if (!this.readingList.canAdd(url)) return null
    return this.saveToReadingList(url, text.trim() || displayHost(url) || url, null, win)
  }

  /**
   * Every save goes through here: the entry, then the one toast – the user cannot see the list
   * from a menu, so each add says what it did the same way, whichever menu it came from.
   */
  private saveToReadingList(
    url: string,
    title: string,
    favicon: string | null,
    win: ZenWindow
  ): ReadingListEntry | null {
    const entry = this.readingList.add(url, title, favicon)
    if (entry) this.toast('Added to reading list', 'info', win)
    return entry
  }

  /**
   * The tab's page out of the list (the star's Remove from Reading List row, the tab row's and
   * the app menu's Remove Tab from Reading List): the toast is the add's other half, since from
   * a menu the user cannot see the entry go. The page's own rows say nothing – the row leaves
   * in view.
   */
  removeTabFromReadingList(tabId: string, win: ZenWindow = this.tabs.windowFor(tabId)): boolean {
    const tab = this.tabs.tab(tabId)
    const removed = tab ? this.readingList.removeUrl(tab.url) : false
    if (removed) this.toast('Removed from reading list', 'info', win)
    return removed
  }

  /**
   * Open an entry's page and mark it read. A tab of this window that already shows the page is
   * brought forward instead of a second copy (Firefox's `switchToTabHavingURI`); otherwise the
   * page loads in `tabId` – the window's active tab when null, as a bookmark opens – or, with
   * `newTab`, in a new tab, behind this one with `background` (§10.1's middle click). The entry
   * is read the moment it is opened, whether the page shows now or loads behind: Chrome marks
   * it on the open too.
   */
  openReadingEntry(
    id: string,
    tabId: string | null,
    win: ZenWindow,
    opts: { newTab?: boolean; background?: boolean } = {}
  ): void {
    const entry = this.readingList.get(id)
    if (!entry) return
    this.readingList.setRead(id, true)
    const shown = Object.values(this.state.model.tabs).find(
      (t) => t.url === entry.url && tabVisibleIn(t, win.id) && !this.tabs.isPrivate(t)
    )
    if (shown && !opts.background) {
      this.tabs.activateTab(shown.id, win, { userSwitch: true })
      return
    }
    this.submitUrlbar(
      entry.url,
      Boolean(opts.newTab || opts.background),
      tabId,
      Boolean(opts.background),
      win
    )
  }

  /**
   * A row of the mac History menu's "Recently Visited" block (history-12): the page loads in
   * `win`'s current tab, as Chrome's rows do, or in a new tab when the window has none. Not a
   * typed navigation – the omnibox's typed counts are the URL bar's alone.
   */
  openRecentlyVisited(url: string, win: ZenWindow): void {
    const active = this.tabs.activeTabFor(win)
    if (active) this.tabs.navigate(active.id, url, { transition: 'link' })
    else this.tabs.createTab({ url, active: true }, win)
  }

  /** Open every bookmark below the given nodes in new tabs (the first one becomes active). */
  async openBookmarks(ids: readonly string[], win: ZenWindow): Promise<void> {
    const urls = await this.bookmarkUrlsToOpen(ids, win)
    urls.forEach((url, i) => this.tabs.createTab({ url, active: i === 0 }, win))
  }

  /**
   * Chrome's "Open all in new tab group" (bookmarks-41): the bookmark folder's pages open as
   * the tabs of a new tab folder named after it, in the window's space (a private window's own
   * space: a private group there, as any folder its tabs make), wearing the next free colour as
   * every new group. The folder model has no saved-or-plain choice to make at birth – a folder
   * is open while it holds live regular tabs and becomes a saved one, its pages kept, when the
   * last of them closes (`saveFolderOnLastClose`) – so this makes an open folder that lives on
   * like any other. The name is given, so no editor opens (unlike "Add tab to new group"); the
   * threshold's question is asked before anything is made, and a "no" makes no folder.
   */
  async openBookmarksInFolder(id: string, win: ZenWindow): Promise<void> {
    const node = this.bookmarks.get(id)
    if (!node || node.type !== 'folder') return
    const urls = await this.bookmarkUrlsToOpen([id], win)
    if (urls.length === 0) return
    // A blank or private window's own space when it has one, as `createTab` places its tabs.
    const space = win.activeSpace()
    const folder = createFolder(
      this.state.model,
      space.id,
      node.title || newFolderName(win.formFactor),
      '📁',
      nextFolderColor(this.state.model, space.id)
    )
    urls.forEach((url, i) =>
      this.tabs.createTab({ url, active: i === 0, spaceId: space.id, folderId: folder.id }, win)
    )
    this.state.commit()
  }

  /**
   * Bookmarks > Import Bookmarks and Settings… (Chrome's `chrome://settings/importData`): the
   * chrome opens Settings on its Import category with the import dialog up (ID-23). The
   * Netscape-file import of the bookmark manager's own menu stays `importBookmarks`.
   */
  openImportDialog(win: ZenWindow): void {
    this.emit('import.open', undefined, win)
  }

  /**
   * The macOS menu bar's "Warn Before Quitting (⌘Q)" (Chrome's checkbox, session-08): while it
   * is set the quit chord asks to be held – "Hold ⌘Q to Quit" – and quits once it was
   * (`QuitHoldService`); off, the chord quits at once. Its own setting, apart from the tab-count
   * warning `warnOnCloseWindow` governs (a window with several tabs closing; a quit from the menu
   * or the Dock). Set with no window needed: the menu bar stands with every window closed.
   */
  setWarnBeforeQuitting(on: boolean): void {
    if (this.state.settings.warnBeforeQuitting === on) return
    this.state.settings.warnBeforeQuitting = on
    this.state.commit()
  }

  async importBookmarks(win: ZenWindow): Promise<BookmarkImportResult | null> {
    const files = await this.platform.dialogs.pickTextFiles(
      { title: 'Import bookmarks', extensions: ['html', 'htm'] },
      win
    )
    // The picker was opened from the chrome and took its focus; without it back, the next
    // click-opened popup menu on Linux is dropped by the host until something else refocuses.
    win.focusChrome()
    let total: BookmarkImportResult | null = null
    for (const file of files) {
      const result = this.bookmarks.importHtml(file.text)
      if (!result) continue
      total = total
        ? {
            bookmarks: total.bookmarks + result.bookmarks,
            folders: total.folders + result.folders,
            folderId: result.folderId
          }
        : result
    }
    if (files.length && !total) {
      this.toast('No bookmarks were found in that file.', 'error', win)
    } else if (total) {
      const n = total.bookmarks
      this.toast(`Imported ${n} ${n === 1 ? 'bookmark' : 'bookmarks'}`, 'info', win)
    }
    return total
  }

  /**
   * Bookmarks as a Netscape HTML file, which every browser imports. With `withTabs` the file also
   * carries a "Zenium spaces" folder – a folder per space with its pinned tabs, folders and open
   * tabs, and the essentials – so a move to another browser takes the sidebar along as bookmarks.
   */
  async exportBookmarks(win: ZenWindow, withTabs = false): Promise<boolean> {
    const stamp = new Date().toISOString().slice(0, 10)
    const extra = withTabs ? [spacesExportFolder(this.state.model)] : undefined
    const saved = await this.platform.dialogs.saveTextFile(
      {
        title: withTabs ? 'Export bookmarks and Spaces' : 'Export bookmarks',
        defaultName: `zenium_${withTabs ? 'bookmarks_and_spaces' : 'bookmarks'}_${stamp}.html`,
        extensions: ['html'],
        mimeType: 'text/html',
        text: this.bookmarks.exportHtml(`Zenium ${this.state.version}`, extra)
      },
      win
    )
    win.focusChrome()
    if (saved)
      this.toast(withTabs ? 'Bookmarks and Spaces exported' : 'Bookmarks exported', 'info', win)
    return saved
  }

  newTabAfter(tabId: string, win: ZenWindow = this.tabs.windowFor(tabId)): void {
    const tab = this.tabs.tab(tabId)
    if (!tab) return
    const created = this.tabs.createTab(
      {
        url: this.newTab.homeUrl() ?? BLANK_URL,
        active: true,
        afterTabId: tabId,
        containerId: tab.containerId,
        pinned: tab.pinned,
        folderId: tab.folderId
      },
      win
    )
    if (this.newTab.enabled) {
      this.state.afterBroadcast(() => this.emit('newtab.opened', { tabId: created.id }, win))
    } else {
      this.emit('urlbar.toggle', { mode: 'edit', text: '' }, win)
    }
  }

  /**
   * A new folder – a tab group (tabs-13) – in the space, wearing the next free colour as
   * Chrome's new groups do unless the caller picked one. Unless `rename` is off (a folder made
   * by a gesture), the chrome then shows the folder's editor: the group editor bubble on
   * desktop, the inline rename on the phone.
   */
  createFolder(
    spaceId: string,
    name: string,
    icon: string,
    win?: ZenWindow,
    options: { color?: FolderColor; rename?: boolean } = {}
  ): Folder {
    const color = options.color ?? nextFolderColor(this.state.model, spaceId)
    const folder = createFolder(this.state.model, spaceId, name, icon, color)
    this.state.commit()
    if (options.rename !== false) this.editFolder(folder.id, win)
    return folder
  }

  /**
   * Show the folder's editor in the chrome (`folder.edit`), once the state that holds the folder
   * has gone out: the bubble hangs from the folder's header row and shows the folder's own name
   * and colour, so it must not arrive ahead of them.
   */
  private editFolder(folderId: string, win?: ZenWindow): void {
    this.state.afterBroadcast(() => this.emit('folder.edit', { folderId }, win))
  }

  /**
   * Chrome's "Add tab to new group": a new folder around the tab, its editor open. Named for the
   * host the window draws – the desktop's "New Folder", a touch host's "Group" (§6); with no
   * window, the desktop's.
   */
  newFolderWithTab(spaceId: string, tabId: string, win?: ZenWindow): void {
    const folder = createFolder(
      this.state.model,
      spaceId,
      newFolderName(win?.formFactor),
      '📁',
      nextFolderColor(this.state.model, spaceId)
    )
    this.tabs.moveToFolder(tabId, folder.id)
    this.state.commit()
    this.editFolder(folder.id, win)
  }

  /**
   * Chrome's "New tab in group" (tabs-13): a new tab at the end of the folder – after its last
   * member, in that member's container – active, with the new tab page (or the URL bar) as any
   * new tab. On a SAVED folder the folder opens first – its pages back as its tabs, as Open
   * Folder brings them – and the new tab joins behind them (open-then-add): the row takes a
   * tab without losing what the folder kept. Resolves with the tab's id.
   */
  newTabInFolder(folderId: string, win: ZenWindow = this.focusedWindow()): string {
    const folder = this.state.model.folders[folderId]
    if (!folder) throw new Error('Folder not found')
    this.tabs.restoreSavedFolder(folderId, win)
    // The group's members are its regular ones – the pages just brought back among them: a
    // private tab in it lends neither its place nor its container to a tab the group's menu
    // makes.
    const members = regularFolderTabs(this.state.model, folderId)
    const last = members[members.length - 1]
    const created = this.tabs.createTab(
      {
        url: this.newTab.homeUrl() ?? BLANK_URL,
        spaceId: folder.spaceId,
        active: true,
        afterTabId: last?.id,
        containerId: last?.containerId,
        folderId
      },
      win
    )
    if (folder.collapsed) this.updateFolder(folderId, { collapsed: false })
    if (this.newTab.enabled) {
      this.state.afterBroadcast(() => this.emit('newtab.opened', { tabId: created.id }, win))
    } else {
      this.emit('urlbar.toggle', { mode: 'edit', text: '' }, win)
    }
    return created.id
  }

  updateFolder(
    folderId: string,
    patch: Partial<Pick<Folder, 'name' | 'icon' | 'collapsed' | 'color'>>
  ): void {
    const folder = this.state.model.folders[folderId]
    if (!folder) return
    Object.assign(folder, patch)
    if (patch.name !== undefined && !patch.name.trim()) folder.name = 'Folder'
    this.state.commit()
  }

  deleteFolder(folderId: string, unpack: boolean): void {
    this.liveFolders.onFolderDeleted(folderId)
    const closed = deleteFolder(this.state.model, folderId, unpack)
    // A private tab in the group was none of its tabs on the surface that deletes it: it is
    // loose now (the model ungrouped it) and stays open, as the group's regular tabs close.
    for (const id of closed) {
      const tab = this.tabs.tab(id)
      if (tab && !this.tabs.isPrivate(tab)) this.tabs.closeTab(id, true)
    }
    this.state.commit()
  }

  /**
   * Chrome's "Close group" where groups are saved (TAB-16): the tabs close, the group stays as a
   * saved one with their pages (`Folder.savedTabs`), listed in the Tab groups pane until it is
   * opened again or deleted.
   */
  closeFolder(folderId: string, win: ZenWindow = this.focusedWindow()): void {
    this.tabs.closeFolderTabs(folderId, win)
  }

  /**
   * "Open" a saved group (TAB-16): its pages come back as tabs of the group, in the order they
   * were kept, at the end of the space's regular tabs – unloaded but for the first, which is
   * made active – and the group is expanded. An open group is expanded and its first member
   * activated instead. Resolves with the tab made active, or null with nothing to open.
   */
  openFolder(folderId: string, win: ZenWindow = this.focusedWindow()): string | null {
    const m = this.state.model
    const folder = m.folders[folderId]
    if (!folder) return null
    // The group's live members are its regular ones: a private tab in it is not what a regular
    // surface's row opens (`regularFolderTabs`).
    const live = regularFolderTabs(m, folderId)
    if (live.length > 0) {
      folder.collapsed = false
      folder.lastUsedAt = Date.now()
      this.tabs.activateTab(live[0].id, win)
      this.state.commit()
      return live[0].id
    }
    // The pages back as the group's tabs, at the end of the space's tabs as Chrome reopens a
    // saved group, in their order; the group unfolded and used now (`restoreSavedFolder`).
    const restored = this.tabs.restoreSavedFolder(folderId, win)
    if (restored.length === 0) return null
    this.tabs.activateTab(restored[0].id, win)
    this.state.commit()
    return restored[0].id
  }

  /** Delete a space without asking (sync applied a deletion made elsewhere). */
  removeSpace(spaceId: string): void {
    const m = this.state.model
    const space = getSpace(m, spaceId)
    if (!space || space.windowId || m.spaces.length <= 1) return
    for (const id of [...space.tabIds]) this.tabs.closeTab(id, true)
    for (const folder of Object.values(m.folders))
      if (folder.spaceId === spaceId) {
        this.liveFolders.onFolderDeleted(folder.id)
        delete m.folders[folder.id]
      }
    const idx = m.spaces.indexOf(space)
    m.spaces.splice(idx, 1)
    const fallback = m.spaces[Math.max(0, idx - 1)].id
    if (m.activeSpaceId === spaceId) m.activeSpaceId = fallback
    for (const w of this.allWindows()) {
      w.selection.delete(spaceId)
      if (w.activeSpaceId === spaceId) this.tabs.switchSpace(fallback, w)
    }
  }

  reorderSpace(spaceId: string, index: number): void {
    reorderSpace(this.state.model, spaceId, index)
    this.state.commit()
  }

  unloadOtherSpaces(win: ZenWindow): void {
    for (const space of this.state.model.spaces) {
      if (space.id !== win.activeSpaceId) this.tabs.unloadSpace(space.id)
    }
  }

  async deleteSpace(spaceId: string, win: ZenWindow): Promise<void> {
    const m = this.state.model
    const space = getSpace(m, spaceId)
    if (!space || space.windowId || m.spaces.length <= 1) return
    const count = space.tabIds.length
    if (count > 0) {
      const ok = await this.platform.dialogs.confirm(
        {
          message: `Delete “${space.name}”?`,
          detail: `${count} tab${count === 1 ? '' : 's'} in this Space will be closed. Essentials are kept.`,
          okLabel: 'Delete Space',
          cancelLabel: 'Cancel',
          danger: true
        },
        win
      )
      if (!ok) return
      // The space may have gone away while the dialog was up.
      if (!getSpace(m, spaceId) || m.spaces.length <= 1) return
    }
    this.removeSpace(spaceId)
    this.state.commit()
  }

  /** Space Routing: pick the space configured for a URL's domain, if any. */
  routeSpaceFor(url: string): string | null {
    const routing = this.state.settings.spaceRouting
    try {
      const host = new URL(url).hostname.replace(/^www\./, '')
      for (const [domain, spaceId] of Object.entries(routing)) {
        if (host === domain || host.endsWith(`.${domain}`))
          return getSpace(this.state.model, spaceId) ? spaceId : null
      }
    } catch {
      return null
    }
    return null
  }

  /** Zen 1.21: "Add Route for Domain" – route a tab's domain to a space. */
  addRouteForTab(tabId: string, spaceId: string): void {
    const tab = this.tabs.tab(tabId)
    const space = getSpace(this.state.model, spaceId)
    if (!tab || !space || space.windowId) return
    const domain = getDomain(tab.url)
    if (!domain) return
    this.state.settings.spaceRouting = { ...this.state.settings.spaceRouting, [domain]: spaceId }
    this.state.commit()
    this.toast(`${domain} now opens in ${space.name}`, 'info', this.tabs.windowFor(tabId))
  }

  /**
   * Bring a tab in front of the user: its window comes forward and shows it (a page's
   * `window.focus()` with a gesture in hand – the click on one of its notifications – lands here,
   * as it does in Chrome).
   */
  revealTab(tabId: string): void {
    if (!this.tabs.tab(tabId)) return
    const win = this.tabs.windowFor(tabId)
    this.tabs.activateTab(tabId, win)
    win.host.show()
    win.host.focus()
  }

  /**
   * The URLs a launch carries into `win` – `zenium <url…>`, another app's link with Zenium as
   * the default browser, a dropped file (`src/main/index.ts` `openLaunch`). The first takes the
   * window's fresh empty tab when one stands in front ({@link freshTabIn}: the tab a blank or
   * private window starts with, the one `ensureFirstTab` gave a synced window into an empty
   * space, a new tab page the user has not left), whatever the window's kind – a launch with a
   * URL shows that page in the one tab and no new tab page beside it, as Chrome's does; the
   * rest open beside it (`openExternalUrl`). W8-F14: since W5-F2 the synced startup window got
   * its fresh tab from `ensureFirstTab` and the URL as a second tab, the bar armed for the
   * window then opening over the page. The visit is recorded as a link's, as `openExternalUrl`
   * records it, not as typed.
   */
  openLaunchUrls(urls: readonly string[], win: ZenWindow): void {
    const starter = this.freshTabIn(win)
    urls.forEach((url, index) => {
      if (index === 0 && starter) this.tabs.navigate(starter.id, url, { transition: 'link' })
      else this.openExternalUrl(url, win)
    })
  }

  /**
   * The window's active tab when it is a fresh empty one a launch URL may take: on the blank
   * page or the new tab page, never navigated (no back / forward entry, none kept for it in the
   * profile from the last session), and neither pinned nor an Essential – those are the user's
   * to keep, and a URL opens beside them.
   */
  freshTabIn(win: ZenWindow): Tab | null {
    const tab = this.tabs.activeTabFor(win)
    if (!tab || !isEmptyTabUrl(tab.url) || tab.pinned || tab.essential) return null
    if (tab.canGoBack || tab.canGoForward) return null
    // A tab the user is typing into is not empty, whatever its history says (W8-F15, Chrome's
    // rule): the URL bar holds a draft for it (`urlbar.input`), so a launch URL opens beside it
    // instead of taking the tab from under the draft. Chrome's omnibox carries its user input
    // per tab (`OmniboxEditModel::user_input_in_progress()`, kept across a tab switch by
    // `GetStateForTabSwitch`), and a URL handed to a running Chrome is appended as a new
    // foreground tab, never written over the active one (`startup_browser_creator_impl.cc`,
    // `BrowserOpenBehavior::USE_EXISTING` unless `--same-tab`).
    if (this.barInput.has(tab.id)) return null
    const stack = this.state.tabNavigation.get(tab.id)
    if (stack?.entries.some((entry) => !isEmptyTabUrl(entry.url))) return null
    return tab
  }

  /**
   * The renderer's word that the URL bar does or does not hold user input for a tab (W8-F15,
   * `urlbar.input`): a draft typed into a fresh new tab page's bar (or an edited address) makes
   * the tab non-empty for {@link freshTabIn}; the bar cleared, committed or closed frees it. In
   * memory for this window's moment; cleared on the tab's close (`forgetBarInput`).
   */
  setBarInput(tabId: string, active: boolean): void {
    if (active) this.barInput.add(tabId)
    else this.barInput.delete(tabId)
  }

  /** The tab is gone (`TabManager.closeTab`): drop its URL-bar-input record (W8-F15). */
  forgetBarInput(tabId: string): void {
    this.barInput.delete(tabId)
  }

  /** Whether the URL bar holds user input for `tabId` (W8-F15's per-tab signal). */
  hasBarInput(tabId: string): boolean {
    return this.barInput.has(tabId)
  }

  /**
   * Open a URL from outside the browser (command line, Android intent, share sheet, a page of
   * ours such as the release notes). `fromIntent` marks a tab another app sent (Android's view
   * and share intents): mobile system back at its first page returns to that app; it is not set
   * for URLs the browser opens on its own behalf.
   */
  openExternalUrl(
    url: string,
    win: ZenWindow = this.ensureWindow(),
    opts: { fromIntent?: boolean } = {}
  ): void {
    // A `zenium://settings/privacy` deep link opens (or reuses) the page's tab, no opener;
    // `fromIntent` travels with it, so back at its landing returns to the app that sent it.
    if (!this.pages.openUrl(url, win, null, { fromIntent: opts.fromIntent })) {
      const routed = win.localSpace ? null : this.routeSpaceFor(url)
      const tab = this.tabs.createTab(
        { url, active: true, spaceId: routed ?? undefined, fromIntent: Boolean(opts.fromIntent) },
        win
      )
      if (routed && routed !== win.activeSpaceId) this.tabs.switchSpace(routed, win, tab.id)
    }
    win.host.show()
    win.host.focus()
  }

  /**
   * The search engine in force: an installed extension's while one holds the default
   * (`chrome_settings_overrides`), else the one picked in Settings, else the first one.
   */
  defaultSearchEngine(): SearchEngine {
    return this.state.defaultSearchEngine()
  }

  /**
   * Zenium as a share target: what another app sent (`ACTION_SEND`, `ACTION_WEB_SEARCH`). A URL
   * opens in a tab, text is a search with the user's engine, an image opens as a page of its own
   * – directly, unless an installed web app declares a share target that takes the link or the
   * text (MW-63): then the chooser offers the direct route and those apps, and the share waits
   * on the pick. The chooser rides the window's snapshot (`UIState.shareChooser`), so a share
   * that starts the app cold – in before the chrome has drawn, let alone subscribed – finds its
   * chooser up as soon as the chrome is. Chrome for Android registers installed apps' targets
   * with the system share sheet as WebAPKs; a browser cannot, so the in-app chooser is the
   * route. An image is never offered to an app yet (no file share is served) and keeps its page.
   */
  openSharedIntent(intent: SharedIntent, win: ZenWindow = this.ensureWindow()): void {
    const route = routeSharedIntent(intent)
    // A share arriving while a chooser stands takes it over: the earlier share goes nowhere,
    // and its chooser leaves the snapshot – replaced by the newer share's, or by nothing when
    // that one goes directly.
    if (route.kind === 'url' || route.kind === 'search') {
      const kind = route.kind === 'url' ? 'url' : 'text'
      const apps = this.webApps.shareTargetsFor(kind)
      if (apps.length) {
        const requestId = newId('share')
        const chooser: ShareChooser = {
          requestId,
          kind,
          link:
            route.kind === 'url'
              ? {
                  url: route.url,
                  copied: linkCopyItem(route.url).confirmation,
                  title: chooserTitleForUrl(route.url, intent.subject),
                  favicon: this.history.siteFaviconFor(route.url),
                  thumbnail: null,
                  scheme: null
                }
              : null,
          text: route.kind === 'search' ? chooserTitleForText(route.query) : null,
          apps
        }
        this.setShareChooser({ requestId, route, intent, win, chooser })
        win.host.show()
        win.host.focus()
        return
      }
    }
    this.setShareChooser(null)
    this.routeShared(route, win)
  }

  /** The chooser `win`'s snapshot carries: the standing share's when it is this window's. */
  private shareChooserFor(win: ZenWindow): ShareChooser | null {
    const standing = this.shareChooser
    return standing && standing.win.id === win.id ? standing.chooser : null
  }

  /** Puts a chooser up or takes the standing one down; either way the windows' snapshots follow. */
  private setShareChooser(standing: Browser['shareChooser']): void {
    if (this.shareChooser === standing) return
    this.shareChooser = standing
    this.state.commitVolatile()
  }

  /**
   * The chooser's answer (MW-63): the house row runs the direct route the share would have
   * taken with no app installed; an app's row hands the share to its target. An answer to a
   * chooser no longer standing (a newer share took it over) is nothing.
   */
  pickShareChooser(requestId: string, appId: string | null): void {
    const standing = this.shareChooser
    if (!standing || standing.requestId !== requestId) return
    this.setShareChooser(null)
    if (appId === null) {
      this.routeShared(standing.route, standing.win)
      return
    }
    // An app uninstalled while the chooser stood is a pick of nothing, as the cancel is.
    const fields = sharedFields(standing.intent, standing.route)
    if (fields) this.webApps.launchShare(appId, fields, standing.win)
  }

  /** The chooser was dismissed: the share goes nowhere (no fallback route). */
  cancelShareChooser(requestId: string): void {
    if (this.shareChooser?.requestId === requestId) this.setShareChooser(null)
  }

  /** The direct routes: a tab for a link, the user's engine for text, a page for an image. */
  private routeShared(route: SharedRoute, win: ZenWindow): void {
    const sent = { fromIntent: true }
    switch (route.kind) {
      case 'url':
        this.openExternalUrl(route.url, win, sent)
        return
      case 'search':
        this.openExternalUrl(buildSearchUrl(this.defaultSearchEngine(), route.query), win, sent)
        return
      case 'image': {
        // The bytes stay in memory and the tab keeps a short address, not megabytes of data URL.
        const id = newId('image')
        this.sharedImages.set(id, route.dataUrl)
        this.openExternalUrl(`${IMAGE_URL_PREFIX}?id=${id}`, win, sent)
        return
      }
      case 'none':
        this.toast('Nothing to open in the shared content', 'info', win)
        win.host.show()
        win.host.focus()
    }
  }

  /** The image behind a `zen://image?id=…` page, or null once the app restarted. */
  sharedImage(id: string): string | null {
    return this.sharedImages.get(id) ?? null
  }

  /**
   * Put text on the clipboard and say so where the chrome is the one to say it (Android below
   * 13; see `copyConfirmation`). Desktop stays as it was: silent, or `desktopConfirmation` where
   * it always had a toast of its own.
   */
  copyText(
    text: string,
    confirmation: string,
    win?: ZenWindow,
    desktopConfirmation: string | null = null
  ): void {
    this.platform.clipboard.writeText(text)
    const toast = copyConfirmation(
      this.state.platform,
      this.state.capabilities,
      confirmation,
      desktopConfirmation
    )
    if (toast) this.toast(toast, 'info', win)
  }

  /**
   * Share through the system sheet; a host without one copies the link and says so, which is
   * what "share" can mean on a desktop without a share target.
   */
  async share(payload: SharePayload, win: ZenWindow = this.focusedWindow()): Promise<void> {
    const { shell } = this.platform
    if (this.state.capabilities.share && shell.share) {
      try {
        await shell.share(payload)
      } catch (error) {
        this.toast(`Could not share: ${(error as Error).message}`, 'error', win)
      }
      return
    }
    // A desktop has no share target of the OS's own: the chrome's sheet (copy, QR, email, the
    // system sheet on macOS) stands in for it – once the window's chrome has one up. Until then
    // "share" means what it always did on a desktop without a target: the link goes to the
    // clipboard, and the chrome says so.
    if (this.state.capabilities.shareSheet && surfaceMounted(win, 'share')) {
      this.shares.open(payload, win)
      return
    }
    const text = payload.url ?? payload.imageUrl ?? payload.text
    if (text) this.copyText(text, 'Link copied', win)
  }

  /**
   * Share a tab's page: its title and address, with its favicon as the preview. An internal
   * page shares its user-facing `zenium://` address – the deep link another app or device opens
   * it by; `zen://` never leaves `tab.url`. An extension's page shares its `chrome-extension://`
   * address, whichever form the tab carries (`presentedUrl`).
   */
  shareTab(tabId: string, win: ZenWindow = this.tabs.windowFor(tabId)): void {
    const tab = this.tabs.tab(tabId)
    if (!tab || !(isWebPageUrl(tab.url) || extensionPageOf(tab.url) || this.pages.isPageTab(tab))) {
      this.toast('This page cannot be shared', 'info', win)
      return
    }
    void this.share(
      {
        title: tab.customTitle ?? tab.title,
        url: presentedUrl(tab.url),
        tabId,
        favicon: tab.favicon ?? undefined
      },
      win
    )
  }

  /**
   * The browser's own row in the system share sheet (Android 14: Copy link, Screenshot, Print):
   * the host reports the tap once the sheet has closed; the tab the share started from does it.
   */
  onShareAction(action: ShareAction, win: ZenWindow): void {
    if (action.kind === 'copy') {
      this.copyText(action.url, 'Link copied', win)
      return
    }
    const tab = action.tabId ? this.tabs.tab(action.tabId) : undefined
    if (!tab) {
      this.toast('The page is no longer open', 'info', win)
      return
    }
    this.actions.run(action.kind === 'print' ? 'page.print' : 'page.screenshot', {
      sourceTabId: tab.id,
      win
    })
  }

  /**
   * Voice search (OMN-19): the host's recogniser starts once the microphone is granted. A host
   * without one – or one whose capability is off – answers `unavailable`, which the sheet toasts.
   */
  async startVoiceSearch(): Promise<VoiceStartOutcome> {
    const { voice } = this.platform
    if (!voice || !this.state.capabilities.voiceSearch) return 'unavailable'
    return voice.start()
  }

  /**
   * QR scanning (OMN-22): the host's camera opens once it is granted. A host without a back
   * camera – or one whose capability is off – answers `unavailable`, which the sheet toasts.
   */
  async startQrScan(): Promise<QrStartOutcome> {
    const { qrScan } = this.platform
    if (!qrScan || !this.state.capabilities.qrScan) return 'unavailable'
    return qrScan.start()
  }

  /** The system's screen for which links open in this app (Android's "Open by default"). */
  openAppLinkSettings(win: ZenWindow): void {
    const { shell } = this.platform
    if (this.state.capabilities.appLinkSettings && shell.openAppLinkSettings)
      shell.openAppLinkSettings()
    else this.toast('Link handling is set in the system settings on this device.', 'info', win)
  }

  /** The system's notification settings for this app (Android), where its channels are turned on and off. */
  openNotificationSettings(win: ZenWindow): void {
    const { shell } = this.platform
    if (shell.openNotificationSettings) shell.openNotificationSettings()
    else this.toast('Notifications are set in the system settings on this device.', 'info', win)
  }

  /** The system's Private DNS screen (Android), where a host without its own secure DNS sends the user. */
  openPrivateDnsSettings(win: ZenWindow): void {
    const { shell } = this.platform
    if (shell.openPrivateDnsSettings) shell.openPrivateDnsSettings()
    else this.toast('Secure DNS is set in the system settings on this device.', 'info', win)
  }

  /**
   * The app is going away for good (every check passed, or the system is shutting down): stop
   * the services, write the profile one last time – with the clean-exit marker – and freeze it.
   * Windows closing after this ask nothing and write nothing.
   */
  shutdown(): void {
    if (this.quitting) return
    this.quitting = true
    void this.agents.stop()
    this.updates.stop()
    this.downloads.shutdown()
    this.protection.stop()
    this.contentRules.stop()
    this.blocking.stop()
    this.inactiveTabs.stop()
    this.unusedPermissions.stop()
    this.background.stop()
    this.translate.stop()
    this.linkedBrowsers.stop()
    this.mediaSession.dispose()
    this.passwords.shutdown()
    // The pages on screen have scrolled since their stacks were last read.
    this.tabs.rememberAllNavigation()
    // A close that skipped the on-exit clear (the OS shutting down, a mobile host's background)
    // leaves it to the next launch; after `requestQuit`'s run this says nothing more.
    this.siteData.noteExiting()
    this.state.markExiting()
    this.flushSync()
    this.state.freeze()
  }

  /**
   * The icon addresses the profile still refers to besides history: the bookmarks' and the open
   * tabs' – what a history clear keeps in the favicon cache.
   */
  private referencedFavicons(): Set<string> {
    const keep = new Set<string>()
    for (const node of this.state.bookmarks) if (node.favicon) keep.add(node.favicon)
    for (const tab of Object.values(this.state.model.tabs)) if (tab.favicon) keep.add(tab.favicon)
    return keep
  }

  /** Persist everything now (mobile hosts call this when the app is backgrounded). */
  flushSync(): void {
    this.state.flushSync()
    this.history.flushSync()
    this.favicons.flushSync()
    this.omniboxShortcuts.flushSync()
    this.downloads.flushSync()
    this.boosts.flushSync()
    this.liveFolders.flushSync()
    this.extensions.flushSync()
    this.mods.flushSync()
    this.sync.flushSync()
    this.passwords.flushSync()
    this.blocking.flushSync()
    this.translate.flushSync()
    this.print.flushSync()
    this.webApps.flushSync()
    this.permissions.flushSync()
    this.siteData.flushSync()
  }

  private syncShortcuts(): void {
    const table = this.state.shortcuts
    this.syncedShortcuts = table
    const bindings: KeyBinding[] = []
    for (const s of table) {
      if (s.binding) bindings.push(s.binding)
      bindings.push(...s.extraBindings)
    }
    this.platform.views.setShortcuts?.(bindings, table)
    // The menu bar shows the chords: it changes with the table.
    this.menus.syncApplicationMenu()
  }

  // ---------------------------------------------------------------------------
  // URL bar submission
  // ---------------------------------------------------------------------------

  private submitUrlbar(
    input: string,
    newTab: boolean,
    tabId: string | null,
    background: boolean,
    win: ZenWindow,
    extra: {
      /** Shift+Enter, Ctrl+Shift+Enter, Shift+click: a new window of this window's kind. */
      newWindow?: boolean
      /** What was typed before the pick, for the shortcuts provider (never in private). */
      learn?: { typed: string; title: string; kind?: 'url' | 'search' }
    } = {}
  ): void {
    const text = input.trim()
    if (!text) return
    if (!win.isPrivate && this.extensions.omniboxSubmit(input, newTab, background, win)) return
    const keyword = matchKeyword(text, this.state.searchEngines)
    if (keyword?.kind === 'scope') {
      // `@bookmarks foo` / `@history foo` open the page searching for `foo` (Chrome's scoped
      // `chrome://history/?q=`); `@tabs foo` switches to the tab.
      if (keyword.scope === 'tabs') {
        const q = keyword.query.trim().toLowerCase()
        const hit = Object.values(this.state.model.tabs).find(
          (t) =>
            tabVisibleIn(t, win.id) &&
            (!q || `${t.customTitle ?? ''} ${t.title} ${t.url}`.toLowerCase().includes(q))
        )
        if (hit) this.tabs.activateTab(hit.id, win)
        return
      }
      const q = keyword.query.trim()
      this.pages.open(keyword.scope, null, win, tabId ?? null, { query: q ? { q } : undefined })
      return
    }
    const typed = this.typedToUrl(text)
    if (!typed) return
    const { url, upgradedFrom } = typed
    this.learnShortcut(text, url, tabId, win, extra.learn)
    if (extra.newWindow) {
      // Shift+Enter: the destination in a new window of this window's kind (a private window
      // opens another private one), the page here left as it is.
      this.openUrlInWindow(url, win.isPrivate ? 'private' : win.kind, win)
      return
    }
    // `zenium://settings/…`, `zenium://history` typed into the bar: a chrome page opens (or
    // reuses) its own tab – or its overlay, where the layout keeps one – with the current tab as
    // opener, whatever tab the text was typed into, and no tab is spent on it otherwise; a
    // document page loads like any document, in this tab or a new one, unless the window
    // already shows the one it keeps (`routeNavigation`).
    const pageRef = this.pages.parse(url)
    if (pageRef) {
      const page = this.pages.pages[pageRef.id]
      if (page.render === 'chrome') {
        // Typed into an empty new tab: that tab only existed to be typed into, and the page has
        // its own tab, so it goes rather than stay behind as a stray "New Tab" (Chrome navigates
        // the new tab itself to chrome://settings; the end state is the same one tab).
        const typedInto = tabId ? this.tabs.tab(tabId) : undefined
        const spent =
          typedInto !== undefined &&
          !newTab &&
          isEmptyTabUrl(typedInto.url) &&
          !typedInto.canGoBack &&
          !typedInto.pinned &&
          !typedInto.essential &&
          !typedInto.splitGroupId
        const opened = this.pages.open(pageRef.id, pageRef.section, win, tabId ?? null, {
          query: pageRef.query
        })
        if (spent && opened && opened !== typedInto.id && this.tabs.tab(typedInto.id))
          this.tabs.closeTab(typedInto.id, true, win)
        return
      }
      if (tabId && !newTab && this.pages.routeNavigation(tabId, url)) return
    }
    const routed = win.localSpace ? null : this.routeSpaceFor(url)
    const target = tabId ? this.tabs.tab(tabId) : undefined
    if (
      target &&
      !newTab &&
      !background &&
      routed &&
      routed !== win.activeSpaceId &&
      isEmptyTabUrl(target.url) &&
      !target.pinned &&
      !target.essential
    ) {
      // Typed into an empty tab, but the address belongs to another space: it opens there and
      // the empty tab, which only existed to be typed into, goes.
      const tab = this.tabs.createTab(
        { url, active: true, spaceId: routed, load: false, upgradedFrom },
        win
      )
      this.tabs.switchSpace(routed, win, tab.id)
      this.tabs.closeTab(target.id, true, win)
      return
    }
    if (newTab || !target) {
      // An active tab is loaded once by `activateTab`; a background tab is loaded by `navigate`
      // below. Loading here *and* navigating (the old flow) started the page twice, which raced
      // the tab view's blank initial document into running its sandbox preload before the real
      // navigation committed – the two startup console errors (WIN-009).
      const tab = this.tabs.createTab(
        {
          url,
          active: !background,
          spaceId: routed ?? undefined,
          load: false,
          upgradedFrom: background ? undefined : upgradedFrom
        },
        win
      )
      if (routed && routed !== win.activeSpaceId && !background)
        this.tabs.switchSpace(routed, win, tab.id)
      if (background) this.tabs.navigate(tab.id, url, { upgradedFrom })
      return
    }
    this.tabs.navigate(target.id, url, { upgradedFrom })
  }

  /**
   * The shortcuts provider learns a pick (omnibox-03): what was typed → where it went, never in
   * a private window or for a private tab, never for Zenium's own pages. A search's row shows
   * the query; an address's the page's title, from history when the pick did not carry one.
   */
  private learnShortcut(
    text: string,
    url: string,
    tabId: string | null,
    win: ZenWindow,
    learn: { typed: string; title: string; kind?: 'url' | 'search' } | undefined
  ): void {
    if (!learn || !learn.typed.trim()) return
    if (win.isPrivate) return
    const tab = tabId ? this.state.model.tabs[tabId] : undefined
    if (tab?.containerId === PRIVATE_CONTAINER_ID) return
    if (!/^https?:\/\//i.test(url)) return
    const kind = learn.kind ?? (inputToUrl(text) ? 'url' : 'search')
    const engine =
      kind === 'search'
        ? this.state.searchEngines.find((e) => url.startsWith(e.searchUrl.split('%s')[0] ?? ''))
        : undefined
    const title =
      learn.title ||
      (kind === 'search' ? text : (this.history.titleFor(url) ?? displayUrl(url) ?? url))
    this.omniboxShortcuts.learn(learn.typed, {
      url,
      title,
      kind,
      ...(engine ? { engineId: engine.id } : {})
    })
  }

  /**
   * Chrome's "Paste and go" / "Paste and search" (URL-bar context menu, `urlbar.pasteAndGo` and
   * `urlbar.pasteAndSearch`): the clipboard's text goes where typed text would, or is searched
   * with the default engine whatever it looks like. Nothing happens for an empty clipboard.
   */
  async pasteAndGo(tabId: string | null, alwaysSearch: boolean, win: ZenWindow): Promise<void> {
    const read = this.platform.clipboard.readText
    if (!read) return
    const text = (await read.call(this.platform.clipboard)).trim().replace(/\s+/g, ' ')
    if (!text) return
    if (alwaysSearch) {
      this.submitUrlbar(buildSearchUrl(this.defaultSearchEngine(), text), false, tabId, false, win)
      return
    }
    this.submitUrlbar(text, false, tabId, false, win)
  }

  /**
   * What typed text loads: a `@keyword query` searches with that engine; an address loads as
   * written (a bare host is upgraded to https:// and remembered for the http fallback); anything
   * else is searched with the default engine. Null for text that loads nothing (a keyword with
   * no query, a `@bookmarks` / `@history` / `@tabs` scope, which `submitUrlbar` acts on itself).
   */
  private typedToUrl(text: string): { url: string; upgradedFrom?: string } | null {
    const keyword = matchKeyword(text, this.state.searchEngines)
    if (keyword?.kind === 'scope') return null
    if (keyword) {
      if (!keyword.query.trim()) return null
      return { url: buildSearchUrl(keyword.engine, keyword.query) }
    }
    // Chrome's legacy `?` prefix: what follows is searched, however much it looks like an address.
    if (text.startsWith('?')) {
      const terms = text.slice(1).trim()
      return terms ? { url: buildSearchUrl(this.defaultSearchEngine(), terms) } : null
    }
    const url = inputToUrl(text)
    if (!url) return { url: buildSearchUrl(this.defaultSearchEngine(), text) }
    // `chrome://newtab` (`zenium://newtab`, `about:newtab`) on a host without the served page
    // – the phone – is the new tab that host opens: the empty one its chrome draws the page
    // over (SET-66; Chrome Android's is its native new tab in the tab). The served page where
    // the host has it, as typed.
    if (isNewTabUrl(url) && !this.state.capabilities.newTabPage) return { url: BLANK_URL }
    const upgradedFrom =
      url.startsWith('https://') && !/^[a-z][a-z0-9+.-]*:/i.test(text) ? text : undefined
    return { url, upgradedFrom }
  }

  /**
   * Addresses or text dropped on the chrome (`drop.open`): links and selections from a page,
   * files from the OS as `file:` URLs. Each input goes where typed text would (`typedToUrl`),
   * to the target `key` names in the `data-drop` grammar:
   *   tab:<tabId>:into             the first input navigates that tab, the rest open after it
   *   tab:<tabId>:before|after     new tabs in that slot of the tab's section
   *   section:<section>:<spaceId>  new tabs at the end of the section (essential | pinned | regular)
   *   folder:<folderId>            new tabs in the folder
   *   space:<spaceId>              new tabs at the end of the space
   * New tabs that land in the window's active space show the first of them and load the rest
   * behind it (Chrome's foreground drop); tabs sent to another space load behind it.
   */
  openDropped(inputs: string[], key: string, win: ZenWindow): void {
    const texts = inputs.map((s) => s.trim().replace(/\s+/g, ' ')).filter(Boolean)
    const drop = parseDropKey(key)
    if (!texts.length || !drop) return
    const m = this.state.model
    const tabs = this.tabs
    // Where new tabs go: the section and space, the slot to start at, the folder.
    let placement: {
      spaceId: string | undefined
      section: TabSection
      index: number
      folderId: string | null
    } | null = null
    let rest = texts
    switch (drop.kind) {
      case 'tab': {
        const target = tabs.tab(drop.tabId)
        if (!target) return
        const section: TabSection = target.essential
          ? 'essential'
          : target.pinned
            ? 'pinned'
            : 'regular'
        if (drop.position === 'into') {
          // Dropped onto the tab: it takes the first input as its URL bar would, and shows
          // (Chrome selects the tab a drag hovers before the drop lands in it).
          this.submitUrlbar(texts[0], false, target.id, false, win)
          if (tabs.tab(target.id)) tabs.activateTab(target.id, win)
          rest = texts.slice(1)
          placement = {
            spaceId: target.spaceId ?? undefined,
            section,
            index: sectionIndexOf(m, target) + 1,
            folderId: target.folderId
          }
        } else {
          placement = {
            spaceId: target.spaceId ?? undefined,
            section,
            index: sectionIndexOf(m, target) + (drop.position === 'after' ? 1 : 0),
            folderId: target.folderId
          }
        }
        break
      }
      case 'section': {
        if (!isTabSection(drop.section)) return
        if (drop.spaceId && !getSpace(m, drop.spaceId)) return
        placement = {
          spaceId: drop.spaceId || undefined,
          section: drop.section,
          index: Number.MAX_SAFE_INTEGER,
          folderId: null
        }
        break
      }
      case 'folder': {
        const folder = m.folders[drop.folderId]
        if (!folder) return
        // A SAVED folder opens first, as it does for a tab dropped on it (`moveToFolder`): its
        // pages back as its tabs, the dropped addresses behind them.
        tabs.restoreSavedFolder(folder.id, win)
        placement = {
          spaceId: folder.spaceId,
          section: 'regular',
          index: Number.MAX_SAFE_INTEGER,
          folderId: folder.id
        }
        break
      }
      case 'space': {
        if (!getSpace(m, drop.spaceId)) return
        placement = {
          spaceId: drop.spaceId,
          section: 'regular',
          index: Number.MAX_SAFE_INTEGER,
          folderId: null
        }
        break
      }
      default:
        // A split edge or the bookmarks bar: not a place for an address to open.
        return
    }
    if (!placement || !rest.length) return
    const { spaceId, section, folderId } = placement
    // Blank / private windows create in their own space; the drop is in it whatever it names.
    const space = win.localSpace ?? getSpace(m, spaceId) ?? win.activeSpace()
    const inActiveSpace = section === 'essential' || space.id === win.activeSpaceId
    let index = placement.index
    let first = true
    for (const text of rest) {
      const typed = this.typedToUrl(text)
      if (!typed) continue
      const { url, upgradedFrom } = typed
      if (this.pages.parse(url)) {
        // Zenium's own pages open their tab (or surface) the way the URL bar opens them.
        this.submitUrlbar(url, true, null, !(first && inActiveSpace), win)
        first = false
        continue
      }
      const active = first && inActiveSpace
      const tab = tabs.createTab(
        {
          url,
          spaceId: space.id,
          active,
          pinned: section === 'pinned',
          essential: section === 'essential',
          index,
          folderId: section === 'regular' ? folderId : null,
          load: false,
          upgradedFrom: active ? upgradedFrom : undefined
        },
        win
      )
      if (!active) tabs.navigate(tab.id, url, { upgradedFrom })
      index = sectionIndexOf(m, tab) + 1
      first = false
    }
  }

  // ---------------------------------------------------------------------------
  // Command surface
  // ---------------------------------------------------------------------------

  /** Run a chrome command for `win`. Unknown names throw so misuse surfaces during development. */
  handleCommand(win: ZenWindow, name: string, args: unknown): unknown {
    const handler = (this.handlers as Record<string, (a: unknown, w: ZenWindow) => unknown>)[name]
    if (!handler) throw new Error(`Unknown command: ${name}`)
    return handler(args, win)
  }

  /** A page script asked for something (Glance, third-party link routing, media state, zap). */
  handlePageMessage(tabId: string, message: PageMessage): void {
    const tab = this.tabs.tab(tabId)
    if (!tab || !message || typeof message.type !== 'string') return
    if (message.type === 'webapp') {
      this.webApps.handleMessage(tabId, message)
      return
    }
    if (message.type === 'opensearch') {
      if (typeof message.url === 'string')
        void this.searchEngines.discover(
          tabId,
          message.url,
          typeof message.title === 'string' ? message.title : ''
        )
      return
    }
    if (message.type === 'share') {
      this.shares.handleMessage(tabId, message.share)
      return
    }
    if (message.type === 'textFragment') {
      this.textFragments.handleMessage(tabId, message)
      return
    }
    if (message.type === 'game') {
      this.game.handleMessage(tabId, message.game)
      return
    }
    if (message.type === 'geolocation') {
      this.geolocation.handleMessage(tabId, message.geolocation)
      return
    }
    if (message.type === 'clipboardRead') {
      this.clipboardRead.handleMessage(tabId, message.clipboardRead)
      return
    }
    if (message.type === 'readAloud') {
      this.readAloud.handleMessage(tabId, message.readAloud)
      return
    }
    if (message.type === 'selection') {
      this.selectionMenu.onSelection(tabId, message)
      return
    }
    if (message.type === 'zap') {
      if (typeof message.selector === 'string') this.boosts.onZapped(tabId, message.selector)
      return
    }
    if (message.type === 'activation') {
      this.popups.activate(tabId)
      return
    }
    if (message.type === 'capture-state') {
      this.tabs.onCaptureState(tabId, message.capture)
      return
    }
    if (message.type === 'popup-blocked') {
      if (typeof message.url === 'string') this.popups.record(tabId, message.url)
      return
    }
    if (message.type === 'focus') {
      this.revealTab(tabId)
      return
    }
    if (message.type === 'editing') {
      this.keys.setEditing(tabId, message.editing === true)
      return
    }
    if (message.type === 'formEdited') {
      // The user typed into the page (once per document, the Android page script's word): a form
      // in progress, which no sleep under memory pressure takes (OS-37; Chrome's HadFormInteraction).
      this.tabs.noteFormEdited(tabId)
      return
    }
    if (message.type === 'pdf') {
      if (message.pdf && typeof message.pdf === 'object')
        this.pdf.onReport(tabId, message.pdf, message.pdfToken)
      return
    }
    if (message.type === 'forms') {
      if (
        message.forms &&
        typeof message.forms === 'object' &&
        typeof message.forms.type === 'string'
      )
        this.autofill.handleEvent(tabId, message.forms)
      return
    }
    if (message.type === 'interstitial') {
      if (typeof message.action === 'string' && typeof message.url === 'string') {
        // The crash page's Show tabs (ERR-15): the tab switcher, from the sad tab alone.
        if (message.action === 'show-tabs') {
          if (this.tabs.isSadTab(tab))
            this.emit('overview.open', undefined, this.tabs.windowFor(tabId))
          return
        }
        // The certificate interstitial's tab answers first; the other warning pages are the
        // protection service's.
        if (!this.tabs.handleCertificateInterstitial(tabId, message.action, message.url))
          this.protection.handleInterstitial(tabId, message.action, message.url)
      }
      return
    }
    if (message.type === 'media') {
      if (!this.tabs.view(tabId)) return
      // A host whose engine reports audibility itself (Electron's `audio-state-changed`) sends
      // the Media Session report alone; `playing` is the page script's word where it tracks it.
      if (message.playing !== undefined) {
        this.tabs.noteAudible(tabId, Boolean(message.playing))
        this.governor.onMedia(tabId, Boolean(message.playing))
      }
      if (message.media) this.mediaSession.onReport(tabId, message.media)
      this.state.commitVolatile()
      this.updateMedia()
      return
    }
    if (message.type === 'notification') {
      if (message.notification) this.webNotifications.handle(tabId, message.notification)
      return
    }
    if (typeof message.url !== 'string' || !/^https?:\/\//i.test(message.url)) return
    const win = this.tabs.windowFor(tabId)
    switch (message.type) {
      case 'glance':
        this.tabs.openGlance(
          message.url,
          tabId,
          clamp01(message.x ?? 0.5),
          clamp01(message.y ?? 0.5),
          win
        )
        return
      case 'open-tab': {
        const routed = win.localSpace ? null : this.routeSpaceFor(message.url)
        this.tabs.createTab(
          {
            url: message.url,
            active: !message.background,
            afterTabId: tab.essential ? undefined : tabId,
            openerTabId: tab.essential ? undefined : tabId,
            containerId: tab.containerId,
            spaceId: routed ?? undefined
          },
          win
        )
        return
      }
      case 'navigate':
        this.tabs.navigate(tabId, message.url)
        return
      case 'split-link':
        this.tabs.openInSplitPane(tabId, message.url)
        return
    }
  }

  private commandHandlers(): CommandHandlers {
    const { tabs, state, platform } = this
    return {
      'app.getState': (_a, win) => state.snapshot(win),
      'app.listSpaces': () =>
        state.model.spaces.map((s) => ({ id: s.id, name: s.name, icon: s.icon })),
      'popups.open': ({ tabId, url }) => this.popups.open(tabId, url),
      'popups.dismiss': ({ tabId }) => this.popups.dismiss(tabId),
      'popups.setSiteAllowed': ({ tabId, allow }) => this.popups.setSiteAllowed(tabId, allow),
      'permissions.forget': ({ origin, permission }) =>
        this.permissions.forgetRule(origin, permission),
      'permissions.reset': () => this.permissions.reset(),
      'permissions.respond': ({ id, answer }) => this.permissionPrompts.respond(id, answer),
      'permissions.setDefault': ({ permission, decision }) =>
        this.permissions.chooseDefault(permission, decision),
      'permissions.defaults': () =>
        this.permissions.defaults(CONTENT_SETTINGS.map((setting) => setting.id)),
      'permissions.listForPermission': ({ permission }) =>
        this.permissions.listForPermission(permission),
      'permissions.set': ({ origin, permission, decision }) =>
        this.permissions.set(permission, origin, decision),
      'permissions.resetOrigin': ({ origin }) => this.permissions.resetOrigin(origin),
      'permissions.regrantRevoked': ({ origin }) => this.permissions.regrantRevoked(origin),
      'permissions.undoRegrantRevoked': ({ origin }) => this.permissions.undoRegrantRevoked(origin),
      'permissions.acknowledgeRevoked': () => {
        const records = this.permissions.acknowledgeRevoked()
        if (records.length > 0) this.state.commitVolatile()
        return records
      },
      'permissions.restoreRevokedList': ({ records }) => {
        this.permissions.restoreRevokedList(records)
        this.state.commitVolatile()
      },
      'privacy.clearBrowsingData': async ({ range, types, passphrase }, win) => {
        const outcome = await this.privacy.clearBrowsingData(range, types, passphrase, win)
        // A clear that went through is the tip card's Quick Delete signal (NTP-20); one that
        // stopped at the re-authentication round deleted nothing and leaves no mark.
        if (outcome.status === 'ok') this.newTab.noteBrowsingDataCleared()
        return outcome
      },
      'privacy.clearBrowsingDataCounts': ({ range }, win) => this.privacy.counts(range, win),
      'privacy.tabsInRange': ({ range }, win) => this.privacy.tabsInRange(range, win),
      'privacy.safetyCheck': () => this.privacy.runSafetyCheck(),
      'privacy.setThirdPartyCookiesPrivate': ({ mode }, win) =>
        this.protection.setThirdPartyCookiesPrivate(mode, win),
      'security.respond': ({ id, response }) => this.security.respond(id, response),
      'devices.respond': ({ id, deviceId }) => this.devices.respond(id, deviceId),
      'devices.respondPairing': ({ id, response }) => this.devices.respondPairing(id, response),
      'devices.forget': ({ origin, kind, deviceId }) =>
        this.permissions.forgetDevice(
          kind,
          origin,
          deviceId === undefined ? undefined : { deviceId, name: '' }
        ),
      'pageDialog.respond': ({ id, response }) => this.pageDialogs.respond(id, response),
      'window.respondPrompt': ({ id, accepted }) => this.windowPrompts.respond(id, accepted),
      'session.crashRestore': ({ restore }) => this.session.crashRestore(restore),
      'security.forgetSession': () => {
        this.security.forgetSession()
        void platform.sessions.clearAuthCache?.()
      },
      'autofill.respond': ({ id, response }) => this.autofill.respond(id, response),
      'autofill.pick': ({ id, itemId, passphrase }, win) =>
        this.autofill.pick(id, itemId, passphrase, win),
      'autofill.surfaceSize': ({ id, height, room }) => this.autofill.surfaceSize(id, height, room),
      'autofill.surfaceFocus': ({ id, focused }) => this.autofill.surfaceFocus(id, focused),
      'autofill.manage': (_args, win) => this.autofill.manage(win),
      'autofill.listAddresses': () => this.autofill.listAddresses(),
      'autofill.addAddress': ({ address }) => this.autofill.addAddress(address),
      'autofill.updateAddress': ({ id, patch }) => this.autofill.updateAddress(id, patch),
      'autofill.removeAddress': ({ id }) => this.autofill.removeAddress(id),
      'autofill.addressFormat': ({ country }) => addressFormat(country),
      'autofill.countries': () => countries(),
      'autofill.listCards': () => this.autofill.listCards(),
      'autofill.addCard': ({ card }) => this.autofill.addCard(card),
      'autofill.updateCard': ({ id, patch }) => this.autofill.updateCard(id, patch),
      'autofill.removeCard': ({ id }) => this.autofill.removeCard(id),
      'autofill.revealCard': ({ id, passphrase }, win) =>
        this.autofill.revealCard(id, passphrase, win),
      'autofill.copyCardNumber': ({ id, passphrase }, win) =>
        this.autofill.copyCardNumber(id, passphrase, win),
      'autofill.listPasskeys': () => this.autofill.listPasskeys(),
      'autofill.removePasskey': ({ id }) => this.autofill.removePasskey(id),
      'app.openExternal': ({ url }) => {
        if (/^(https?|mailto):/.test(url)) platform.shell.openExternal(url)
      },
      'app.quit': () => void this.requestQuit(),
      'app.share': (payload, win) => this.share(payload, win),
      // The host's own share panel (Android below 14, SH-03): the chrome's answer goes straight
      // to the host holding the share; nothing on a host without the panel.
      'share.panelAction': (action) => void platform.shell.sharePanelAction?.(action),
      'qr.download': ({ url }) => void platform.shell.downloadQrCode?.(url),
      'app.openAppLinkSettings': (_a, win) => this.openAppLinkSettings(win),
      'app.openNotificationSettings': (_a, win) => this.openNotificationSettings(win),
      // Settings › System's door to the computer's proxy panel: the host's answer is the page's
      // to tell (it says so in one sentence when nothing opened); a host without the door is
      // `unsupported` the same way.
      'system.openProxySettings': () =>
        platform.shell.openProxySettings?.() ?? Promise.resolve('unsupported' as const),
      // Voice search: the host listens (`VoiceHost`); the chrome's sheet acts on the `voice.event`s.
      'voice.start': () => this.startVoiceSearch(),
      'voice.cancel': () => this.platform.voice?.cancel(),
      'voice.openSettings': () => this.platform.voice?.openSettings(),
      // QR scanning (OMN-22): the host's camera scans (`QrScanHost`); the chrome's sheet acts on
      // the `qr.event`s and submits the payload through `urlbar.submit` like typed text.
      'qr.start': () => this.startQrScan(),
      'qr.cancel': () => this.platform.qrScan?.cancel(),
      'qr.layout': (slot) => this.platform.qrScan?.layout(slot),
      'qr.setTorch': ({ on }) => this.platform.qrScan?.setTorch(on),
      'qr.openSettings': () => this.platform.qrScan?.openSettings(),
      'externalProtocol.respond': ({ requestId, allow, always }) =>
        this.externalProtocols.respond(requestId, allow, always),
      'share.chooserPick': ({ requestId, appId }) => this.pickShareChooser(requestId, appId),
      'share.chooserCancel': ({ requestId }) => this.cancelShareChooser(requestId),
      'layout.report': (report, win) => win.applyLayout(report),
      'layout.pageOffset': ({ offset }, win) => win.setPageOffset(offset),

      'tab.new': (_a, win) => this.openNewTab(win),
      'tab.create': (opts, win) => tabs.createTab(opts, win).id,
      'tab.activate': ({ tabId, keepFocus }, win) =>
        tabs.activateTab(tabId, win, { keepFocus, userSwitch: true }),
      'tab.close': ({ tabId, force, keepFocus }, win) =>
        void tabs.requestClose(tabId, force, win, { keepFocus }),
      'tab.closeMany': ({ tabIds, activate }, win) => void tabs.closeMany(tabIds, win, activate),
      'tab.newPrivate': ({ url }, win) => tabs.newPrivateTab(url, win),
      'tab.closePrivate': (_a, win) => tabs.closePrivateTabs(win),
      'private.setLockOnLeave': ({ enabled }) => this.setPrivateLockOnLeave(enabled),
      'tab.closeOthers': ({ tabId }, win) => tabs.closeOthers(tabId, win),
      'tab.closeBelow': ({ tabId }, win) => tabs.closeBelow(tabId, win),
      'tab.closeAbove': ({ tabId }, win) => tabs.closeAbove(tabId, win),
      'tab.navigate': ({ tabId, input }, win) => this.submitUrlbar(input, false, tabId, false, win),
      'tab.home': ({ tabId }, win) => this.goHome(tabId, win),
      // The desktop toolbar's Home button (settings-32): Alt+Home's action, so the button, the
      // chord and the menu bar's Home share one destination (`NewTabService.homeDestination`).
      'nav.home': (_a, win) => this.actions.run('nav.home', { sourceTabId: null, win }),
      'tab.back': ({ tabId }) => tabs.goBack(tabId),
      'tab.forward': ({ tabId }) => tabs.goForward(tabId),
      'tab.backInNewTab': ({ tabId }, win) => void tabs.openNavigationStepInNewTab(tabId, -1, win),
      'tab.forwardInNewTab': ({ tabId }, win) =>
        void tabs.openNavigationStepInNewTab(tabId, 1, win),
      'tab.reload': ({ tabId, skipCache }) => tabs.reload(tabId, skipCache),
      'tab.stop': ({ tabId }) => tabs.stop(tabId),
      'tab.toggleMute': ({ tabId }) => tabs.toggleMute(tabId),
      'tab.toggleMuteSite': ({ tabId }) => tabs.toggleMuteSite(tabId),
      'tab.togglePin': ({ tabId }, win) => tabs.togglePin(tabId, win),
      'tab.toggleEssential': ({ tabId }, win) => tabs.toggleEssential(tabId, win),
      'tab.resetPinned': ({ tabId }, win) => tabs.resetPinned(tabId, true, win),
      'tab.editPinnedUrl': ({ tabId, url }) => tabs.editPinnedUrl(tabId, url),
      'tab.exitUnresponsive': ({ tabIds }) => tabs.exitUnresponsive(tabIds),
      'tab.waitUnresponsive': ({ tabIds }) => tabs.waitUnresponsive(tabIds),
      'tab.rename': ({ tabId, title }) => tabs.rename(tabId, title),
      'tab.setIcon': ({ tabId, icon }) => tabs.setIcon(tabId, icon),
      'tab.addRoute': ({ tabId, spaceId }) => this.addRouteForTab(tabId, spaceId),
      'tab.altClick': ({ tabId }, win) => tabs.altClick(tabId, win),
      'tab.selectionContextMenu': ({ tabIds, ...anchor }, win) =>
        this.menus.showSelectionContextMenu(tabIds, win, anchor),
      'tab.duplicate': ({ tabId }, win) => void tabs.duplicate(tabId, win),
      'tab.setProxy': ({ tabId, proxyId }, win) => tabs.setProxy(tabId, proxyId, win),
      'tab.unload': ({ tabId }) => tabs.discard(tabId),
      'tab.freeze': ({ tabId }) => this.governor.freezeTab(tabId),
      'tab.wake': ({ tabId }) => this.governor.wakeTab(tabId),
      'tab.move': ({ tabId, spaceId, section, index }, win) =>
        tabs.moveTab(tabId, { spaceId, section, index }, win),
      'tab.moveToSpace': ({ tabId, spaceId }, win) => {
        const tab = tabs.tab(tabId)
        if (tab)
          tabs.moveTab(
            tabId,
            {
              spaceId,
              section: tab.pinned ? 'pinned' : 'regular',
              index: Number.MAX_SAFE_INTEGER
            },
            win
          )
      },
      'tab.moveToFolder': ({ tabId, folderId }) => tabs.moveToFolder(tabId, folderId),
      'tab.drop': ({ tabId, key }, win) => void tabs.dropTab(tabId, key, win),
      'tab.dragStart': ({ tabId }, win) => this.tabDrag.start(tabId, win),
      'tab.dragMove': ({ tabId, x, y, inSidebar }, win) =>
        this.tabDrag.move(tabId, x, y, inSidebar, win),
      'tab.dragTarget': ({ tabId, key }, win) => this.tabDrag.setTarget(tabId, key, win),
      'tab.dragEnd': ({ tabId, x, y, outcome }, win) => this.tabDrag.end(tabId, x, y, outcome, win),
      'drop.open': ({ inputs, key }, win) => this.openDropped(inputs, key, win),
      'tab.moveToNewWindow': ({ tabId }, win) => void tabs.moveTabToNewWindow(tabId, null, win),
      'tab.searchCandidates': (_args, win) => tabs.searchCandidates(win),
      'tab.switchTo': ({ tabId }, win) => tabs.switchTo(tabId, win),
      'tab.reopenClosed': (_a, win) => this.session.reopenClosed(win),
      'tab.navigationEntries': ({ tabId }) => tabs.navigationEntries(tabId),
      'tab.navigationHistory': ({ tabId, direction, limit }) => {
        const { entries, index } = tabs.navigationEntries(tabId)
        return directedNavigationHistory(entries, index, direction, limit).map((entry) => ({
          ...entry,
          favicon: this.history.faviconFor(entry.url)
        }))
      },
      'tab.goToIndex': ({ tabId, index }) => tabs.goToIndex(tabId, index),
      'tab.navigationMenu': ({ tabId }, win) => this.menus.showNavigationMenu(tabId, win),
      'tab.setZoom': ({ tabId, delta }) =>
        delta === null ? tabs.resetZoom(tabId) : tabs.adjustZoom(tabId, delta),
      'tab.setZoomFactor': ({ tabId, factor }) => tabs.setZoom(tabId, factor),
      'tab.setDesktopSite': ({ tabId, on }) => this.pageControls.setDesktopSite(tabId, on),
      'tab.setDarkenSite': ({ tabId, on }) => this.pageControls.setDarkenSite(tabId, on),
      'pageControls.forgetSite': ({ kind, domain }) => this.pageControls.forgetSite(kind, domain),
      'tab.contextMenu': ({ tabId, ...anchor }, win) =>
        this.menus.showTabContextMenu(tabId, win, anchor),
      'tab.toggleDevtools': ({ tabId }) => tabs.toggleDevtools(tabId),
      'tab.copyUrl': ({ tabId, markdown }) => tabs.copyUrl(tabId, markdown),

      'space.create': ({ name, icon, containerId, theme }, win) => {
        const space = createSpace(
          name.trim() || 'New Space',
          icon,
          state.model.containers.some((c) => c.id === containerId)
            ? containerId
            : DEFAULT_CONTAINER_ID
        )
        space.theme = theme ?? themeForNewSpace(state.model.spaces.map((s) => s.theme))
        state.model.spaces.push(space)
        if (!win.localSpace) tabs.switchSpace(space.id, win)
        state.commit()
        return space.id
      },
      'space.update': ({ spaceId, patch }) => {
        const space = getSpace(state.model, spaceId)
        if (!space) return
        if (patch.name !== undefined) space.name = patch.name.trim() || space.name
        if (patch.icon !== undefined) space.icon = patch.icon
        // The editor's colours are the user's: they end a theme's following of the picture.
        if (patch.theme !== undefined) space.theme = editedTheme(space.theme, patch.theme)
        if (
          patch.containerId !== undefined &&
          !space.windowId &&
          state.model.containers.some((c) => c.id === patch.containerId)
        ) {
          space.containerId = patch.containerId
        }
        state.commit()
      },
      'space.delete': ({ spaceId }, win) => this.deleteSpace(spaceId, win),
      'space.activate': ({ spaceId }, win) => tabs.switchSpace(spaceId, win),
      'space.next': (_a, win) => this.actions.run('space.next', { sourceTabId: null, win }),
      'space.prev': (_a, win) => this.actions.run('space.prev', { sourceTabId: null, win }),
      'space.reorder': ({ spaceId, index }) => this.reorderSpace(spaceId, index),
      'space.unload': ({ spaceId }) => tabs.unloadSpace(spaceId),
      'space.unloadOthers': (_a, win) => this.unloadOtherSpaces(win),
      'space.togglePinnedCollapsed': ({ spaceId }) => {
        const space = getSpace(state.model, spaceId)
        if (!space) return
        space.pinnedCollapsed = !space.pinnedCollapsed
        state.commit()
      },
      'space.closeUnpinned': ({ spaceId }, win) => tabs.closeUnpinned(spaceId, win),
      'space.contextMenu': ({ spaceId, ...anchor }, win) =>
        this.menus.showSpaceContextMenu(spaceId, win, anchor),

      'folder.create': ({ spaceId, name, icon, color, rename }, win) =>
        this.createFolder(spaceId, name, icon, win, { color, rename }).id,
      'folder.update': ({ folderId, patch }) => this.updateFolder(folderId, patch),
      'folder.delete': ({ folderId, unpack }) => this.deleteFolder(folderId, unpack),
      'folder.close': ({ folderId }, win) => this.closeFolder(folderId, win),
      'folder.open': ({ folderId }, win) => this.openFolder(folderId, win),
      'folder.contextMenu': ({ folderId, ...anchor }, win) =>
        this.menus.showFolderContextMenu(folderId, win, anchor),
      'folder.newTab': ({ folderId }, win) => this.newTabInFolder(folderId, win),
      'newtab.contextMenu': (anchor, win) => this.menus.showNewTabContextMenu(win, anchor ?? {}),
      'newtab.tileContextMenu': ({ url, title, tabId }, win) =>
        this.menus.showTopSiteContextMenu(url, title, tabId ?? null, win),
      'app.menu': ({ anchor, keyboard, mediaHubFolded, overview }, win) => {
        const show = (): void =>
          this.menus.showAppMenu(win, {
            anchor,
            keyboard: Boolean(keyboard),
            mediaHubFolded: Boolean(mediaHubFolded),
            overview
          })
        // The first build reads the host's app-restrictions bundle (the "Managed Browser" row,
        // TB-13) and no later one does; hosts without a bundle never wait. The one wait is
        // bounded: a host that has not answered within MANAGED_MENU_WAIT_MS shows the menu
        // unmanaged, no later build waits, and the answer, kept when it lands, is on the next
        // opening.
        return this.managed.waits()
          ? this.managed.ensureWithin(MANAGED_MENU_WAIT_MS).then(show)
          : show()
      },
      'focus.content': (_a, win) => win.focusContent(),
      'focus.chrome': (_a, win) => win.focusChrome(),
      haptic: ({ kind }, win) => win.haptic(kind),
      'media.toggle': ({ tabId }) => {
        const view = tabs.view(tabId)
        if (!view) return
        // A page whose script reports its media takes the toggle as a Media Session action (its
        // own handler, or the element that plays); elsewhere the first media element is toggled.
        if (
          this.mediaSession.sessionTab === tabId ||
          this.state.media.some((m) => m.tabId === tabId && m.actions)
        ) {
          this.mediaSession.act(tabId, 'toggle')
          return
        }
        void view
          .executeJavaScript(
            `(() => { const m = [...document.querySelectorAll('video,audio')].find(e => !e.paused) || document.querySelector('video,audio'); if (!m) return false; if (m.paused) { m.play().catch(() => {}); } else { m.pause(); } return true })()`
          )
          .catch(() => undefined)
      },
      'screenCapture.respond': ({ id, sourceId, audio }) =>
        this.screenCapture.respond(id, sourceId, Boolean(audio)),
      'share.respond': ({ id, answer }) => this.shares.respond(id, answer),
      'share.open': ({ tabId, payload }, win) => {
        if (payload) void this.share(payload, win)
        else if (tabId) this.shareTab(tabId, win)
        else {
          const active = tabs.activeTabFor(win)
          if (active) this.shareTab(active.id, win)
        }
      },
      // The preview card's and the long-screenshot editor's actions (SH-07, SH-08): the host's
      // gallery pictures. A host without one never shows the card, so these have nothing to do.
      'screenshot.share': async ({ uri }) => {
        await this.platform.screenshots?.share(uri)
      },
      'screenshot.delete': ({ uri }) => this.platform.screenshots?.delete(uri) ?? false,
      'screenshot.open': async ({ uri }) => {
        await this.platform.screenshots?.open(uri)
      },
      'screenshot.captureLong': ({ tabId }) =>
        this.platform.screenshots?.captureLong(tabId) ?? null,
      'screenshot.saveLong': async ({ id, crop, share }, win) => {
        const saved = (await this.platform.screenshots?.saveLong(id, crop, Boolean(share))) ?? null
        if (!saved) this.toast('Could not save the screenshot', 'error', win)
        return saved
      },
      'screenshot.discardLong': ({ id }) => this.platform.screenshots?.discardLong(id),
      'media.action': ({ tabId, action, seekTime, seekOffset }) =>
        this.mediaSession.act(tabId, action, { seekTime, seekOffset }),
      'media.pictureInPicture': ({ tabId }, win) => this.mediaSession.pictureInPicture(tabId, win),
      'media.autoPipOptOut': ({ tabId }) => this.mediaSession.optOutAuto(tabId),

      'split.create': ({ tabIds, layout }, win) => tabs.createSplit(tabIds, layout, win),
      'split.toggleLayout': ({ layout }, win) => tabs.toggleSplitLayout(layout, win),
      'split.setLayout': ({ groupId, layout }) => tabs.setSplitLayout(groupId, layout),
      'split.unsplit': ({ groupId, tabId }, win) => tabs.unsplit(groupId, tabId, win),
      'split.removeTab': ({ tabId, focus }, win) => tabs.removeFromSplit(tabId, focus, win),
      'split.resize': ({ groupId, sizes }) => tabs.resizeSplit(groupId, sizes),
      'split.newEmpty': (_a, win) => tabs.newEmptySplit(win),
      'split.addTab': ({ groupId, tabId }) => tabs.addToSplit(groupId, tabId),
      'split.swap': ({ tabId }, win) => tabs.swapPanes(tabId, win),
      'split.paneMenu': ({ tabId, ...anchor }, win) =>
        this.menus.showSplitPaneMenu(tabId, win, anchor),
      'split.pickTab': ({ paneTabId, tabId }, win) => tabs.pickTabForPane(paneTabId, tabId, win),

      'glance.open': ({ url, parentTabId, originX, originY }, win) =>
        tabs.openGlance(url, parentTabId, originX, originY, win),
      'glance.close': (_a, win) => tabs.closeGlance(win),
      'glance.expand': (_a, win) => tabs.expandGlance(win),
      'glance.split': (_a, win) => tabs.splitGlance(win),

      'compact.toggle': (_a, win) => this.toggleCompactMode(win),
      'compact.setRevealed': ({ revealed, edge }, win) => {
        if (edge === 'toolbar') {
          // Main's cursor tracking alone reads it; nothing in the snapshot changes.
          win.compactToolbarRevealed = revealed
          return
        }
        if (edge === 'caption') {
          win.captionRevealed = revealed
          return
        }
        if (win.compactSidebarRevealed === revealed) return
        win.compactSidebarRevealed = revealed
        state.commitVolatile()
      },
      'compact.toggleSidebarPersistent': (_a, win) => this.toggleCompactSidebarPersistent(win),
      'compact.setOptions': (patch) => {
        Object.assign(state.settings.compactMode, patch)
        state.commit()
      },

      'urlbar.suggest': ({ query, tabId, engineId, grouped }, win) =>
        this.suggestions.suggest(query, tabId, win, { engineId, grouped }),
      'urlbar.submit': ({ input, newTab, tabId, background, newWindow, learn }, win) =>
        this.submitUrlbar(input, newTab, tabId, Boolean(background), win, {
          newWindow: Boolean(newWindow),
          learn
        }),
      'urlbar.forgetShortcut': ({ url }) => this.omniboxShortcuts.forgetUrl(url),
      'urlbar.pasteAndGo': ({ tabId }, win) => void this.pasteAndGo(tabId, false, win),
      'urlbar.pasteAndSearch': ({ tabId }, win) => void this.pasteAndGo(tabId, true, win),
      'urlbar.runCommand': ({ action }, win) =>
        this.actions.run(action as AnyAction, { sourceTabId: null, win }),
      'urlbar.cancel': (_a, win) => this.extensions.omniboxCancel(win),
      'urlbar.input': ({ tabId, active }) => this.setBarInput(tabId, active),
      'urlbar.deleteSuggestion': ({ input }, win) =>
        this.extensions.omniboxDeleteSuggestion(input, win),
      'urlbar.suggestionContextMenu': ({ id, kind, ...anchor }, win) =>
        this.menus.showSuggestionContextMenu(id, kind, win, anchor),
      'urlbar.clearSearchHistory': () => this.omniboxShortcuts.forgetSearches(),

      'overlay.snapshot': ({ tabId, fresh }, win) => win.snapshot(tabId, fresh),
      'overlay.snapshotDevtools': ({ tabId, fresh }, win) => win.snapshotDevtools(tabId, fresh),

      // Tab card pictures are the host's (`ThumbnailHost`); a host without them has none to show.
      'thumbnail.configure': ({ width }) => this.platform.thumbnails?.configure(width),
      'thumbnail.load': ({ tabId, url }) => this.platform.thumbnails?.load(tabId, url) ?? null,
      'thumbnail.drop': ({ tabId, url }) => this.platform.thumbnails?.drop(tabId, url),
      'thumbnail.sweep': ({ keep }) => this.platform.thumbnails?.sweep(keep),

      'site.info': ({ tabId }) => this.siteInfo.info(tabId),
      'siteInfo.snapshot': ({ tabId }) => this.siteInfo.snapshot(tabId),
      'site.clearCookies': ({ tabId }) => this.siteInfo.clearCookies(tabId),
      'site.clearData': ({ tabId }) => this.siteInfo.clearData(tabId),
      'siteData.setDefault': ({ default: value }, win) => this.siteData.setDefault(value, win),
      'siteData.add': ({ list, pattern }) => this.siteData.add(list, pattern),
      'siteData.addSite': ({ list, url }) => this.siteData.addSite(list, url),
      'siteData.remove': ({ pattern }) => this.siteData.remove(pattern),
      'siteData.list': () => this.siteData.list(),
      'siteData.clearSite': ({ origin }) => this.siteData.clearSite(origin),
      'siteData.clearAll': () => this.siteData.clearAll(),
      'site.resetPermissions': ({ tabId, permission }) =>
        this.siteInfo.resetPermissions(tabId, permission),

      'resources.snapshot': () => this.governor.sample(),
      'resources.trim': () => this.governor.trim(),
      'resources.relaunch': () => this.governor.relaunch(),
      'resources.energySaverSession': ({ disabled }) =>
        this.governor.setEnergySaverDisabledForSession?.(disabled),

      'tasks.list': () => this.tasks.list(),
      'tasks.end': ({ pid }) => this.tasks.end(pid),

      'settings.update': (patch, win) => this.updateSettings(patch, win),
      'settings.reset': async (_, win) => {
        await resetSettings(this, win)
      },
      'shortcuts.update': ({ id, binding }) => {
        state.setShortcutOverride(id, binding)
        this.syncShortcuts()
        state.commit()
      },
      'shortcuts.reset': () => {
        state.resetShortcuts()
        this.syncShortcuts()
        state.commit()
      },
      'shortcuts.recording': ({ recording }, win) => {
        win.recordingShortcut = recording
      },
      'strip.focus': ({ tabId }, win) => {
        win.stripFocusTabId = tabId
      },
      'sidebar.setWidth': ({ width }) => {
        state.settings.sidebarWidth = Math.max(160, Math.min(520, Math.round(width)))
        state.commit()
      },
      'sidebar.toggleExpanded': () => {
        state.settings.sidebarExpanded = !state.settings.sidebarExpanded
        state.commit()
      },

      'history.search': ({ query, limit }) => this.history.search(query, limit),
      'history.recent': ({ limit }) => this.history.recent(limit),
      'history.delete': ({ url }) => {
        this.history.delete(url)
        // A page forgotten is not to be recalled by what was typed for it either.
        this.omniboxShortcuts.forgetUrl(url)
      },
      'history.clear': () => this.history.clear(),
      'favicons.index': () => this.favicons.index(),
      'history.visits': ({ query }) => this.history.visits(query),
      'history.grouped': ({ query }) => this.history.groupedByDay(query),
      'history.topSites': ({ n, excludedHosts }) => this.history.topSites(n, excludedHosts ?? []),
      'history.count': ({ fromMs, toMs }) => this.history.count(fromMs, toMs),
      'history.deleteVisits': ({ ids }) => this.history.deleteVisits(ids),
      'history.deleteUrls': ({ urls }) => this.history.deleteUrls(urls),
      'history.deleteDay': ({ dayKey }) => this.history.deleteDay(dayKey),
      'history.deleteRange': ({ fromMs, toMs }) => this.history.deleteRange(fromMs, toMs),
      'history.open': (_a, win) => {
        this.pages.open('history', undefined, win)
      },

      'page.open': ({ id, section, openerTabId, query, handedBack }, win) =>
        this.pages.open(id, section, win, openerTabId, { query, handedBack }),
      'page.navigate': ({ tabId, section, subpage, replace, query }) =>
        this.pages.navigate(tabId, section, replace ?? false, query, subpage),

      'history.contextMenu': ({ visitId, url, ...anchor }, win) =>
        this.menus.showHistoryContextMenu(visitId, url, win, anchor),
      'history.dayMenu': ({ dayKey, count }, win) =>
        this.menus.showHistoryDayMenu(dayKey, count, win),
      'history.foldedDevices': () => this.pages.foldedDeviceIds(),
      'history.foldDevice': ({ deviceId, folded }) => this.pages.foldDevice(deviceId, folded),
      'history.hiddenDevices': () => this.pages.hiddenDeviceIds(),
      'history.hideDevice': ({ deviceId, hidden }) => this.pages.hideDevice(deviceId, hidden),
      'history.showHiddenDevices': () => this.pages.showHiddenDevices(),
      'history.deviceMenu': ({ deviceId, ...anchor }, win) =>
        this.menus.showHistoryDeviceMenu(deviceId, win, anchor),

      'session.recentlyClosed': () => this.session.summaries(),
      'session.restoreClosed': ({ id, background }, win) =>
        void this.session.restoreClosed(id, win, Boolean(background)),
      'session.clearRecentlyClosed': () => this.session.clearRecentlyClosed(),

      'inactiveTabs.list': () => this.inactiveTabs.list(),
      'inactiveTabs.restore': ({ id }, win) => void this.inactiveTabs.restore(id, win),
      'inactiveTabs.restoreAll': (_args, win) => this.inactiveTabs.restoreAll(win),
      'inactiveTabs.close': ({ id }) => this.inactiveTabs.close(id),
      'inactiveTabs.closeAll': () => this.inactiveTabs.closeAll(),
      'inactiveTabs.runPasses': ({ now }) => this.inactiveTabs.runPasses(now),

      'clipboard.writeText': ({ text, sensitive, confirmation }, win) => {
        if (sensitive)
          this.passwords.clipboard.copy(text, state.settings.passwords.clipboardClearSeconds)
        else if (confirmation) this.copyText(text, confirmation, win)
        else platform.clipboard.writeText(text)
      },
      'clipboard.peek': () => this.searchEngines.peekClipboard(),
      'clipboard.read': () => this.searchEngines.readClipboard(),
      'clipboard.markUsed': () => this.searchEngines.markClipboardUsed(),
      'search.addEngine': ({ name, url, keyword }, win) =>
        this.searchEngines.add(name, url, win, keyword),
      'search.updateEngine': ({ id, name, searchUrl, keyword }, win) =>
        this.searchEngines.update(id, { name, searchUrl, keyword }, win),
      'search.setEngineActive': ({ id, active }, win) =>
        this.searchEngines.setActive(id, active, win),
      'search.removeEngine': ({ id }, win) => this.searchEngines.remove(id, win),

      'newtab.open': (_a, win) => this.openNewTab(win),
      'newtab.addShortcut': ({ title, url }) => this.newTab.addShortcut(title, url) ?? '',
      'newtab.updateShortcut': ({ id, title, url }) =>
        void this.newTab.updateShortcut(id, title, url),
      'newtab.removeShortcut': ({ id }) => void this.newTab.removeShortcut(id),
      'newtab.reorderShortcuts': ({ ids }) => this.newTab.reorderShortcuts(ids),
      'newtab.undoRemove': ({ url }) => this.newTab.undoRemove(url),
      'newtab.setModuleHidden': ({ id, hidden }) => this.newTab.setModuleHidden(id, hidden),
      'newtab.setSafetyHubCardMemory': ({ memories }) =>
        this.newTab.setSafetyHubCardMemories(memories),
      'newtab.setEducationalTipMemory': ({ memory }) => this.newTab.setEducationalTipMemory(memory),
      'newtab.pickBackgroundImage': (_a, win) => this.newTab.pickBackgroundImage(win),
      'newtab.clearBackgroundImage': () => this.newTab.clearBackgroundImage(),
      'newtab.resetBackground': () => this.newTab.resetBackground(),
      'newtab.reset': () => this.newTab.reset(),
      'newtab.useImageColor': ({ on }, win) => this.newTab.useImageColor(on, win),
      'newtab.backgroundImage': () => this.newTab.backgroundImage(),
      'newtab.setBackgroundImage': ({ dataUrl }) => this.newTab.setBackgroundImage(dataUrl),

      'bookmark.toggle': ({ tabId }, win) => this.toggleBookmark(tabId, win),
      'bookmark.star': ({ tabId }, win) => this.starTab(tabId, win),
      'bookmark.create': ({ parentId, index, title, url, type, favicon }) =>
        this.bookmarks.create({ parentId, index, title, url, type, favicon }),
      'bookmark.update': ({ id, title, url }) => void this.bookmarkUndo.update(id, { title, url }),
      'bookmark.move': ({ ids, parentId, index }) =>
        void this.bookmarkUndo.move(ids, parentId, index),
      'bookmark.remove': ({ ids, quiet }, win) => this.deleteBookmarks(ids, win, quiet),
      'bookmark.undo': ({ token }) => this.undoBookmarkEdit(token),
      'bookmark.redo': (_a, win) => this.redoBookmarkEdit(win),
      'bookmark.open': ({ id, newTab, tabId, background }, win) =>
        this.openBookmark(id, newTab, tabId, win, Boolean(background)),
      'bookmark.openAll': ({ ids }, win) => this.openBookmarks(ids, win),
      'bookmark.openInWindow': ({ ids, private: isPrivate }, win) =>
        this.openBookmarksInWindow(ids, isPrivate, win),
      'bookmark.allTabs': (_a, win) => this.bookmarkTabs(win),
      'bookmark.createFromTabs': ({ tabIds, title, parentId, quiet }, win) =>
        this.createBookmarksFromTabs(tabIds, title, parentId, win, quiet ?? false),
      'bookmark.contextMenu': ({ ids, folderId, surface, ...anchor }, win) =>
        this.menus.showBookmarkContextMenu(ids, folderId, anchor, win, surface ?? 'manager'),
      'bookmark.menu': ({ x, y }, win) => this.menus.showBookmarksMenu({ x, y }, win),
      'bookmark.toggleBar': (_a, win) => this.toggleBookmarksBar(win),
      'bookmark.cut': ({ ids }) => this.clipBookmarks(ids, 'cut'),
      'bookmark.copy': ({ ids }) => this.clipBookmarks(ids, 'copy'),
      'bookmark.paste': ({ folderId, index }) => this.bookmarks.paste(folderId, index),
      'bookmark.import': (_a, win) => this.importBookmarks(win),
      'bookmark.export': (args, win) => this.exportBookmarks(win, args?.withTabs === true),

      'readingList.add': ({ tabId }, win) => {
        const id = tabId ?? tabs.activeTabFor(win)?.id
        return id ? this.addTabToReadingList(id, win) : null
      },
      'readingList.removeTab': ({ tabId }, win) => this.removeTabFromReadingList(tabId, win),
      'readingList.remove': ({ id }) => this.readingList.remove(id),
      'readingList.setRead': ({ id, read }) => this.readingList.setRead(id, read),
      'readingList.markAllRead': () => this.readingList.markAllRead(),
      'readingList.open': ({ id, tabId, newTab, background }, win) =>
        this.openReadingEntry(id, tabId, win, { newTab, background }),
      'readingList.contextMenu': ({ id, ...anchor }, win) =>
        this.menus.showReadingListContextMenu(id, anchor, win),

      'import.sources': () => this.imports.sources(),
      'import.run': ({ source, kinds, primaryPassword }, win) =>
        this.imports.run(source, kinds, win, { primaryPassword }),
      'import.cancel': () => this.imports.cancel(),
      'import.dismiss': () => this.imports.dismiss(),
      'import.link': ({ source, on }) => this.linkedBrowsers.link(source, on),

      'download.pause': ({ id }) => this.downloads.pause(id),
      'download.resume': ({ id }) => this.downloads.resume(id),
      'download.cancel': ({ id }) => this.downloads.cancel(id),
      'download.showInFolder': ({ id }) => this.downloads.showInFolder(id),
      'download.open': ({ id }) => this.downloads.open(id),
      'download.remove': ({ id }) => this.downloads.remove(id),
      'download.removeCompleted': () => this.downloads.removeCompleted(),
      'download.clearCompleted': () => this.downloads.removeCompleted(),
      'download.retry': ({ id }) => this.downloads.retry(id),
      'download.acceptDanger': ({ id }) => this.downloads.acceptDanger(id),
      'download.discard': ({ id }) => this.downloads.discard(id),
      'download.setOpenWhenDone': ({ id, on }) => this.downloads.setOpenWhenDone(id, on),
      'download.deleteFile': ({ id }) => this.downloads.deleteFile(id),
      'download.exists': ({ id }) => this.downloads.exists(id),
      'download.chooseDirectory': (_args, win) => this.downloads.chooseDirectory(win),
      'download.directory': () => this.downloads.currentDirectory(),
      'download.openPanel': (_args, win) => {
        this.pages.open('downloads', undefined, win)
      },
      'download.dragOut': ({ id }, win) => {
        // Only a released file has a final path to hand to the OS; a quarantined one still waits.
        const item = this.downloads.item(id)
        if (item && item.state === 'completed' && !isQuarantined(item))
          platform.downloads.startFileDrag?.(item, win)
      },
      'download.openFolder': () => platform.downloads.openDownloadsFolder?.(),
      'download.contextMenu': ({ id, ...anchor }, win) =>
        this.menus.showDownloadContextMenu(id, anchor, win),

      'find.start': ({ tabId, text, forward, newSession }, win) => {
        const view = tabs.view(tabId)
        if (!view) return
        if (!text) {
          view.stopFind('clearSelection')
          win.findResult = null
          state.commitVolatile()
          return
        }
        this.find.remember(tabId, text)
        view.findInPage(text, forward, newSession)
      },
      'find.stop': ({ tabId, keepSelection }, win) => {
        tabs.view(tabId)?.stopFind(keepSelection ? 'keepSelection' : 'clearSelection')
        win.findResult = null
        state.commitVolatile()
      },

      'container.create': ({ name, color, icon }) => {
        const id = newId('container')
        state.model.containers.push({ id, name: name.trim() || 'Container', color, icon })
        state.commit()
        return id
      },
      'container.update': ({ id, patch }) => {
        const c = state.model.containers.find((x) => x.id === id)
        if (!c || id === DEFAULT_CONTAINER_ID) return
        Object.assign(c, patch)
        state.commit()
      },
      'container.delete': ({ id }) => {
        if (id === DEFAULT_CONTAINER_ID) return
        state.model.containers = state.model.containers.filter((c) => c.id !== id)
        for (const space of state.model.spaces)
          if (space.containerId === id) space.containerId = DEFAULT_CONTAINER_ID
        for (const tab of Object.values(state.model.tabs))
          if (tab.containerId === id) tab.containerId = DEFAULT_CONTAINER_ID
        void platform.sessions.clearContainerData(id)
        this.security.certificateExceptions.forgetContainer(id)
        state.commit()
      },
      'container.reorder': ({ id, index }) => {
        reorderContainer(state.model, id, index)
        state.commit()
      },

      'window.minimize': (_a, win) => win.host.minimize(),
      'window.toggleMaximize': (_a, win) =>
        win.host.isMaximized() ? win.host.unmaximize() : win.host.maximize(),
      'window.captionDoubleClick': (_a, win) => win.captionDoubleClick(),
      'window.close': (_a, win) => void this.requestWindowClose(win),
      'window.toggleFullscreen': (_a, win) => this.toggleFullscreen(win),
      'window.fullscreenInset': ({ bottom }, win) => win.setFullscreenInset(bottom),
      'window.formFactor': ({ formFactor }, win) => {
        if (win.formFactor === formFactor) return
        win.formFactor = formFactor
        // The page tabs follow the window's class: one the new layout is no tab in gives way to
        // its overlay there (a tablet's `zen://history` tab when the window narrows into the
        // phone class; a tablet profile's on a phone at the chrome's first report).
        this.pages.reconcileLayout(win)
      },
      'ui.surface': ({ surface, mounted }, win) => {
        if (mounted) win.surfaces.add(surface)
        else win.surfaces.delete(surface)
      },
      'window.new': (_a, win) => void this.openWindow('synced', win),
      'window.newUnsynced': (_a, win) => void this.openWindow('unsynced', win),
      'window.newPrivate': (_a, win) => void this.openWindow('private', win),
      'window.openUrl': ({ url, kind }, win) => this.openUrlInWindow(url, kind, win),
      'window.moveTabsToSpace': ({ spaceId }, win) => tabs.moveLocalTabsToSpace(win, spaceId),
      'window.setName': ({ name }, win) => win.setName(name),

      'page.screenshot': ({ tabId, fullPage }, win) =>
        this.actions.run(fullPage ? 'page.captureFullPage' : 'page.screenshot', {
          sourceTabId: tabId,
          win
        }),
      'page.capture': ({ tabId, mode, region, format }) =>
        this.capture.capture(tabId, { mode, region, format }),
      'page.viewport': ({ tabId }) => this.capture.viewport(tabId),
      'capture.copy': ({ dataUrl }) => this.capture.copy(dataUrl),
      'capture.save': ({ dataUrl, fileName, tabId }, win) =>
        this.capture.save(dataUrl, win, { fileName, tabId }),
      'capture.share': ({ dataUrl, tabId }, win) => this.capture.share(dataUrl, win, { tabId }),
      'page.print': ({ tabId }, win) => this.actions.run('page.print', { sourceTabId: tabId, win }),
      'page.printPreview': ({ tabId }, win) =>
        this.actions.run('page.printPreview', { sourceTabId: tabId, win }),
      'print.session': ({ tabId }) => this.print.session(tabId),
      'print.preview': ({ tabId, settings, pageCount }) =>
        this.print.preview(tabId, settings, pageCount ?? null),
      'print.run': ({ tabId, settings, pageCount }, win) =>
        this.print.run(tabId, settings, pageCount, win),
      'print.close': ({ tabId }) => this.print.close(tabId),
      'pdf.openWith': ({ tabId }) => this.pdf.openWith(tabId),
      'pdf.share': ({ tabId }) => this.pdf.share(tabId),
      'pdf.save': ({ tabId }) => this.pdf.save(tabId),
      'pdf.print': ({ tabId }) => this.pdf.print(tabId),
      'pdf.state': ({ tabId }) => this.pdf.report(tabId),
      'pdf.command': ({ tabId, command }) => this.pdf.command(tabId, command),
      'page.savePage': ({ tabId }, win) =>
        this.actions.run('page.savePage', { sourceTabId: tabId, win }),
      'page.viewSource': ({ tabId }, win) =>
        this.actions.run('page.viewSource', { sourceTabId: tabId, win }),
      'page.contextMenu': ({ tabId, linkURL, srcURL, x, y }, win) =>
        this.menus.showPageContextMenu(
          tabId,
          {
            x,
            y,
            linkURL,
            srcURL,
            mediaType: srcURL ? 'image' : 'none',
            selectionText: '',
            isEditable: false,
            misspelledWord: '',
            dictionarySuggestions: [],
            editFlags: {
              canUndo: false,
              canRedo: false,
              canCut: false,
              canCopy: false,
              canPaste: false,
              canDelete: false,
              canSelectAll: false
            }
          },
          win
        ),

      'menu.click': ({ menuId, itemId }) => platform.menus.activate?.(menuId, itemId),
      'menu.close': ({ menuId }) => platform.menus.dismiss?.(menuId),

      'boost.update': ({ domain, patch }) => this.boosts.update(domain, patch),
      'boost.remove': ({ domain }) => this.boosts.remove(domain),
      'boost.startZap': ({ tabId }) => this.boosts.startZap(tabId),
      'boost.stopZap': ({ tabId }) => this.boosts.stopZap(tabId),

      'reader.toggle': ({ tabId }, win) => this.reader.toggle(tabId, win),
      'reader.setPreferences': (patch) => this.reader.setPreferences(patch),

      'readAloud.start': ({ tabId, from }) => this.readAloud.start({ tabId, from }),
      'readAloud.toggle': () => this.readAloud.toggle(),
      'readAloud.pause': () => this.readAloud.pause(),
      'readAloud.resume': () => this.readAloud.resume(),
      'readAloud.stop': () => this.readAloud.stop(),
      'readAloud.next': () => this.readAloud.next(),
      'readAloud.previous': () => this.readAloud.previous(),
      'readAloud.seek': ({ sentenceIndex }) => this.readAloud.seek({ sentenceIndex }),
      'readAloud.setRate': ({ rate }) => this.readAloud.setRate({ rate }),
      'readAloud.setVoice': ({ voiceId, lang }) => this.readAloud.setVoice({ voiceId, lang }),
      'readAloud.setHighlight': ({ mode }) => this.readAloud.setHighlight({ mode }),
      'readAloud.voices': () => this.readAloud.voicesResult(),

      'selectionMenu.run': ({ tabId, id }) => this.selectionMenu.run(tabId, id),
      'selectionMenu.dismiss': ({ tabId }) => this.selectionMenu.dismiss(tabId),
      'selectionMenu.surfaceSize': ({ tabId, width, height, folded, room }) =>
        this.selectionMenu.surfaceSize(tabId, width, height, folded === true, room),
      'define.lookup': ({ term, lang }) => this.define.lookup(term, lang),

      'liveFolder.save': ({ folderId, name, config }, win) => {
        let id = folderId
        if (!id || !state.model.folders[id]) {
          const space = win.activeSpace()
          if (space.windowId) return ''
          const folder = createFolder(state.model, space.id, name.trim() || 'Live Folder', '📡')
          id = folder.id
        } else if (name.trim()) {
          state.model.folders[id].name = name.trim()
        }
        this.liveFolders.save(id, config)
        state.commit()
        return id
      },
      'liveFolder.refresh': ({ folderId }) => void this.liveFolders.refresh(folderId, true),
      'liveFolder.remove': ({ folderId }) => this.liveFolders.remove(folderId),

      'extension.add': (_a, win) => this.extensions.addFromDialog(win),
      'extension.installFromFile': (_a, win) => this.extensions.installFromFileDialog(win),
      'extension.installFromStore': ({ ref, store }, win) =>
        this.extensions.installFromStore(ref, store ?? null, win),
      'extension.installFromDrop': ({ paths }, win) => this.extensions.installFromDrop(paths, win),
      'extension.remove': ({ id }) => this.extensions.remove(id),
      'extension.setEnabled': ({ id, enabled }, win) =>
        this.extensions.setEnabled(id, enabled, win),
      'extension.setPinned': ({ id, pinned }) => this.extensions.setPinned(id, pinned),
      'extension.setToolbarPinned': ({ id, pinned }) =>
        this.extensions.setToolbarPinned(id, pinned),
      'extension.setAllowFileAccess': ({ id, allow }) =>
        this.extensions.setAllowFileAccess(id, allow),
      'extension.setNewTabOverride': ({ id, enabled }) =>
        this.extensions.setNewTabOverride(id, enabled),
      'extension.toggleSidePanel': ({ id }, win) => this.extensions.toggleSidePanel(id, win),
      'extension.closeSidePanel': (_a, win) => this.extensions.closeSidePanel(win),
      'extension.setAllowPrivate': ({ id, allowed }) =>
        this.extensions.setAllowPrivate(id, allowed),
      'extension.setAllowUserScripts': ({ id, allowed }) =>
        this.extensions.setAllowUserScripts(id, allowed),
      'extension.reload': ({ id }) => this.extensions.reload(id),
      'extension.clearErrors': ({ id }) => this.extensions.clearErrors(id),
      'extension.checkForUpdates': (_a, win) => this.extensions.checkForUpdates(win),
      'extension.update': ({ id }, win) => this.extensions.update(id, win),
      'extension.openOptions': ({ id }, win) => this.extensions.openOptions(id, win),
      'extension.openPopup': ({ id, anchor, bounds, radius }, win) =>
        this.extensions.openPopup(
          id,
          anchor,
          win,
          bounds ? { bounds, radius: radius ?? 12 } : undefined
        ),
      'extension.resizePopup': ({ bounds, visible }) =>
        this.extensions.resizePopup(bounds, visible),
      'extension.closePopup': () => this.extensions.closePopup(),
      'extension.actionContextMenu': ({ id, ...anchor }, win) =>
        this.menus.showExtensionActionMenu(id, win, anchor),
      'extension.actionMenuItems': ({ id }, win) => this.menus.extensionActionMenuItems(id, win),
      'extension.actionMenuClick': ({ id, itemId }) =>
        this.menus.runExtensionActionMenuItem(id, itemId),
      'extension.confirmInstall': ({ requestId, accept }) =>
        this.extensions.respondPrompt(requestId, accept),
      'extension.respondPermissionRequest': ({ requestId, accept }) =>
        this.extensions.respondPrompt(requestId, accept),

      'mod.add': ({ name, css, source }) => this.mods.add(name, css, source ?? null).id,
      'mod.update': ({ id, patch }) => this.mods.update(id, patch),
      'mod.remove': ({ id }) => this.mods.remove(id),
      'mod.importFile': (_a, win) => this.mods.importFile(win),
      'mod.importUrl': ({ url }, win) => this.mods.importUrl(url, win),

      'sync.chooseFolder': (_a, win) => this.sync.chooseFolder(win),
      'sync.setup': (opts, win) => this.sync.setup(opts, win),
      'sync.setScope': (patch) => this.sync.setScope(patch),
      'sync.setDeviceName': ({ name }) => this.sync.setDeviceName(name),
      'sync.setFolder': ({ folder }, win) => this.sync.setFolder(folder, win),
      'sync.now': () => this.sync.syncNow(),
      'sync.confirmMerge': ({ merge }) => this.sync.confirmMerge(merge),
      'sync.disconnect': ({ wipeRemote }) => this.sync.disconnect(wipeRemote),
      'sync.linkCode': (_a, win) => this.sync.linkCode(win),
      'sync.stopSharing': () => this.sync.stopSharing(),
      'sync.link': ({ code, deviceName, scope }, win) =>
        this.sync.link(code, deviceName, scope, win),
      'sync.openPairing': (_a, win) => this.sync.openPairing(win),
      'sync.closePairing': () => this.sync.closePairing(),
      'sync.decidePairing': ({ allow }) => this.sync.decidePairing(allow),
      'sync.findNearby': () => this.sync.findNearby(),
      'sync.joinNearby': ({ url, deviceName, scope }, win) =>
        this.sync.joinNearby(url, deviceName, scope, win),
      'sync.cancelJoin': () => this.sync.cancelJoin(),
      'sync.testWebDav': (credentials) => this.sync.testWebDav(credentials),
      'sync.setWebDavPassword': ({ password }) => this.sync.setWebDavPassword(password),
      'sync.accountSignIn': (_a, win) => this.sync.startAccountLink(win),
      'sync.accountCancel': () => this.sync.cancelAccountLink(),
      'sync.accountSignOut': () => this.sync.signOutAccount(),
      'sync.tabsFromDevices': () => this.sync.tabsFromDevices(),
      'sync.sendTab': (opts, win) => this.sync.sendTab(opts, win),

      'agent.disconnect': ({ id }) => this.agents.disconnect(id),
      'agent.release': ({ claimId }) => this.agents.releaseAway(claimId),
      'agent.setMode': ({ id, mode }) => this.agents.setMode(id, mode),
      'agent.releaseTab': ({ tabId }) => this.agents.releaseTab(tabId),
      'agent.forget': ({ name }) => this.agents.forget(name),
      'agent.regenerateToken': () => this.agents.regenerateToken(),
      'agent.installSkill': ({ targets }) => this.agents.installSkill(targets),
      'agent.uninstallSkill': ({ targets }) => this.agents.uninstallSkill(targets),
      'agent.refreshSkill': () => this.agents.refreshSkill(),
      'agent.setup': () => this.agents.setupAgents(),
      'agent.removeSetup': () => this.agents.removeAgentSetup(),

      'updates.check': () => this.updates.check({ manual: true }),
      'updates.download': () => this.updates.download(),
      'updates.install': (_a, win) => this.updates.install(win),
      'updates.cancel': () => this.updates.cancel(),
      'updates.openRelease': (_a, win) => this.updates.openRelease(win),

      'managed.status': () => this.managed.ensure(),

      'passwords.unlock': ({ passphrase }) => this.passwords.unlock(passphrase),
      'passwords.lock': () => this.passwords.lock(),
      'passwords.reset': () => this.passwords.reset(),
      'passwords.setPassphrase': ({ passphrase, current }, win) =>
        this.passwords.setPassphrase(passphrase, current, win),
      'passwords.list': ({ query }) => this.passwords.list(query),
      'passwords.reveal': ({ id, passphrase }, win) => this.passwords.reveal(id, passphrase, win),
      'passwords.copy': ({ id, field, passphrase }, win) =>
        this.passwords.copy(id, field, passphrase, win),
      'passwords.add': (input) => this.passwords.add(input),
      'passwords.update': ({ id, patch }) => this.passwords.update(id, patch),
      'passwords.remove': ({ id }, win) => this.passwords.remove(id, win),
      'passwords.restore': ({ id }) => this.passwords.restore(id),
      'passwords.neverSaveAdd': ({ domain }) => this.passwords.neverSaveAdd(domain),
      'passwords.neverSaveRemove': ({ domain }) => this.passwords.neverSaveRemove(domain),
      'passwords.generate': ({ options, domain }) => this.passwords.generate(options, domain),
      'passwords.checkupRun': () => this.passwords.runCheckup(),
      'passwords.checkupCancel': () => this.passwords.cancelCheckup(),
      'passwords.leakRespond': ({ id, action }, win) => this.passwords.leakRespond(id, action, win),
      'passwords.import': ({ conflict }, win) => this.passwords.import(conflict, win),
      'passwords.export': ({ passphrase }, win) => this.passwords.export(passphrase, win),
      'blocking.updateLists': ({ id }) => this.blocking.updateLists(id),
      'blocking.setEnabled': ({ enabled }) => this.blocking.setEnabled(enabled),
      'blocking.setSiteException': ({ site, excepted }) =>
        this.blocking.setSiteException(site, excepted),
      'protection.updateFeeds': ({ id }) => this.protection.safeBrowsing.refresh(id),
      'protection.forgetPlaintext': ({ host }) => this.protection.forgetPlaintext(host),
      'protection.checkApiKey': ({ key }) => this.protection.safeBrowsing.checkKey(key),
      'protection.checkResolver': ({ url }) => this.protection.checkResolver(url),
      'protection.openPrivateDnsSettings': (_a, win) => this.openPrivateDnsSettings(win),
      'performance.releaseBackgroundWork': () => this.background.release(),
      'translate.page': ({ tabId, target, source }) =>
        this.translate.translatePage(tabId, { target, source }),
      'translate.revert': ({ tabId }) => this.translate.revert(tabId),
      'translate.dismiss': ({ tabId }) => this.translate.dismiss(tabId),
      'translate.offer': ({ tabId }) => this.translate.offer(tabId),
      'translate.retarget': ({ tabId, source, target }) =>
        this.translate.retarget(tabId, { source, target }),
      'translate.menu': ({ tabId, x, y }, win) =>
        this.menus.showTranslateMenu(
          tabId,
          x !== undefined && y !== undefined ? { x, y } : undefined,
          win
        ),
      'translate.showSelection': ({ tabId, text, x, y }, win) =>
        this.translate.showSelection(
          tabId,
          text,
          x !== undefined && y !== undefined ? { x, y } : null,
          win
        ),
      'translate.selection': ({ tabId, text, target }) =>
        this.translate.translateSelection(tabId, { text, target }),
      'translate.reader': ({ tabId, target, source }) =>
        this.translate.translateReader(tabId, { target, source }),
      'translate.readerShowOriginal': ({ tabId, original }) =>
        this.translate.showReaderOriginal(tabId, original),
      'translate.setPreferences': (patch) => this.translate.setPreferences(patch),
      'translate.setLanguageRule': ({ language, rule }) =>
        this.translate.setLanguageRule(language, rule),
      'translate.setSiteRule': ({ tabId, never }) => this.translate.setSiteRule(tabId, never),
      'translate.downloadModel': ({ from, to }) => this.translate.downloadModel({ from, to }),
      'translate.removeModel': ({ from, to }) => this.translate.removeModel({ from, to }),
      'translate.models': () => this.translate.modelInfo(),
      'translate.engineResponse': (response) => this.translate.onRelayResponse(response),

      'spellcheck.setEnabled': ({ enabled }) => this.spellcheck.setEnabled(enabled),
      'spellcheck.setLanguage': ({ code, on }) => this.spellcheck.setLanguage(code, on),
      'spellcheck.words': () => this.spellcheck.words(),
      'spellcheck.addWord': ({ word }) => this.spellcheck.addWord(word),
      'spellcheck.removeWord': ({ word }) => this.spellcheck.removeWord(word),
      'spellcheck.openKeyboardSettings': () => this.spellcheck.openKeyboardSettings(),
      'webapp.openInstall': ({ tabId }, win) => this.webApps.openInstall(tabId, win),
      'webapp.pin': ({ tabId, title, openAsWindow }, win) =>
        this.webApps.pin(tabId, title, win, openAsWindow),
      'webapp.cancelInstall': ({ tabId }) => this.webApps.cancelInstall(tabId),
      'webapp.bannerShown': ({ tabId, visible }) => this.webApps.bannerShown(tabId, visible),
      'webapp.dismissBanner': ({ tabId, reason }) => this.webApps.dismissBanner(tabId, reason),
      'webapp.launch': ({ appId }, win) => this.webApps.launch(appId, win),
      'webapp.uninstall': ({ appId }) => this.webApps.uninstall(appId),

      'onboarding.complete': ({ searchEngineId, colorScheme, essentials }, win) => {
        if (isPickableSearchEngine(state.searchEngines, searchEngineId)) {
          state.settings.searchEngineId = searchEngineId
          // The default active (settings-43), as in `updateSettings`: a synced list can carry
          // the flag on the engine the first run picks.
          if (state.settings.searchEngines)
            state.settings.searchEngines = withDefaultSearchEngineActive(
              state.settings.searchEngines,
              searchEngineId
            )
        }
        state.settings.colorScheme = colorScheme
        this.setThemeSource(colorScheme)
        state.settings.onboardingDone = true
        // The pages the tour held back come in now. Under the tour a window loads nothing on
        // its own (`onChromeReady`, `onWindowFocused`: the claim waits on this flag), and the
        // tour's end below opens a tab only where the new tab page is served – on a host
        // without it (the phone) a restored page tab stayed unloaded, no view to place, until
        // the next focus. The desktop's boot tab was loaded and claimed at its activation, so
        // this finds it owned and moves nothing; the crash offer's hold is kept as at boot.
        if (!this.session.holdsPages()) tabs.claimVisible(win)
        for (const url of essentials) {
          const known = ONBOARDING_ESSENTIALS.find((e) => e.url === url)
          if (!known) continue
          // Essentials chosen during onboarding stay unloaded until clicked (privacy).
          const tab = tabs.createTab(
            {
              url: known.url,
              essential: true,
              active: false,
              load: false
            },
            win
          )
          tab.title = known.title
        }
        this.defaultBrowser.onOnboardingDone()
        state.commit()
        // The tour ends in a new tab. The window came up on one already – a first boot opens
        // the new tab page (`ensureFirstTab`) – and the tour ends on it rather than beside it:
        // the same announcement a fresh tab makes, after the state that puts the tour away.
        const active = tabs.activeTabFor(win)
        if (active && isEmptyTabUrl(active.url) && !this.extensions.newTabUrl())
          state.afterBroadcast(() => this.revealFreshTab(active, win))
        else this.openNewTab(win)
      },

      'searchChoice.choose': ({ engineId }, win) => {
        if (this.chooseSearchEngine(engineId)) this.afterSearchChoice(win)
      },
      'searchChoice.skip': (_, win) => {
        // Nothing is written: the screen waits for the next run (Chrome's choice screen comes
        // back until it is answered). Settings' ask, if one was pending, is answered by the skip.
        state.searchChoiceSession.skipped = true
        state.searchChoiceSession.askAgain = false
        state.commitVolatile()
        this.afterSearchChoice(win)
      },
      'searchChoice.askAgain': () => {
        state.searchChoiceSession.askAgain = true
        state.searchChoiceSession.skipped = false
        state.commitVolatile()
      },

      'defaultBrowser.request': ({ source }) => this.defaultBrowser.request(source),
      'defaultBrowser.dismiss': ({ prompt }) => this.defaultBrowser.dismiss(prompt),
      'defaultBrowser.refresh': () => this.defaultBrowser.refresh()
    }
  }

  /**
   * The choice screen's "Set as default" (W6-2): the picked engine – one of the list shown for
   * the region (`searchChoiceListRegion`), or nothing happens – becomes the default (active, as
   * `updateSettings` makes a default), and the device's record is written – for the region the
   * list was shown for (`searchChoiceShownFor`) – so the screen is not owed again. An engine of
   * the screen's that is not shipped is copied into the user's list
   * first, the registry's entry as it is (`id`, `name`, `searchUrl`, `suggestUrl`, `keyword`,
   * `glyph`, `favicon` – the engine's documented icon address, a reference and never the
   * picture) with `source: 'custom'`: the id resolves on every device the profile syncs to,
   * the phone draws its icon from the address as it draws any added engine's, and Settings ›
   * Search lists it under Added.
   */
  private chooseSearchEngine(engineId: string): boolean {
    const state = this.state
    const engine = searchChoiceEngine(engineId)
    const region = searchChoiceListRegion(state.searchChoiceRegion, state.settings.searchChoice)
    if (!engine || !isSearchChoiceEngine(engineId, region)) return false
    if (!state.searchEngines.some((e) => e.id === engineId)) {
      state.settings.searchEngines = [
        ...(state.settings.searchEngines ?? []),
        { ...engine, source: 'custom' }
      ]
    }
    state.settings.searchEngineId = engineId
    if (state.settings.searchEngines)
      state.settings.searchEngines = withDefaultSearchEngineActive(
        state.settings.searchEngines,
        engineId
      )
    state.settings.searchChoice = searchChoiceRecord(
      engineId,
      searchChoiceShownFor(state.searchChoiceRegion, state.settings.searchChoice),
      Date.now()
    )
    state.searchChoiceSession.askAgain = false
    state.searchChoiceSession.skipped = false
    state.commit()
    return true
  }

  /**
   * The screen standing on its own – after the tour, over the first run's new tab – goes with
   * the answer; the tab under it is announced again as the tour's end announces its
   * (`onboarding.complete`), so the URL bar the screen held back comes up. Inside the tour the
   * tour's own end does this; over a Settings page there is no fresh tab to announce.
   */
  private afterSearchChoice(win: ZenWindow): void {
    if (!this.state.settings.onboardingDone) return
    const active = this.tabs.activeTabFor(win)
    if (active && isEmptyTabUrl(active.url) && !this.extensions.newTabUrl())
      this.state.afterBroadcast(() => this.revealFreshTab(active, win))
  }

  updateSettings(patch: SettingsPatch, win: ZenWindow): void {
    const s = this.state.settings
    const before = {
      glance: s.glanceEnabled,
      trigger: s.glanceTrigger,
      thirdParty: s.thirdPartyOnPinned,
      appIcon: s.appIcon,
      colorScheme: s.colorScheme,
      windowSync: s.windowSync,
      resources: JSON.stringify(s.resources),
      unload: `${s.unloadEnabled}:${s.unloadTimeoutMinutes}:${s.unloadExcludedDomains.join(',')}`,
      inactiveTabs: `${s.inactiveTabsArchiveDays}:${s.inactiveTabsAutoClose}`,
      agents: JSON.stringify(s.agents),
      updates: JSON.stringify(s.updates),
      blocking: s.blocking,
      privacy: JSON.stringify(s.privacy),
      preloadPages: s.preloadPages,
      autoRevokeUnusedPermissions: s.autoRevokeUnusedPermissions !== false,
      autofill: `${JSON.stringify(s.passwords)}${JSON.stringify(s.autofill)}`,
      spellcheck: JSON.stringify(s.spellcheck),
      reader: JSON.stringify(s.reader),
      readAloud: JSON.stringify(s.readAloud),
      fonts: JSON.stringify(s.fonts),
      languages: s.languages.join(','),
      caretBrowsing: s.caretBrowsing === true,
      selectionMenu: s.showSelectionMenu !== false,
      proxy: JSON.stringify(s.proxy)
    }
    for (const [key, value] of Object.entries(patch)) {
      if (value === undefined) continue
      if (key === 'compactMode' && value && typeof value === 'object') {
        const cm = value as Partial<Settings['compactMode']>
        if (cm.enabled !== undefined && cm.enabled !== win.compactEnabled)
          this.setCompactMode(win, cm.enabled)
        Object.assign(s.compactMode, cm)
      } else if (key === 'resources' && value && typeof value === 'object') {
        const incoming = value as Partial<Settings['resources']>
        s.resources = sanitizeResourceSettings({
          ...s.resources,
          ...incoming,
          process: { ...s.resources.process, ...(incoming.process ?? {}) }
        })
      } else if (key === 'agents' && value && typeof value === 'object') {
        s.agents = sanitizeAgentSettings({ ...s.agents, ...(value as Partial<Settings['agents']>) })
      } else if (key === 'updates' && value && typeof value === 'object') {
        s.updates = sanitizeUpdateSettings({
          ...s.updates,
          ...(value as Partial<Settings['updates']>)
        })
      } else if (key === 'appIcon') {
        s.appIcon = sanitizeAppIcon(value)
      } else if (key === 'phoneBar') {
        s.phoneBar = sanitizePhoneBar(value)
      } else if (key === 'menuOrder') {
        // The sheet's Done sends the keys in the user's order; its Reset sends the empty list,
        // STORED as the setting's value (the default order, stated) rather than deleting the
        // key: so the reset persists and reaches the peers as an edit of a key their records
        // read, where a record without the key says nothing (`core/sync/records.ts`). A list is
        // kept sanitised, empty when nothing in it is valid; anything but a list changes
        // nothing – a malformed patch must not read as the Reset and throw a saved order away.
        const order = sanitizeMenuOrder(value)
        if (order !== undefined) s.menuOrder = order
      } else if (key === 'homepage' && value && typeof value === 'object') {
        // A one-key patch (the picker's `mode`) keeps the address; the address is normalised.
        s.homepage = sanitizeHomepage({
          ...s.homepage,
          ...(value as Partial<Settings['homepage']>)
        })
      } else if (key === 'startup' && value && typeof value === 'object') {
        // A one-key patch (the mode choice) keeps the pages; the pages come back web addresses
        // alone, each once, capped (`core/startup.ts`) – the list rows' edits included.
        s.startup = sanitizeStartupSettings({
          ...s.startup,
          ...(value as Partial<Settings['startup']>)
        })
      } else if (key === 'passwords' && value && typeof value === 'object') {
        s.passwords = sanitizePasswordSettings({
          ...s.passwords,
          ...(value as Partial<Settings['passwords']>)
        })
      } else if (key === 'autofill' && value && typeof value === 'object') {
        s.autofill = sanitizeAutofillSettings({
          ...s.autofill,
          ...(value as Partial<Settings['autofill']>)
        })
      } else if (key === 'defaultBrowserPromo' && value && typeof value === 'object') {
        s.defaultBrowserPromo = sanitizePromoState({
          ...s.defaultBrowserPromo,
          ...(value as Partial<Settings['defaultBrowserPromo']>)
        })
      } else if (key === 'iph' && value && typeof value === 'object') {
        // A one-bubble patch (the tab switcher's stamp or `shown`) keeps the other bubbles'
        // records; every record comes back sanitised (TB-19, `shared/iph.ts`).
        s.iph = sanitizeIphState({ ...s.iph, ...(value as Partial<Settings['iph']>) })
      } else if (key === 'blocking' && value && typeof value === 'object') {
        s.blocking = sanitizeBlockingSettings({
          ...s.blocking,
          ...(value as Partial<Settings['blocking']>)
        })
      } else if (key === 'pageControls' && value && typeof value === 'object') {
        this.pageControls.update(value as Partial<Settings['pageControls']>)
      } else if (key === 'shortcutPreset') {
        if (isShortcutPreset(value)) s.shortcutPreset = value
      } else if (key === 'devtoolsDock') {
        s.devtoolsDock = sanitizeDevtoolsDock(value, s.devtoolsDock)
      } else if (key === 'searchEngines') {
        // The user's engines whole (a Settings row sends the edited list); the default is kept.
        const keep =
          typeof patch.searchEngineId === 'string' ? patch.searchEngineId : s.searchEngineId
        s.searchEngines = sanitizeSearchEngines(value, keep)
      } else if (key === 'privacy' && value && typeof value === 'object') {
        s.privacy = sanitizePrivacySettings({
          ...s.privacy,
          ...(value as Partial<Settings['privacy']>)
        })
      } else if (key === 'preloadPages') {
        s.preloadPages = sanitizePreloadPages(value)
      } else if (key === 'clearBrowsingDataRange') {
        // The dialog's Delete sends the range it deleted with; anything else reads the last hour.
        s.clearBrowsingDataRange = sanitizeClearBrowsingDataRange(value)
      } else if (key === 'spellcheck' && value && typeof value === 'object') {
        s.spellcheck = sanitizeSpellcheck({
          ...s.spellcheck,
          ...(value as Partial<Settings['spellcheck']>)
        })
      } else if (key === 'reader' && value && typeof value === 'object') {
        s.reader = sanitizeReaderPreferences({
          ...s.reader,
          ...(value as Partial<Settings['reader']>)
        })
      } else if (key === 'fonts' && value && typeof value === 'object') {
        // A one-row patch (`size: 20`) keeps the other fonts; every value is brought in range.
        s.fonts = sanitizeFontSettings({ ...s.fonts, ...(value as Partial<Settings['fonts']>) })
      } else if (key === 'languages') {
        // The list whole, canonical and deduplicated; nothing valid leaves the current one
        // standing (Chrome keeps the last language from being removed).
        s.languages = sanitizeLanguages(value, s.languages)
      } else if (key === 'newTab' && value && typeof value === 'object') {
        // A one-section patch (`modules: { greeting: true }`) must not drop the other sections.
        const incoming = value as Partial<Settings['newTab']>
        s.newTab = sanitizeNewTabSettings({
          ...s.newTab,
          ...incoming,
          modules: { ...s.newTab.modules, ...incoming.modules }
        })
      } else if (key === 'downloads' && value && typeof value === 'object') {
        // The block is partial: a one-key patch from a Settings row must not drop the others.
        // `askWhereToSave` keeps living at the top level (the resolver reads it from there).
        const incoming = value as Partial<DownloadSettings>
        const { askWhereToSave, ...rest } = incoming
        s.downloads = { ...s.downloads, ...rest }
        if (typeof askWhereToSave === 'boolean') s.askWhereToSave = askWhereToSave
      } else if (key === 'toolbarPins') {
        // The Customise toolbar dialog writes the whole record; only known controls' folds stay.
        s.toolbarPins = sanitizeToolbarPins(value)
      } else if (key === 'gameBestScore') {
        // Roll's best (ERR-03): a whole number in the meter's range, else nothing (`GameService`).
        s.gameBestScore = sanitizeGameBestScore(value)
      } else if (key === 'proxy' && value && typeof value === 'object') {
        s.proxy = sanitizeAppProxySettings({
          ...s.proxy,
          ...(value as Partial<Settings['proxy']>)
        })
      } else {
        ;(s as unknown as Record<string, unknown>)[key] = value
      }
    }
    s.sidebarWidth = Math.max(160, Math.min(520, s.sidebarWidth))
    s.splitEdgeZones = s.splitEdgeZones !== false
    s.motionScale = sanitizeMotionScale(s.motionScale)
    s.useSystemAccent = s.useSystemAccent === true
    s.autoRevokeUnusedPermissions = s.autoRevokeUnusedPermissions !== false
    // On only by the switch (settings-29): Chrome 152's effective default is off, after
    // `MigrateHoverCardMemoryPref`; anything but `true` reads off, as `BrowserState.load` reads it.
    s.hoverCardMemoryUsage = s.hoverCardMemoryUsage === true
    s.unloadTimeoutMinutes = sanitizeUnloadTimeout(s.unloadTimeoutMinutes)
    s.inactiveTabsArchiveDays = sanitizeArchiveDays(s.inactiveTabsArchiveDays)
    s.inactiveTabsAutoClose = s.inactiveTabsAutoClose !== false
    s.essentialsMax = Math.max(1, Math.min(24, Math.round(s.essentialsMax)))
    // A default the profile no longer has an engine for (removed, or named by a peer's build that
    // knows more engines), or an extension's engine (the default only through the extension's
    // `is_default`, as in Chrome), falls back to the shipped default; suggestions keep working.
    if (!isPickableSearchEngine(this.state.searchEngines, s.searchEngineId))
      s.searchEngineId = DEFAULT_SETTINGS.searchEngineId
    // An engine made the default while deactivated (the phone's sheet offers Make default on
    // every engine; a peer's list can carry the flag) comes back to the omnibox as it takes the
    // default, as Chrome activates an engine made default (settings-43): the default's shortcut
    // answers, and `setActive` keeps it from being deactivated again while it is the default.
    if (s.searchEngines)
      s.searchEngines = withDefaultSearchEngineActive(s.searchEngines, s.searchEngineId)
    // The flags every live page holds (`PageFlags`): re-sent when one of them changed – the
    // mini menu's among them, so a page installs or drops its selection reporter with the
    // setting (`shared/selectionScript`; the model's own clear is below).
    if (
      before.glance !== s.glanceEnabled ||
      before.trigger !== s.glanceTrigger ||
      before.thirdParty !== s.thirdPartyOnPinned ||
      before.selectionMenu !== (s.showSelectionMenu !== false)
    ) {
      this.tabs.broadcastPageFlags()
    }
    if (before.colorScheme !== s.colorScheme) this.setThemeSource(s.colorScheme)
    if (before.windowSync !== s.windowSync) {
      // Leaving "pinned only" shares every tab again; entering it keeps existing tabs shared.
      if (s.windowSync !== 'pinned')
        for (const tab of Object.values(this.state.model.tabs))
          if (tab.spaceId && !this.state.model.localSpaces[tab.spaceId]) tab.windowId = null
    }
    if (
      before.resources !== JSON.stringify(s.resources) ||
      before.unload !==
        `${s.unloadEnabled}:${s.unloadTimeoutMinutes}:${s.unloadExcludedDomains.join(',')}`
    ) {
      this.governor.onSettingsChanged()
    }
    if (before.inactiveTabs !== `${s.inactiveTabsArchiveDays}:${s.inactiveTabsAutoClose}`)
      this.inactiveTabs.onSettingsChanged()
    if (before.agents !== JSON.stringify(s.agents)) this.agents.onSettingsChanged()
    if (before.updates !== JSON.stringify(s.updates)) this.updates.onSettingsChanged()
    if (before.appIcon !== s.appIcon) this.platform.app.setAppIcon?.(s.appIcon)
    if (before.blocking !== s.blocking) this.blocking.onSettingsChanged()
    if (before.privacy !== JSON.stringify(s.privacy) || before.preloadPages !== s.preloadPages)
      this.protection.onSettingsChanged()
    if (before.autoRevokeUnusedPermissions !== s.autoRevokeUnusedPermissions)
      this.unusedPermissions.onSettingsChanged()
    if (before.autofill !== `${JSON.stringify(s.passwords)}${JSON.stringify(s.autofill)}`)
      this.autofill.onSettingsChanged()
    if (before.spellcheck !== JSON.stringify(s.spellcheck)) this.spellcheck.onSettingsChanged()
    if (before.reader !== JSON.stringify(s.reader)) this.reader.onPreferencesChanged()
    if (before.readAloud !== JSON.stringify(s.readAloud)) this.readAloud.onSettingsChanged()
    if (before.fonts !== JSON.stringify(s.fonts)) this.pageFonts.onSettingsChanged()
    if (before.languages !== s.languages.join(',')) this.languages.onSettingsChanged()
    if (before.caretBrowsing !== (s.caretBrowsing === true)) this.caretBrowsing.onSettingsChanged()
    if (before.selectionMenu !== (s.showSelectionMenu !== false))
      this.selectionMenu.onSettingsChanged()
    if (before.proxy !== JSON.stringify(s.proxy)) this.platform.sessions.applyUserProxy?.(s.proxy)
    this.state.commit()
  }

  /**
   * Hand the appearance to the host's engine (CT-23): `nativeTheme.themeSource` on the desktop,
   * the app's night mode on Android, so every page's `prefers-color-scheme` follows Zenium's
   * Light / Dark / System. Once per value: the boot, a Settings row and a sync merge all come
   * through here, and the chrome keeps deriving its own theme from the setting (`systemDark`
   * is read for `system` alone), so the engine's answer never feeds back into the choice.
   *
   * The engine's reading (`shouldUseDarkColors`) follows the source it was given – under
   * `dark` it says dark whatever the OS does – so it is re-read here, in the same turn, and
   * the chrome coming back to `system` reads the OS at once rather than the engine's last word
   * (the `updated` event, which would correct it, arrives a turn later).
   */
  private setThemeSource(scheme: ColorScheme): void {
    if (!this.platform.theme || this.themeSource === scheme) return
    this.themeSource = scheme
    this.platform.theme.setSource(scheme)
    this.state.systemDark = this.platform.theme.systemDark()
  }

  /** Cycle spaces relative to a window's current one. */
  cycleSpaceIn(win: ZenWindow, delta: number): void {
    if (win.localSpace) return
    this.tabs.switchSpace(cycleSpace(this.state.model, delta, win.activeSpaceId).id, win)
  }
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, Number.isFinite(v) ? v : 0.5))
}

/**
 * The sleeping-tabs timeout in minutes, half a minute to a day in half-minute steps: Edge's
 * ladder starts at 30 seconds, so a half is the smallest value that is stored.
 */
function sanitizeUnloadTimeout(minutes: number): number {
  if (!Number.isFinite(minutes)) return DEFAULT_SETTINGS.unloadTimeoutMinutes
  return Math.max(0.5, Math.min(24 * 60, Math.round(minutes * 2) / 2))
}
