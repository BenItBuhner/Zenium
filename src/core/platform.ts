/**
 * The seam between Zen's browser core and the host it runs on.
 *
 * The core (`src/core`) owns every behaviour the user can observe – tabs, spaces, split views,
 * Glance, windows, shortcuts, history, downloads, Boosts, Reader View, Live Folders, Mods – and
 * talks to the outside world only through the interfaces in this file. Electron implements them
 * with `BrowserWindow`/`WebContentsView`/`Menu`/`dialog` (`src/main/platform`); Android implements
 * them with a Kotlin host reached over a JS bridge (`src/android`). Nothing in `src/core` may
 * import from `electron`, `node:*` or the DOM.
 */
import type {
  AgentDialogPolicy,
  AgentClientsStatus,
  AgentSkillStatus,
  AppLinkState,
  AppWindowInfo,
  CertificateDetails,
  ClipboardPeekKind,
  ClipboardReadItems,
  ColorScheme,
  ContentCover,
  DevtoolsDock,
  DownloadItem,
  EventName,
  Events,
  ExtensionInfo,
  ExtensionUpdateCheck,
  HapticKind,
  HostCapabilities,
  ImageThumbnailBounds,
  KeyBinding,
  LongCapture,
  LongCaptureCrop,
  MenuDeviceMark,
  MenuGlyph,
  MenuGroupMark,
  MenuHeader,
  NavigationSnapshot,
  NewTabPageAction,
  NewTabPageCommand,
  NewTabPageState,
  PageDialogAnswered,
  PageDialogResponse,
  PageRules,
  PermissionPrompt,
  PermissionPromptAnswer,
  Platform as PlatformOs,
  ProxySettingsDoor,
  Rect,
  ResourceSnapshot,
  SavePageFormat,
  ScreenCaptureSource,
  ScreenshotSaved,
  SharePanelAction,
  SharePayload,
  Shortcut,
  ShortcutAction,
  SidePanelInfo,
  Suggestion,
  SyncDeviceKind,
  SyncDeviceTabs,
  SyncScope,
  SyncLinkCodeResult,
  SyncLinkResult,
  SyncSetupRefusal,
  SyncStatus,
  SyncTransportKind,
  Tab,
  TaskKind,
  ThumbnailPicture,
  WebDavProbe,
  WebDavSyncCredentials,
  WindowChrome,
  WindowMaterial
} from '../shared/types'
import type { AppIconId } from '../shared/appIcon'
import type { AppProxySettings } from '../shared/appProxy'
import type { BlockedRequestSource } from './blocking/report'
import type { PageViewport } from '../shared/capture'
import type { ContentRules } from '../shared/contentRules'
import type { DisplayMode } from '../shared/displayMode'
import type { PageFontSettings } from '../shared/fonts'
import type { FormsCommand, FormsEvent } from '../shared/forms'
import type { PageHint } from '../shared/fullscreenHint'
import type { QuitHoldPanel } from '../shared/quitHoldPanel'
import type { CaptionColors } from '../shared/theme'
import type { KeyInput } from '../shared/shortcuts'
import type { SiteCertificate, SiteCookie } from '../shared/siteInfo'
import type { PortableCookie } from '../shared/portableCookie'
import type { NearbyDoor, PairResponse } from './sync/pairing'
import type { ChromiumBrowser } from './import/locations'
import type {
  ByteSource,
  EngineAssets,
  EngineRelayResponse,
  EngineTransport
} from '../shared/translateEngine'
import type {
  UpdateAsset,
  UpdateProgress,
  UpdateRelease,
  UpdateSourceOverride,
  UpdateTarget
} from '../shared/updates'
import type { ManagedStatus } from '../shared/managed'
import type { QrStartOutcome } from '../shared/qrScan'
import type { InterstitialAction } from '../shared/interstitial'
import type { PdfRenderOptions, PrinterDescription, PrintJobOptions } from '../shared/print'
import type { PdfViewerReport } from '../shared/pdfViewerProtocol'
import type {
  MediaReport,
  MediaSessionAction,
  MediaSessionHostMessage,
  MediaSessionInfo
} from '../shared/mediaSession'
import type { NotificationHostMessage, NotificationPageRequest } from '../shared/notifications'
import type { ReadAloudHostMessage, ReadAloudVoice } from '../shared/readAloud'
import type { TextFragmentHostMessage } from '../shared/textFragmentScript'
import type { FocusEdge, FocusEdgeHostMessage } from '../shared/focusEdge'
import type { LookalikeVerdict, PrivacyFlags, SafeBrowsingHit } from '../shared/privacy'

/** The lookalike check's bundled tables (`resources/lookalikes/manifest.json` names the files). */
export type LookalikeTableName = 'tranco-top' | 'confusables'
import type { RawWebAppManifest, ShortcutIconKind, WebAppDisplay } from '../shared/webApp'
import type { VoiceStartOutcome } from '../shared/voice'
import type { SpellcheckDictionaryStatus } from '../shared/spellcheck'
import type { GeoPosition, GeolocationErrorCode, WifiAccessPoint } from '../shared/geolocation'
import type { ShareFile, ShareOutcome } from '../shared/share'
import type { ToolbarControl } from '../shared/toolbarPins'
import type { ImageFetchResult, ImagePost, ImageResource } from '../shared/imageUpload'
import type { Browser } from './browser'
import type { ZenWindow } from './window'
import type { AgentHttpRequest, AgentHttpResponse } from './agent/http'
import type { BackgroundWorkerHandle } from './background/work'
import type { RuleSet } from './blocking/rules'
import type { StartupOverride } from './startup'
import type { ExtensionSyncSource, SyncedExtensionData } from './sync/records'

export interface PlatformInfo {
  os: PlatformOs
  version: string
  /**
   * The OS's languages (BCP 47), the UI locale first: what a profile without a preferred
   * languages list of its own starts from (`defaultLanguages`, CT-41). Hosts that leave it out
   * start such a profile from English.
   */
  locales?: readonly string[]
  /**
   * The OS's region (ISO 3166-1 alpha-2, upper case; Electron's `app.getLocaleCountryCode()`),
   * null when the OS does not say: what the EEA's search-engine choice screen is gated on
   * (`core/searchChoice.ts`, W6-2). A host may put a tester's override here (`--zen-region=DE`,
   * `ZEN_REGION`) in the OS's place. Hosts that leave it out are never in the EEA.
   */
  region?: string | null
}

// ---------------------------------------------------------------------------
// Persistence
// ---------------------------------------------------------------------------

/** Raw text storage for the JSON stores (one document per name). */
/** How a document is written. */
export interface StoreWriteOptions {
  /**
   * Keep the previous version as `<name>.bak` (rolling: every write moves the document that was
   * there aside). For the profile's core documents, whose loss would be the loss of the session.
   * Hosts that cannot leave this out; the core reads the backup when the document is gone or
   * unreadable.
   */
  backup?: boolean
}

export interface StoreIO {
  /** Synchronous read at startup; `null` when the document does not exist. */
  readSync(name: string): string | null
  /**
   * Asynchronous read of a document the core does not need at start (a Safe Browsing feed
   * document, megabytes once the feeds were refreshed): a host may bring it in off its main
   * thread (Android fetches it from the document handler). `null` when it does not exist. Hosts
   * without it are read through `readSync`.
   */
  read?(name: string): Promise<string | null>
  /** Atomic write; the promise settles once the document is durable. */
  write(name: string, text: string, options?: StoreWriteOptions): Promise<void>
  /** Synchronous write used when the process is about to go away. */
  writeSync(name: string, text: string, options?: StoreWriteOptions): void
  /** Delete a document (missing documents are not an error). Hosts without it get a `{}` tombstone. */
  remove?(name: string): Promise<void>
  /** Whether a document exists without reading it (large documents such as filter lists). */
  exists?(name: string): boolean
}

// ---------------------------------------------------------------------------
// Pages (tab views)
// ---------------------------------------------------------------------------

/** Behaviour flags pushed into every page (consumed by the page script). */
export interface PageFlags {
  glanceEnabled: boolean
  glanceTrigger: 'alt' | 'ctrl' | 'shift'
  /** How plain clicks on third-party links behave on pinned/essential tabs (null = normal tab). */
  thirdParty: 'new-tab' | 'glance' | 'same-tab' | null
  /**
   * The page is the left pane of a side-by-side split with the link rule on (split-13): a plain
   * click on a link is sent back as `split-link` for the pane to its right to load, instead of
   * navigating here. False for every other page.
   */
  linksToSplitPane: boolean
  /**
   * The browser shows the mini menu over a text selection (CT-39): the host has it
   * (`capabilities.selectionMenu`) and `Settings.showSelectionMenu` is on. The page runs its
   * selection reporter (`shared/selectionScript`) while this is on and takes its listeners down
   * when it turns off – a profile with the menu off pays for none of them. False on every host
   * without the menu (the phone).
   */
  selectionMenu: boolean
  /**
   * The page is an installed app's document in the app's own window (MW-51): the window is the
   * app's (`ZenWindow.app`) and the page's URL is inside the app's scope. The page script relays
   * `navigator.setAppBadge` / `clearAppBadge` to the core while this is on; anywhere else the
   * calls resolve and go nowhere (Chrome's no-op for a page that is no installed app's). Turned
   * as the tab moves between windows and as it navigates.
   */
  installedApp: boolean
}

/**
 * How a page is about to navigate itself (its Navigation API `navigate` event), reported just
 * before its `beforeunload` handlers run. A host whose engine answers `beforeunload` at once
 * (Electron) keeps the page and asks the user asynchronously; the record tells it what the
 * page was doing (a reload is asked about differently) and that the page can redo it.
 */
export interface NavigationIntent {
  /** Where the page is going. */
  url: string
  navigationType: 'push' | 'replace' | 'reload' | 'traverse'
  /** A form submission with a body. */
  post: boolean
}

/** Messages the page script sends back to the browser. */
export interface PageMessage {
  type:
    | 'glance'
    | 'open-tab'
    | 'navigate'
    /** A link clicked in the left pane of a split with the link rule on: the right pane loads `url`. */
    | 'split-link'
    | 'media'
    | 'zap'
    | 'activation'
    | 'popup-blocked'
    /** The page called `window.focus()` with a gesture (a notification was clicked): show its tab. */
    | 'focus'
    | 'interstitial'
    | 'navigate-intent'
    /** The forms script reports fields, submissions and passkey requests (`forms`). */
    | 'forms'
    /** The page script posted the web app manifest, or the site's `beforeinstallprompt` moves. */
    | 'webapp'
    /** The `Notification` polyfill asks or shows (hosts whose engine hides the API). */
    | 'notification'
    /** A `zen://reader` page's toolbar changed the text preferences (`reader`). */
    | 'reader'
    /** The PDF viewer document (`zen://pdf`) reports where it stands (`shared/pdfPage.ts`). */
    | 'pdf'
    /**
     * The page links an OpenSearch description (`<link rel="search"
     * type="application/opensearchdescription+xml">`): `url` is the description's absolute
     * address, `title` the link's title if any. The core fetches and parses it (`shared/search`).
     */
    | 'opensearch'
    /** The page called `navigator.share` (`shared/share`): a share sheet request. */
    | 'share'
    /** The page's `navigator.geolocation` shim asks for, watches or drops a position (`shared/geolocation`). */
    | 'geolocation'
    /**
     * The page's `navigator.clipboard.read()` / `readText()` shim asks for the clipboard's
     * text (`shared/clipboardRead`; hosts whose engine refuses every read, MW-38): the
     * `clipboard-read` permission decides, the host's clipboard answers.
     */
    | 'clipboardRead'
    /** The page script answers a `readAloud.extract` request with the text as blocks (`shared/readAloud`). */
    | 'readAloud'
    /**
     * One frame's live capture state – camera, microphone, display sharing, picture-in-picture
     * (`shared/captureState`); the tab's alert indicator is folded from every frame's (tabs-43).
     */
    | 'capture-state'
    /** The page script answers a `textFragment` / `generate` request with the selection's directive (`shared/textFragmentScript`). */
    | 'textFragment'
    /**
     * A frame that holds the keyboard says whether it is on a text field (`shared/editingFocus`;
     * the Electron preload alone): the caret's ⌘← / ⌘→ stay the field's (`KeyboardHandler`).
     */
    | 'editing'
    /**
     * The top document took its first trusted `input` (`android/pageScript`): a form is in
     * progress, so memory pressure leaves the tab alone until its next document (OS-37).
     */
    | 'formEdited'
    /**
     * Roll (`shared/game/bridge.ts`), from the no-connection page or `zen://game`: the ask for
     * the profile's best score at mount, or a run's best at a crash (`GameService`).
     */
    | 'game'
    /**
     * The top document's text selection settled, or collapsed (`shared/selectionScript`; the
     * Electron preload alone): the selection menu's model (`core/selectionMenu`) reads it.
     */
    | 'selection'
  url?: string
  /** `editing`: whether a text field of the reporting frame has the keyboard. */
  editing?: boolean
  /** `selection`: the report (`SelectionReport`, validated by the core). */
  selection?: unknown
  /**
   * `selection`: the reporting frame's extension-API id (`extensionApi/frames` – 0 for the top
   * frame), stamped by the host from the sender frame; the core takes the top frame's alone.
   */
  frameId?: number
  /** `textFragment`: the request's id, and the encoded `text=` directive – null when the selection cannot be linked to. */
  id?: string
  directive?: string | null
  /** `opensearch`: the link's `title` attribute, the engine's name when the XML has none. */
  title?: string
  x?: number
  y?: number
  background?: boolean
  /** `media`: whether any media element is currently playing. */
  playing?: boolean
  /**
   * `media`: the page's media in full – the element playing, its position, the page's
   * `navigator.mediaSession` metadata and handlers – from hosts whose page script tracks it
   * (Android); the OS media controls are fed from it.
   */
  media?: MediaReport
  /** `notification`: what the `Notification` polyfill asks (see `shared/notifications`). */
  notification?: NotificationPageRequest
  /** `zap`: CSS selector of the element the user picked in Boost zap mode. */
  selector?: string
  /** `interstitial`: the button pressed on a Zenium warning page (see `shared/zenPages`). */
  action?: InterstitialAction
  /** `navigate-intent`: the navigation the page is starting (consumed by the host, not the core). */
  intent?: NavigationIntent
  /** `forms`: what the forms script saw (a focused field, a submit, a passkey). */
  forms?: FormsEvent
  /**
   * `webapp`: `manifest` carries the page's web app manifest (or only its URL when the page
   * could not fetch it), `deferred` says the site took over the install prompt
   * (`beforeinstallprompt` was cancelled) and `prompt` that it now wants the prompt shown;
   * `badge` carries the app's badge from `navigator.setAppBadge` / `clearAppBadge` (MW-51).
   */
  webapp?: 'manifest' | 'deferred' | 'prompt' | 'badge'
  manifestUrl?: string
  manifest?: RawWebAppManifest | null
  /**
   * `webapp: 'badge'`: the badge as the page script posted it – a count, a flag or null for a
   * cleared badge (`shared/appBadge`'s `AppBadge`); the core checks the shape (`appBadgeOf`)
   * before it keeps anything.
   */
  badge?: unknown
  /** `reader`: the changed keys, as the page sent them (the core validates them). */
  reader?: unknown
  /** `pdf`: the viewer's state (page count and page, zoom, find results, the outline). */
  pdf?: PdfViewerReport
  /**
   * `pdf`: the document's token, as the core wrote it into the viewer's shell
   * (`PdfDocumentInfo.token`). Not `token`: on Android that field is the page bridge's session
   * token, which Kotlin checks and strips before the message reaches the core.
   */
  pdfToken?: string
  /** `share`: what the page asked to share (validated by the core). */
  share?: unknown
  /** `geolocation`: the shim's request (validated by the core). */
  geolocation?: unknown
  /** `clipboardRead`: the shim's call (`ClipboardReadCall`, validated by the core). */
  clipboardRead?: unknown
  /** `readAloud`: the extraction (`ReadAloudExtraction`, validated by the core). */
  readAloud?: unknown
  /** `capture-state`: the frame's report (`CaptureStateReport`, validated by the core). */
  capture?: unknown
  /** `game`: the ask or the report (`GameWindowMessage`, validated by the core). */
  game?: unknown
}

/** The web-app polyfill's messages: `installable` fires `beforeinstallprompt`, `result` settles a `prompt()`, `installed` fires `appinstalled`. */
export interface WebAppHostMessage {
  type: 'webapp'
  action: 'installable' | 'result' | 'installed'
  outcome?: 'accepted' | 'dismissed'
}

/** How a `navigator.share` call ended: the page's promise resolves (`shared`) or rejects. */
export interface ShareHostMessage {
  type: 'share'
  id: string
  result: 'shared' | 'aborted'
}

/** A position, or an error, for one request of the page's geolocation shim. */
export interface GeolocationHostMessage {
  type: 'geolocation'
  id: string
  position?: GeoPosition
  error?: { code: GeolocationErrorCode; message: string }
}

/**
 * The answer to one call of the page's clipboard-read shim (`shared/clipboardRead`): the
 * clipboard's text when the `clipboard-read` permission allowed it, `denied` when it did not
 * (the shim rejects with Chrome's `NotAllowedError`).
 */
export interface ClipboardReadHostMessage {
  type: 'clipboardRead'
  id: string
  text?: string
  error?: 'denied'
}

/** The page's `display-mode` changed (`shared/displayMode`): its window went fullscreen, or it moved. */
export interface DisplayModeHostMessage {
  type: 'display-mode'
  mode: DisplayMode
}

/**
 * Messages the browser posts into a page for its page scripts (`TabView.postToPage`): the
 * web-app polyfill's events, the media session's actions (the OS controls, the in-app player),
 * the notification polyfill's answers and events, a share call's outcome, a position, a
 * clipboard read's text, the page's display mode, read aloud's extraction request and
 * highlight, the request for the selection's text directive (a link to the highlight, SH-11),
 * and where a Tab entering the page from the chrome lands (`focus`, A11Y-09).
 */
export type PageHostMessage =
  | WebAppHostMessage
  | MediaSessionHostMessage
  | NotificationHostMessage
  | ShareHostMessage
  | GeolocationHostMessage
  | ClipboardReadHostMessage
  | DisplayModeHostMessage
  | ReadAloudHostMessage
  | TextFragmentHostMessage
  | FocusEdgeHostMessage

/** What a host reports when a page calls `alert`, `confirm` or `prompt`. */
export interface PageDialogRequest {
  kind: 'alert' | 'confirm' | 'prompt'
  message: string
  /** `prompt`: the second argument, already a string ('' when absent). */
  defaultValue: string
  /** URL of the frame that called; the dialog is titled after its site. */
  frameUrl: string
  /** URL of the top document, to tell an embedded page's dialog from the page's own. */
  pageUrl: string
}

/** What a host knows about a failed main-frame load beyond its code. */
export interface LoadDetails {
  /**
   * An `ERR_CERT_*` failure: the server certificate Zenium refused, which the interstitial shows
   * and the session's exception is keyed by. Null when the host could not describe it.
   */
  certificate?: CertificateDetails | null
}

/**
 * How a committed main-frame document stands to the one before it in the tab (`TabViewEvents.
 * onNavigated`). Both facts together are Chrome's client redirect (`PAGE_TRANSITION_CLIENT_
 * REDIRECT` with `did_replace_entry`), which history folds into the landing's redirect chain.
 */
export interface NavigationCommitDetails {
  /**
   * The document took the previous document's place in the tab's history instead of adding an
   * entry (Chromium's `did_replace_entry`: `location.replace()`, a meta refresh or `Refresh:`
   * header of a second or less, a script's navigation before the page's load event finished).
   */
  replacedEntry: boolean
  /**
   * The page's own document started the navigation (a script, a meta refresh: a frame of this
   * tab's page), not the browser (a typed address, a bookmark, back / forward, a reload from the
   * toolbar) and not another page (an opener's `window.open`).
   */
  initiatedByPage: boolean
}

export interface PageContextParams {
  /**
   * Click position in the view's coordinates (DIP), as the host's `context-menu` event gives it;
   * for the keyboard (Shift+F10, the Menu key) Chromium reports the caret or the focused
   * element's middle.
   */
  x: number
  y: number
  /**
   * What asked for the menu, as Chromium names it (`menuSourceType`): `'keyboard'` opens the
   * menu at `x`,`y` with its first item selected; a pointer opens it at the pointer.
   */
  menuSourceType?: MenuSourceType
  linkURL: string
  /** Text of the clicked link (Edge's "Copy link text"); empty for image links. */
  linkText?: string
  srcURL: string
  mediaType: 'none' | 'image' | 'audio' | 'video' | 'canvas' | 'file' | 'plugin'
  /** State of the clicked `<video>` / `<audio>`; hosts that cannot tell leave it out. */
  mediaFlags?: MediaContextFlags
  selectionText: string
  isEditable: boolean
  misspelledWord: string
  dictionarySuggestions: string[]
  /** URL of the top-level document (extension context menus report it as `pageUrl`). */
  pageURL?: string
  /** URL of the sub-frame the click landed in; empty for the top-level document. */
  frameURL?: string
  /** Chrome's frame id of the clicked frame: 0 for the top-level document. */
  frameId?: number
  editFlags: {
    canUndo: boolean
    canRedo: boolean
    canCut: boolean
    canCopy: boolean
    canPaste: boolean
    canDelete: boolean
    canSelectAll: boolean
  }
}

/** Chromium's `ui::MenuSourceType` names, as Electron's `context-menu` event reports them. */
export type MenuSourceType =
  | 'none'
  | 'mouse'
  | 'keyboard'
  | 'touch'
  | 'touchMenu'
  | 'longPress'
  | 'longTap'
  | 'touchHandle'
  | 'stylus'
  | 'adjustSelection'
  | 'adjustSelectionReset'

/** Chromium's media flags of a clicked media element (the subset the menus read). */
export interface MediaContextFlags {
  inError: boolean
  isPaused: boolean
  isMuted: boolean
  hasAudio: boolean
  isLooping: boolean
  isControlsVisible: boolean
  canToggleControls: boolean
  canSave: boolean
  canShowPictureInPicture: boolean
  isShowingPictureInPicture: boolean
  canLoop: boolean
}

/**
 * Chrome elements with a context menu of their own, marked `data-zen-menu` in the renderer: the
 * URL bar's field and pill, the reload button, the pill's star (its bookmark and reading list
 * rows, W6-1), and the desktop bar's other pinnable controls (`toolbar`, with the control in
 * `data-zen-menu-control`: Chrome's pinned toolbar button menu, context-menus-112).
 */
export type ChromeMenuTarget = 'urlbar' | 'urlpill' | 'reload' | 'star' | 'toolbar'

/** The editing commands a view runs on its focused element (`TabView.editCommand`). */
export type EditCommand = 'cut' | 'copy' | 'paste'

export const CHROME_MENU_TARGETS: readonly ChromeMenuTarget[] = [
  'urlbar',
  'urlpill',
  'reload',
  'star',
  'toolbar'
]

/**
 * A right-click inside the chrome document (URL bar, toolbar, overlays): what the host's own
 * `context-menu` event says about the spot, plus which marked chrome element it landed on
 * (`data-zen-menu` in the renderer; null when none).
 */
export interface ChromeContextParams {
  /** Click position in chrome CSS pixels (the caret or the focused element's middle for the keyboard). */
  x: number
  y: number
  /** Raised by Shift+F10 or the Menu key: the menu opens with its first item selected. */
  keyboard?: boolean
  /**
   * The focused element's box (chrome CSS pixels, window coordinates) when the keyboard asked,
   * for a host that hangs the menu from the element rather than at the caret (§9.23).
   */
  rect?: Rect
  /** `data-zen-menu` of the innermost marked element under the pointer, or null. */
  target: ChromeMenuTarget | null
  /** Tab the marked element acts on (`data-zen-menu-tab`); null for a new-tab URL bar. */
  tabId: string | null
  /**
   * The pinnable toolbar control the marked element is the button of (`data-zen-menu-control`,
   * `shared/toolbarPins.ts`): the `toolbar` target's, and the star's, which is one too. Absent
   * or null for the other marked elements.
   */
  control?: ToolbarControl | null
  isEditable: boolean
  selectionText: string
  editFlags: PageContextParams['editFlags']
}

export interface FindResultInfo {
  activeMatchOrdinal: number
  matches: number
  finalUpdate: boolean
}

export type WindowOpenDisposition =
  'default' | 'foreground-tab' | 'background-tab' | 'new-window' | 'save-to-disk' | 'other'

export interface KeyEventInput extends KeyInput {
  type: 'keyDown' | 'keyUp' | 'char' | 'rawKeyDown'
  isAutoRepeat: boolean
}

/**
 * Why a page's renderer went away: Electron's `render-process-gone` reasons, and three the hosts
 * add for a renderer the OS or the user ended: `oom-kill`, the system killed the renderer for
 * memory while the page was in front (the page's fault or not; `oom` is a page's own heap running
 * out) and `hung`, the user chose Exit page on an unresponsive page and the browser ended its
 * renderer (the Android host's, `RenderProcessGoneDetail`, `RendererExit.kt`); `ended`, the user
 * ended the renderer from the task manager (End process, `TaskHost.end`) – the host marks the
 * page view before it crashes the renderer, so the core says "ended", not "crashed", of a page
 * the user just confirmed ending.
 */
export type CrashReason =
  | 'clean-exit'
  | 'abnormal-exit'
  | 'killed'
  | 'crashed'
  | 'oom'
  | 'oom-kill'
  | 'hung'
  | 'ended'
  | 'launch-failed'
  | 'integrity-failure'
  | 'memory-eviction'
  | string

/** What a host knows about a crash besides its reason. */
export interface CrashDetails {
  /**
   * The same tab's renderer went away less than a minute ago (the Android host counts, since
   * it outlives the core's renderer): the crash page suggests closing other tabs (ERR-15).
   */
  repeat?: boolean
}

export type InputModifier = 'Shift' | 'Control' | 'Alt' | 'Meta'

/**
 * Synthetic input an AI agent sends to a page, in view CSS pixels. Hosts turn it into trusted
 * events (Electron: `sendInputEvent`; Android: `MotionEvent`/`KeyEvent` on the WebView).
 */
export type AgentInputEvent =
  | { type: 'mouseMove'; x: number; y: number }
  | {
      type: 'click'
      x: number
      y: number
      button: 'left' | 'right' | 'middle'
      clickCount: number
      modifiers: InputModifier[]
      /** How long the button stays down, ms (a person's press is 50–110 ms). Default: none. */
      holdMs?: number
      /** Gap between the clicks of a double click, ms. Default: none. */
      gapMs?: number
    }
  | { type: 'key'; key: string; modifiers: InputModifier[] }
  | { type: 'text'; text: string }

/**
 * One frame of a page's frame tree, for agents that reach into iframes. Ids are Chrome's frame
 * ids (`PageContextParams.frameId`): `0` for the top frame, the frame tree node id – stable for
 * the frame's lifetime, across its navigations – for every other frame.
 */
export interface AgentFrame {
  id: number
  /** `null` for the top frame. */
  parentId: number | null
  url: string
  /** The serialised origin; `"null"` for opaque origins (sandboxed frames, `data:` documents). */
  origin: string
  /** The frame's `window.name`. */
  name: string
  /** Whether this frame holds the page's keyboard focus. */
  focused: boolean
}

/**
 * What an agent wants captured: the visible viewport, the whole scrollable page, or a region
 * given in CSS pixels relative to the document (viewport position plus scroll offset).
 */
export interface AgentCaptureOptions {
  mode: 'viewport' | 'fullPage' | 'region'
  region?: Rect
  format: 'jpeg' | 'png'
}

/** What `TabView.screenshot` saves: the visible area (default) or the whole page. */
export interface ScreenshotOptions {
  fullPage?: boolean
}

export interface AgentCapture {
  /** Base64 image data (no `data:` prefix). */
  data: string
  mimeType: string
  /** The picture's pixels (device pixels; the core reads the bytes' own header where it can). */
  width: number
  height: number
  /**
   * A full page or region the host could not paint as asked, answered with the visible area
   * (cropped to the region where one was given): the debugger is another's (DevTools open, an
   * extension's `chrome.debugger` session, `pageDebugger.ts`), the paint failed, or the page's
   * geometry could not be read. Absent when the picture is what was asked for.
   */
  fallback?: 'viewport'
}

/** Callbacks a host fires for one tab view. */
export interface TabViewEvents {
  onStartLoading(): void
  onStopLoading(): void
  /** Load progress 0…1 from hosts that measure it (Android); optional between start and stop. */
  onProgress(progress: number): void
  /**
   * A main-frame navigation to `url` began (Electron's `did-start-navigation`), before any
   * response: `sameDocument` for a pushState / hash change, which shows no throbber (tabs-41)
   * although the frame's loading state toggles around it. Hosts that cannot tell need not call
   * it: the throbber then waits from `onStartLoading` to the commit.
   */
  onStartNavigation?(url: string, sameDocument: boolean): void
  /**
   * The main-frame navigation under way was redirected by the server from `fromUrl` to `toUrl`
   * (Electron's `did-redirect-navigation`, Android's `shouldOverrideUrlLoading` with
   * `isRedirect`), before it commits: the core keeps the hops and records them with the commit
   * as one redirect chain (history-23). Hosts that cannot tell need not call it: the visit is
   * then the landing alone.
   */
  onRedirected?(fromUrl: string, toUrl: string): void
  /**
   * Main-frame navigation committed (`inPage` for pushState / hash changes). `details` says how
   * the document stands to the one before it (history-23: a client redirect that replaced its
   * page folds the page into the landing's chain); hosts that cannot tell leave it out, and the
   * landing is then a visit of its own.
   */
  onNavigated(url: string, inPage: boolean, details?: NavigationCommitDetails): void
  /**
   * The page is about to navigate its main frame to `url` on its own – a link, a script, a form
   * submission (not a load the browser asked for, and not a server redirect, which hosts report
   * as part of the navigation it belongs to). Returns true when the browser takes the navigation
   * over and the host must cancel it: an app window's page leaving the app's scope opens in a
   * browser tab instead (MW-23). Hosts that cannot intercept navigations need not call it.
   */
  onWillNavigate(url: string): boolean
  onTitleUpdated(title: string): void
  onFaviconUpdated(favicons: string[]): void
  /**
   * Main-frame load failure (Chromium `net::` error code; hosts map their own codes). For an
   * `ERR_CERT_*` failure `details.certificate` describes the certificate the host refused.
   */
  onFailLoad(code: number, description: string, url: string, details?: LoadDetails): void
  /**
   * The host's request engine upgraded a main-frame navigation from `from` (http) to `to`
   * (HTTPS-only mode's rule); if `to` then fails, the tab offers `from`.
   */
  onUpgraded(from: string, to: string): void
  /**
   * The host's request engine refused a main-frame navigation to `url` on Safe Browsing's word
   * (Android, whose guard reads the tables itself); `onFailLoad` follows with the same URL.
   */
  onUnsafeNavigation(url: string, hit: SafeBrowsingHit): void
  /**
   * The host's request engine held a main-frame navigation to `url` on the core's lookalike
   * verdict (`ProtectionService.checkLookalike`, PS-18); `onFailLoad` follows with the same URL
   * and the tab shows the question. Hosts whose engine cannot ask the core (Android) never call
   * it: the core asks at `navigate` and at the commit instead.
   */
  onLookalikeNavigation?(url: string, verdict: LookalikeVerdict): void
  /**
   * The page's renderer went away; `exitCode` is the process's where the host has it (Electron's
   * `render-process-gone` details), for the sad tab's code line; `details` what else the host
   * knows (a repeat within the minute).
   */
  onCrashed(reason: CrashReason, exitCode?: number, details?: CrashDetails): void
  /**
   * The page's renderer stopped answering – the host's hang monitor (Chromium's, on an input
   * event left unanswered) said so – and, later, answered again. A host reports every page the
   * hung renderer hosts (they hang together, and Chrome's prompt lists them together). Hosts
   * without a hang monitor (Android's WebView) leave both out; the chrome then never asks.
   */
  onUnresponsive?(): void
  onResponsive?(): void
  onAudioStateChanged(audible: boolean): void
  onMediaStateChanged(playing: boolean): void
  /**
   * The host's own request engine blocked `count` more requests of this page (Android), `sources`
   * saying which hosts they went to and which set matched, for the tracker report.
   */
  onRequestsBlocked(count: number, sources?: readonly BlockedRequestSource[]): void
  onEnterHtmlFullscreen(): void
  onLeaveHtmlFullscreen(): void
  /**
   * The toolbox is up, at `dock` where the host knows it (the dock it opened the toolbox at;
   * `Tab.devtools` takes it, and the frame's radius follows this tab's toolbox rather than the
   * setting). A host that cannot say leaves it out and the core reads the setting's dock.
   */
  onDevtoolsOpened(dock?: DevtoolsDock): void
  onDevtoolsClosed(): void
  /**
   * The user moved the toolbox from inside it (its own dock buttons: bottom, right, left,
   * undocked), or the host moved it for the app menu's rows; the core notes where this tab's
   * toolbox stands (`Tab.devtools`) and remembers the dock as it remembers the app menu's
   * choice (design language v2 §9.29: "the user's last choice remembered"). Hosts that cannot
   * read the toolbox's dock need not call it.
   */
  onDevtoolsDockChanged?(dock: DevtoolsDock): void
  onFoundInPage(result: FindResultInfo): void
  onZoomChanged(direction: 'in' | 'out'): void
  /**
   * The view took the keyboard – the user clicked or tabbed into the page, or the core gave it
   * the focus. Hosts that can tell fire it; the chrome lets go of its focused control.
   */
  onFocused?(): void
  onContextMenu(params: PageContextParams): void
  /** Returns true when the key was consumed by a browser shortcut. */
  onKey(input: KeyEventInput): boolean
  onTargetUrl(url: string): void
  onDomReady(): void
  /** The page went away underneath the tab (it called `window.close()`, or the host tore it down). */
  onDestroyed(): void
  /**
   * `window.open` / Shift+click / `target=_blank`: how the core wants the new page placed, or
   * null to refuse it (the pop-up blocker said no, or the URL cannot be opened). The host never
   * shows Chromium's own bare window. `userGesture` is the host's own knowledge of whether the
   * user asked for it (null when it has none: the core then relies on the activation it tracked
   * through `onUserActivation`). `features` is the `window.open` features string (empty for
   * Shift+click).
   */
  onOpenWindow(
    url: string,
    disposition: WindowOpenDisposition,
    userGesture: boolean | null,
    features?: string
  ): WindowOpenTicket | null
  /** A trusted input event (click, key, tap) was delivered to the page. */
  onUserActivation(): void
  onPageMessage(message: PageMessage): void
  /**
   * The page called `alert`, `confirm` or `prompt`; resolves with the chrome's answer. The
   * page's renderer waits for it, as in Chrome.
   */
  onDialog(request: PageDialogRequest): Promise<PageDialogResponse>
  /**
   * The page's `beforeunload` handler objects to it going away – under a navigation, a reload,
   * or the close the host is carrying out. Resolves true when the user leaves anyway.
   */
  onLeaveSite(reload: boolean): Promise<boolean>
  /**
   * The page objected to a navigation the core asked for and stays, the host having answered
   * the question itself (its own sheet, a hidden tab's rule, an agent's policy): the core takes
   * the tab back to the page, as it does after its own `onLeaveSite` ends in a stay. Hosts whose
   * questions come to the core (`onLeaveSite`) never call it.
   */
  onStayedOnPage?(): void
  /** `zen://newtab` asked for something (hosts route the page's dedicated channel here). */
  onNewTabAction(action: NewTabPageAction): void
  /**
   * The page opened a file chooser while the host intercepts them (`TabView.interceptAgentPrompts`).
   * Resolves with the files to hand the page, a cancel, or `user` – the tab is not an agent's
   * (any more): the host shows its own chooser, as it does for every tab it does not intercept.
   */
  onFileChooser?(request: FileChooserRequest): Promise<FileChooserAnswer>
  /**
   * The page asked for something the host would answer with system UI – `window.print()`, a
   * File System Access picker – while the host intercepts them. `agent`: the tab's agent has it
   * (the core told it), the host shows nothing; `user`: the host carries on as it would have.
   */
  onPagePrompt?(prompt: PagePromptRequest): 'agent' | 'user'
  /**
   * The host answered a page dialog on an agent's tab itself – from the kind's entry in the
   * policy it was handed through `TabView.setDialogPolicy` (`report.rule` names the entry's
   * rule), or with the default answer for a kind left out (`rule: 'default'`). The core
   * reports it to the tab's agent in its next result, in the same words every host gets, and
   * spends the `once` rule the report names. Hosts whose dialogs reach the core (`onDialog`,
   * `onLeaveSite`; `HostCapabilities.agentDialogs`) never call it: the core answers and
   * reports those itself.
   */
  onPageDialogAnswered?(report: PageDialogAnswered): void
}

/**
 * A file an agent hands a page (`browser_file_upload`, a file chooser's answer): a path on this
 * computer, or the bytes themselves – from an agent on another machine, whose paths mean nothing
 * here – which the host writes to a private temporary file first.
 */
export type AgentUploadFile = { path: string } | { name: string; mimeType?: string; base64: string }

/** A file chooser the page opened (`TabViewEvents.onFileChooser`). */
export interface FileChooserRequest {
  /** One file, several, or a folder (`webkitdirectory`). */
  mode: 'single' | 'multiple' | 'folder'
  /** The input's `accept` list (`.pdf`, `image/*`…); empty when it takes anything. */
  accept: string[]
  /** An `<input type=file>` (clicked or `click()`ed), or `showOpenFilePicker`. */
  source: 'input' | 'file-system-access'
}

export type FileChooserAnswer =
  { kind: 'files'; files: AgentUploadFile[] } | { kind: 'cancel' } | { kind: 'user' }

/** System UI a page asked for (`TabViewEvents.onPagePrompt`). */
export type PagePromptRequest =
  { kind: 'print' } | { kind: 'file-system-access'; picker: 'open' | 'save' | 'directory' }

/**
 * The core's answer to a page opening a window: a tab in the opener's window or a Zenium window
 * (toolbar-only for a sized popup, full for Shift+click). The host completes it once by handing
 * over the page that goes into the new tab: the opener-linked one Chromium already created for a
 * script `window.open` (so `window.opener` and the call's return value keep working, as in
 * Chrome), or a fresh page the host then points at `url` for a window opened from a link. The
 * window and tab only exist once `adopt` runs, so a request Chromium abandons leaves nothing
 * behind.
 */
export interface WindowOpenTicket {
  action: 'tab' | 'window'
  url: string
  /** Register `view` as the new tab's page; returns the tab and the events to wire to the view. */
  adopt(view: TabView): { tab: Tab; events: TabViewEvents }
}

/** The cascade origin of a stylesheet a host injects into a page (`TabView.insertCSS`). */
export type InsertedCssOrigin = 'user' | 'author'

/**
 * One live web page. Mirrors the subset of Electron's `WebContentsView` + `WebContents` the core
 * uses; on Android every method is a call into the Kotlin host.
 */
export interface TabView {
  loadURL(url: string): void
  /**
   * Show the `zen://error` page `url` in place of the document a failed load left behind, under
   * the failed address's own history entry, so back leads to the page before and a load of the
   * address asks for it again (Chrome's interstitials live in the failed entry). The core uses it
   * for the certificate interstitial; hosts without it get the page loaded as a document of its
   * own, and the core then keeps `zen://error` as the tab's URL.
   */
  showErrorPage?(url: string): void
  getURL(): string
  getTitle(): string
  canGoBack(): boolean
  canGoForward(): boolean
  goBack(): void
  goForward(): void
  /** Jump to an entry of the back/forward stack (an index of `navigationEntries()`). */
  goToIndex(index: number): void
  /** The back/forward stack as URLs and titles, and which entry is current. */
  navigationEntries(): NavigationSnapshot
  /**
   * Replace the back/forward stack with `snapshot` and load its current entry (a reopened tab
   * gets its history back). Hosts that cannot rebuild the stack load the current URL instead.
   */
  restoreNavigation(snapshot: NavigationSnapshot): Promise<void>
  reload(ignoreCache: boolean): void
  /**
   * End the page's renderer for not responding (the "Page unresponsive" prompt's Exit page,
   * tabs-45): the process is killed as a crash would kill it and `onCrashed` follows for every
   * page it hosted. Hosts without a hang monitor leave it out with `onUnresponsive`.
   */
  endRenderer?(): void
  stop(): void
  /** True once a document has committed (a view that only ever triggered a download has none). */
  hasDocument(): boolean
  setMuted(muted: boolean): void
  isCurrentlyAudible(): boolean
  setZoom(factor: number): void
  getZoom(): number
  findInPage(text: string, forward: boolean, newSession: boolean): void
  stopFind(action: 'clearSelection' | 'keepSelection'): void
  /**
   * Run `code` in the page's main frame, or in the sub-frame `frameId`
   * (`PageContextParams.frameId`) on hosts that can address frames – rejecting when that frame
   * is gone; hosts without frames run it in the main frame.
   */
  executeJavaScript(code: string, frameId?: number): Promise<unknown>
  /**
   * Inject a stylesheet; resolves with a key for `removeInsertedCSS`. `origin` is the sheet's
   * cascade origin on hosts that distinguish one (Electron; absent, `user`, under the page's own
   * rules); `author` for rules Blink honours only from author sheets – `::highlight()` among
   * them (a highlight rule in a user-origin sheet registers but never paints). Hosts that inject
   * a `<style>` element (Android) are author-origin either way.
   */
  insertCSS(css: string, origin?: InsertedCssOrigin): Promise<string>
  removeInsertedCSS(key: string): Promise<void>
  sendPageFlags(flags: PageFlags): void
  /**
   * Hosts whose engine blocks pop-ups itself (the Android WebView) learn whether the page's site
   * may open windows without a gesture; Electron leaves the decision to the core.
   */
  setPopupsAllowed?(allowed: boolean): void
  /** Boost "zap element" picker on/off. */
  setZapMode(on: boolean): void
  /**
   * Chromium's caret browsing for this page (CT-34): a text cursor the arrow keys move and Shift
   * selects with. Electron's `webContents.setCaretBrowsingEnabled`; hosts without the call
   * (`HostCapabilities.caretBrowsing` off) leave it out and the core never asks.
   */
  setCaretBrowsingEnabled?(enabled: boolean): void
  /** Autofill: fill values into the page's form, or reconfigure the forms script. */
  sendFormsCommand?(command: FormsCommand): void

  /**
   * Draw a fullscreen hint over the page (null takes it down): a page in fullscreen covers the
   * chrome, so the hint is the page script's. Hosts whose chrome stands over such a page leave
   * this out and draw their own.
   */
  showHint?(hint: PageHint | null): void
  /**
   * The "Hold ⌘Q to quit" panel (session-08), drawn by the page script over the page while the
   * quit chord is held – the page keeps the keyboard, so its key up ends the hold; null takes
   * the panel down with its fade (`shared/quitHoldPanel`). Desktop hosts alone.
   */
  showQuitHold?(panel: QuitHoldPanel | null): void
  setBackgroundColor(color: string): void
  focus(): void
  /**
   * Give the page the keyboard with the focus landed on its first or last tabbable control: a
   * hardware keyboard's Tab or Shift+Tab entering the page from the chrome (A11Y-09). Hosts
   * whose engine walks the focus between the page and the chrome itself leave this out.
   */
  focusEdge?(edge: FocusEdge): void
  /** Whether this page holds the keyboard right now. Hosts that cannot tell leave it out. */
  isFocused?(): boolean
  /**
   * Fetch the bytes of the page's icon at `url` through this page's own session – the site's
   * cookies go with the request, as Chrome's favicon fetch sends them – for the favicon cache
   * (HB-47, `core/favicons.ts`): the bytes and the response's type, or null when the icon
   * cannot be had (a refusal, no image, a body over `maxBytes`). Hosts whose engine hands the
   * icon over decoded already (the Android WebView's `onReceivedIcon`, a `data:` URL in the
   * `favicon` event) leave this out.
   */
  fetchFavicon?(url: string, maxBytes: number): Promise<{ bytes: Uint8Array; mime: string } | null>
  isDestroyed(): boolean
  destroy(): void
  /**
   * Whether the page may be unloaded: runs its `beforeunload` handlers and, when one objects,
   * has the chrome ask ("Leave site?"). Resolves true when the page can go – no objection, the
   * user chose to leave, or the page is gone already – and false when it stays. A page with no
   * objection may be destroyed by the check itself (its close simply goes ahead). Hosts whose
   * engine cannot run the handlers without unloading leave this out.
   */
  confirmUnload?(): Promise<boolean>

  // Placement (driven by the renderer's layout reports). A view belongs to one window at a time.
  attachTo(host: WindowHost): void
  detach(): void
  setBounds(rect: Rect): void
  setBorderRadius(radius: number): void
  /**
   * `switched` names a hide a switch away from the page (`LayoutReport.switchedAway`: the tab
   * overview over it), for a host whose pages are told so (Android); a host with no such word
   * reads the first parameter alone.
   */
  setVisible(visible: boolean, switched?: boolean): void
  isVisible(): boolean
  bringToFront(): void
  /**
   * The document's word that it has drawn a frame with what it holds now (design language v2
   * §11: a stand-in over a live page comes down, and a page beneath a cover goes, on the word
   * of the one in front that its first frame is drawn – never on a clock). Resolves once a
   * frame of the current document has been produced – on Electron a double
   * `requestAnimationFrame` in the document, the second callback running after the frame the
   * first one preceded was committed to the compositor – with the document's own clock
   * (`performance.now()`) as its value, for a log. Never resolves for a document that draws no
   * frame: a hidden view (its animation frames are paused), a hung renderer, a page that stops
   * its own animation frames – the asker holds a failure ceiling (`COVER_REPORT_CEILING_MS`)
   * and treats a rejection (the page gone) as no word either. Hosts with no way to ask leave it
   * out; the swap then falls on the ceiling alone.
   */
  frameDrawn?(): Promise<number>
  /**
   * The page's word that the document it is to show has a frame on screen (W8-P0, the same
   * §11 rule as `frameDrawn`'s, for a page shown on the activate commit – a tab switched to or
   * woken – under the page it replaces): for a committed document, `frameDrawn`'s double
   * `requestAnimationFrame` AND its first `paint` entry – a page loaded in the background never
   * had its first paint, and under paint holding the engine runs its animation frames while it
   * still defers the commits, so the frames alone would answer before anything is on screen;
   * for a page still on its way (a woken tab, its document not committed yet) the same, asked of
   * the document that commits next. Never resolves for a document that draws no frame; the asker
   * holds the failure ceiling (`COVER_REPORT_CEILING_MS`) and takes a rejection (the page gone)
   * as no word. The word of a host that shows on the commit (`TabViewHost.showsOnCommit`):
   * the activated page shown at the frame's last reported rect, the page left in front standing
   * over it until the word or the ceiling (`ZenWindow.showOnCommit`); a host without the flag
   * shows the page with the layout report, as before.
   */
  shownPainted?(): Promise<number>
  /**
   * The message strips: chrome messages (toasts, banners) draw over these strips of the view's
   * edges. Hosts whose pages are layered above the chrome clip the page out of the strips –
   * animating the clip so it moves with the message – and hand touches inside them to the
   * chrome. Optional: on Electron the chrome draws over the page as it is. (Not the reader's
   * cover, `TabViewHost.createCover` – the glossary of the tree's "covers" is at `TabManager`.)
   */
  setCover?(cover: ContentCover): void

  // Page operations.
  /**
   * Open the developer tools at `dock` – in the frame's box under or beside the page, or in a
   * window of their own (design language v2 §9.29) – `toggle` closing them when they are open,
   * `inspect` on the element picker, `console` as they stand. Hosts without an inspector do
   * nothing (`capabilities.devtools` off; the setting is inert there).
   */
  openDevTools(mode: 'toggle' | 'inspect' | 'console', dock: DevtoolsDock): void
  /**
   * Open the developer tools on the element at (`x`, `y`) in the view's coordinates (the
   * "Inspect Element" of the context menu), at `dock` when they were closed. Hosts without an
   * inspector leave it out.
   */
  inspectElementAt?(x: number, y: number, dock: DevtoolsDock): void
  /**
   * Move developer tools that are open to `dock` (the app menu's dock rows while a toolbox is
   * up). Hosts whose toolbox cannot move leave it out; the next opening honours the dock.
   */
  setDevtoolsDock?(dock: DevtoolsDock): void
  /**
   * Start a download of `url`. `saveAs` asks where to save first, whatever the download setting
   * says (Chrome's "Save link / image / video as…" always ask); hosts without a picker save to
   * the downloads folder.
   */
  downloadURL(url: string, options?: { saveAs?: boolean }): void
  /** Reload one sub-frame of the page (`PageContextParams.frameId`); hosts without frames leave it out. */
  reloadFrame?(frameId: number): void
  /**
   * Run one editing command on the page's focused element – the app menu's Find and Edit ▸
   * Cut, Copy and Paste (Chrome's IDC_CUT/COPY/PASTE act on the active web contents while no
   * chrome view holds the focus). Hosts whose engine has no such command leave it out.
   */
  editCommand?(command: EditCommand): void
  /** Drop the HTTP cache of the page's session ("Empty Cache and Hard Reload"); optional. */
  clearCache?(): Promise<void>
  /** Print through the engine's own flow: Electron's system dialog, Android's print manager. */
  print(): void
  /**
   * Render the page to a PDF with the preview's options (`pdfRenderOptions` in
   * `shared/print.ts`): Electron's `webContents.printToPDF`. Resolves with the document's bytes;
   * rejects when the engine could not render (a page that is gone, a print already running).
   * Hosts without it have no print preview (`capabilities.printPreview` off).
   */
  printToPDF?(options: PdfRenderOptions): Promise<Uint8Array>
  /**
   * Save the page in `format` (host decides where / whether to ask); resolves with the saved
   * path or null. A host with `capabilities.savePageFormats` honours the format (Electron's
   * `webContents.savePage`); one without writes its one archive whatever was asked – Android's
   * `saveWebArchive`, an MHTML file into the public Downloads – and answers with that file's
   * path, which the core reads the type from (`shared/savePage.ts` `savePageMimeType`).
   */
  savePage(suggestedName: string, format: SavePageFormat): Promise<string | null>
  /** Downscaled JPEG data URL of the current paint, for the dimmed preview behind overlays. */
  snapshot(): Promise<string | null>
  /**
   * The picture of a developer toolbox docked in the view's box (design language v2 §9.29), the
   * whole box at its size, for the cover to lay under the page's picture while a menu is up;
   * null with no toolbox docked there. Hosts without an in-frame toolbox leave it out.
   */
  snapshotDevtools?(): Promise<string | null>
  /**
   * Full-resolution PNG saved to the downloads location; resolves with the saved path. The
   * visible area, or with `fullPage` the whole document beyond the viewport (hosts that cannot
   * paint beyond it – the debugger taken by DevTools – save the visible area instead).
   */
  screenshot(fileName: string, options?: ScreenshotOptions): Promise<string | null>
  copyImageAt(x: number, y: number): Promise<boolean>
  /**
   * Navigate the view by POST (CT-32's image upload, Chrome's `image_url_post_params`): the
   * body's fields and their encoding (`shared/imageUpload.ts`), which the host bakes as its
   * navigation takes them – the desktop's `loadURL` with post data and a content-type header
   * (multipart with a boundary, or urlencoded), the phone's `WebView.postUrl` for an urlencoded
   * body and a self-submitting form document for a multipart one. A host without it gets no
   * upload: the row searches by address.
   */
  postURL?(url: string, post: ImagePost): void
  /**
   * The encoded bytes of an image the page loaded, as the renderer holds them – the response
   * the page's own request got, its cookies and referrer already spent – for the image-search
   * upload (the desktop's DevTools resource read). Read BEFORE the page's script is asked to
   * fetch the image: a cross-origin image whose host sends no CORS header is one no script in
   * the page may read, and the refused fetch evicts the renderer's copy. `'too-large'` when the
   * renderer lists the image above `maxBytes` (nothing is transferred); null when the host
   * cannot read it – the image is in no frame's resource tree, or the page's session is another
   * client's. Hosts without it leave the read to the page's script.
   */
  readImageResource?(url: string, maxBytes: number): Promise<ImageResource | 'too-large' | null>
  /**
   * The phone's frame-owner protocol for the image-search upload
   * (`internal/parity-services/frame-owner-protocol-interface.md`; `shared/imageOwner.ts` is
   * the frame side): the host asks every frame of the page which holds the image at `src` – by
   * a salted hash of the address, so the address itself reaches no frame that does not already
   * have it – and has the owner frame thumbnail its own copy within `bounds`, a JPEG at
   * `quality`, the encoded image refused above `maxBytes`. Resolves to the owner's answer –
   * the thumbnail, or a typed refusal: the frame's `opaque` / `gone` / `no-canvas` /
   * `too-large` / `fetch-failed` / `decode-failed`, or the host's own `no-owner` (no frame
   * claimed it within the window), `timeout` (the owner did not answer, or a newer ask
   * superseded this one) and `unsupported` (a WebView without the protocol's channel, where
   * the core keeps today's script path) – or null when the host answered nothing the core
   * could read (an APK before the verb rejects it; the core keeps today's path). The desktop
   * has no such verb: the clicked frame's private world already serves its script.
   */
  imageThumbnailByOwner?(
    src: string,
    bounds: ImageThumbnailBounds,
    quality: number,
    maxBytes: number
  ): Promise<ImageFetchResult | null>
  /**
   * Run `code` (one expression, awaited) in `frameId` – the top frame when omitted – in a
   * world of the browser's own where no page script and no extension has run
   * (`shared/privateWorld.ts`): the built-ins the code reaches – `fetch`, `Response`, `Blob`,
   * `createImageBitmap`, `OffscreenCanvas`, `btoa` – are the world's, not the page's patched
   * ones, while the document, its origin, its cookies and its CSP are the page's. The
   * image-search thumbnail (`imageFetchScript`) runs here wherever a host has it – the desktop's
   * isolated world; a host without one (the phone's WebView evaluates in the main world only)
   * leaves it out and the core runs the script through `executeJavaScript`. Rejects for a frame
   * that is gone.
   */
  executeJavaScriptInPrivateWorld?(code: string, frameId?: number): Promise<unknown>
  replaceMisspelling(word: string): void
  addWordToDictionary(word: string): void

  // AI agents (optional – the core falls back to in-page JavaScript when missing).
  /**
   * Deliver trusted input to the page, at top-viewport CSS coordinates. The host routes it to
   * the frame under the point (content inside cross-origin iframes included), so it behaves as
   * a person's input would: `isTrusted`, user activation, pop-ups and autoplay allowed.
   */
  sendInput?(event: AgentInputEvent): Promise<void>
  /**
   * What the host's real input is: a mouse (the pointer travels and hovers on the way, so the
   * agent's moves are played as a path) or touch (a finger lands where it taps; no travel is
   * sent). Default: mouse.
   */
  readonly inputPointer?: 'mouse' | 'touch'
  /**
   * Whether the page's renderer takes real input yet: it has presented its first frame, or its
   * document is one the engine never holds back. Chromium defers a new http(s) page's commits
   * until its first contentful paint (paint holding) and drops presses and keys meanwhile with a
   * "handled" ack, so a placed but unpainted view swallows a click without a trace; the core
   * waits for this before `sendInput`. Hosts that cannot tell leave it out (the core then sends
   * as soon as the view is on screen); an answer the host is unsure of should be true.
   */
  hasPainted?(): Promise<boolean>
  /** Run script in a world the page cannot observe (Electron's isolated world). */
  executeIsolatedJavaScript?(code: string): Promise<unknown>
  /**
   * The page's frame tree (the top frame first, then every sub-frame, parents before children).
   * Hosts that cannot address frames leave it out; agents then only see the top document plus
   * the same-origin frames its script can enter.
   */
  frames?(): AgentFrame[]
  /** Let a hidden page keep running at full speed while an agent drives it. */
  setBackgroundThrottling?(allowed: boolean): void
  /**
   * An agent works this page while the layout hides it (`true` from the session's prepare in
   * background mode, `false` when the session lets the tab go or brings it in front). A host
   * whose hidden pages have no layout viewport and paint nothing – the desktop's
   * `WebContentsView` kept out of the window – lays the page out and paints it where the user
   * cannot see it while this is on, so `snapshot`, `viewport` and `capture` read a real page.
   * Hosts whose hidden pages lay out anyway (Android's WebView) leave it out.
   */
  setAgentDriven?(driven: boolean): void
  /**
   * The effective dialog policy of this page's agent for this tab
   * (`HostCapabilities.agentDialogPolicy`): each kind's answer with the rule that supplies it
   * (`tab` or `session`). Set beside `setAgentDriven` at each prepare and whenever the policy
   * changes for the tab – a set or clear, a `once` rule spent, a `ttl` run out – and `null`
   * when no rule covers the tab (any more) or the session lets it go. A host that answers page
   * dialogs itself (Android's WebChromeClient) answers from it at once and reports every
   * answer through `TabViewEvents.onPageDialogAnswered` with the kind's `rule` – the default
   * answers too, as `default`; it never spends a `once` rule itself: the core does on the
   * report, and calls this again with what is left. Hosts whose dialogs reach the core leave
   * it out: the core answers from the policy before holding a dialog for
   * `browser_handle_dialog`.
   */
  setDialogPolicy?(policy: AgentDialogPolicy | null): void
  /**
   * An agent works this page (`true` from the session's prepare, `false` once it lets the tab
   * go): the page's file choosers, `window.print()` and File System Access pickers come to the
   * core (`TabViewEvents.onFileChooser`, `onPagePrompt`) instead of opening system UI, and the
   * core decides per request whose they are. Hosts that cannot intercept them leave it out and
   * list no such kinds in `HostCapabilities.agentPrompts`.
   */
  interceptAgentPrompts?(on: boolean): void
  /**
   * Set the files of the `<input type=file>` the selector names, in the top document or a
   * same-origin frame inside it, without a click and without a chooser – as a person picking
   * them would: `input` and `change` fire. Rejects when no file input matches.
   */
  setInputFiles?(selector: string, files: AgentUploadFile[]): Promise<void>
  /**
   * Drop the files on the page at top-viewport CSS coordinates, as a person dragging them in
   * from the file manager would (`dragenter`, `dragover`, `drop` with a `DataTransfer` of files).
   */
  dropFiles?(x: number, y: number, files: AgentUploadFile[]): Promise<void>
  /**
   * Screenshot for agents: the viewport, the full page or a region. Hosts without it fall back
   * to `snapshot()` (viewport only).
   */
  capture?(options: AgentCaptureOptions): Promise<AgentCapture | null>
  /**
   * The page's geometry for the chrome's capture overlay (`shared/capture.ts`, `page.viewport`):
   * the scroll offset, the viewport and document sizes in the page's CSS pixels, the viewport
   * minus its scrollbar gutters (`clientWidth` × `clientHeight`, what a visible-area capture
   * paints; the viewport itself where scrollbars overlay the page) and the direction, the page
   * zoom and the device pixels per CSS pixel. Null when the page cannot be read (nothing
   * loaded, a renderer gone). Hosts without it leave the chrome to `Tab.zoom` and no scroll
   * offset.
   */
  viewport?(): Promise<PageViewport | null>

  // Site information (optional).
  /** Certificate of the main frame's connection; null on http pages or when unavailable. */
  certificate?(): Promise<SiteCertificate | null>

  // Page controls (optional – hosts without them, Electron today, present pages as they are).
  /**
   * Desktop site: a desktop user agent and client hints plus the desktop layout width. Takes
   * effect on the next load; the core reloads when the user asks for it.
   */
  setDesktopMode?(on: boolean): void
  /**
   * Darken a page that has no dark theme of its own (algorithmic darkening). Hosts apply it only
   * while the chrome itself is dark; pages that declare `color-scheme: dark` are left alone.
   */
  setDarkening?(on: boolean): void

  // The new tab page (optional – hosts without `capabilities.newTabPage` leave it out).
  /** Push fresh state into a `zen://newtab` page (theme, settings, shortcuts, most visited). */
  sendNewTabState?(state: NewTabPageState): void
  /** Tell a `zen://newtab` page to carry out what its tile menu picked (remove, with Undo). */
  sendNewTabCommand?(command: NewTabPageCommand): void
  // Web apps (optional): browser → page-script messages for the install-prompt polyfill.
  postToPage?(message: PageHostMessage): void
}

export type { PageRules } from '../shared/types'
export type { ContentRules } from '../shared/contentRules'

export interface TabViewHost {
  /** Create the live page for `tab`, attached to `host`'s window. */
  createView(tab: Tab, events: TabViewEvents, host: WindowHost): TabView
  /**
   * True when the core may show a tab switched to or woken on the activate commit, at the
   * frame's last reported rect, under the page it replaces until that page's word that it has
   * painted (`TabView.shownPainted`) or the ceiling (`ZenWindow.showOnCommit`, W8-P0): the
   * host's views give the word, and its stand-in protocol bears a page shown ahead of the
   * layout report. Left out (or false), every page is shown by the report, as before – the
   * Android chassis, whose chrome sequences its own cover against the host's frames.
   */
  readonly showsOnCommit?: boolean
  /**
   * Create a second live page for `tab` – the reader's cover (`TabManager.cover`; the glossary
   * of the tree's four "covers" stands there): the `zen://reader` document drawn over the tab's
   * own page, which stays alive and unmoved beneath it, so leaving the reader uncovers the page
   * as it was – no load, no history entry (Chrome's immersive reading mode is an overlay over
   * the tab's contents in the same way).
   * The cover is not the tab's page to the host's own maps (a request's `tabId`, the extension
   * API's view of the tab stay the page's). Hosts that hold one page per tab id (Android's
   * WebViews) leave it out; the reader then loads as a navigation of the tab.
   */
  createCover?(tab: Tab, events: TabViewEvents, host: WindowHost): TabView
  /**
   * A view created for one tab id now belongs to another (a new tab page preloaded under a
   * placeholder id becomes a real tab); hosts that map their web contents to tabs update the map.
   */
  retargetView?(view: TabView, tabId: string): void
  /**
   * Shortcut table changed – hosts that pre-filter native key events refresh their copy.
   * `table` is the table the bindings were flattened from (action, group, label, layouts), for a
   * host whose system lists the shortcuts natively (Android's keyboard-shortcut helper, Meta + /).
   */
  setShortcuts?(bindings: KeyBinding[], table: readonly Shortcut[]): void
  /** Page controls changed – hosts that decide per navigation refresh their copy of the rules. */
  setPageRules?(rules: PageRules): void
  /**
   * The per-site content settings enforced at the load path changed (`shared/contentRules`):
   * hosts whose engine must have its answer before a request leaves (the Android WebView's
   * `WebSettings`) keep a copy; the desktop asks the core directly and leaves this out.
   */
  setContentRules?(rules: ContentRules): void
}

/**
 * The custom background image of the new tab page. The host owns the bytes (a copy of the picked
 * file in its profile directory, served to the page under `zen://newtab-background`); the core
 * only ever sees the address it hands the page.
 */
export interface NewTabBackgroundHost {
  /**
   * Address of the current image, or null when none is set: a `zen://` address where the host
   * serves the file (the desktop's page), a data URL where the chrome paints the page itself
   * (the phone's).
   */
  current(): string | null
  /**
   * Let the user pick an image file with the host's dialog; resolves with its new address, or
   * null when cancelled. Hosts without a file dialog leave it out and take `set` instead.
   */
  pick?(win: ZenWindow): Promise<string | null>
  /**
   * Keep an image the chrome read itself (the phone's file chooser hands the page a data URL),
   * or with null let it go. Throws when the data is not an image or too large to keep.
   */
  set?(dataUrl: string | null): Promise<void>
  clear(): Promise<void>
  /**
   * The colour the current image suggests for the space's accent (NTP-14), as `#rrggbb` fitted
   * by `shared/imageColor.ts`: the host decodes the picture (it holds the bytes) and hands the
   * pixels of a small resample to `imageAccentHex`. Null with no image, or one the host cannot
   * decode. Hosts without a decoder leave it out; the core then offers no suggestion.
   */
  accent?(): Promise<string | null>
}

// ---------------------------------------------------------------------------
// Windows
// ---------------------------------------------------------------------------

/** The host side of one browser window: its chrome web view and native frame. */
export interface WindowHost {
  readonly alive: boolean
  send<K extends EventName>(name: K, payload: Events[K]): void
  focusChrome(): void
  /**
   * Which document holds the keyboard: the chrome's own, some other web view (a tab view, which
   * the core recognises through `TabView.isFocused`, or a view another surface owns, such as an
   * extension's popup), or none. Hosts that cannot tell leave it out.
   */
  focusedDocument?(): 'chrome' | 'other' | 'none'
  openChromeDevTools(): void
  contentSize(): { width: number; height: number }
  isFullScreen(): boolean
  setFullScreen(fullscreen: boolean): void
  /**
   * The window is a kiosk (the desktop's `--kiosk`): fullscreen for its life, without the
   * chrome, the fullscreen hint or a way out by keyboard – the host refuses `setFullScreen(false)`.
   * Hosts without the mode leave it out.
   */
  readonly kiosk?: boolean
  isMaximized(): boolean
  isFocused(): boolean
  isVisible(): boolean
  minimize(): void
  maximize(): void
  unmaximize(): void
  show(): void
  focus(): void
  close(): void
  /** Set the native window title (Alt+Tab / taskbar / Dock); hosts throttle rapid updates. */
  setTitle(title: string): void
  /** Bounds to remember for session restore (null when the host has no movable windows). */
  normalBounds(): Rect | null
  /**
   * Where the chrome's document sits on the screen right now (DIP), for turning a screen point
   * into chrome coordinates; hosts without movable windows leave this out.
   */
  contentBounds?(): Rect | null
  /** The display the window is on (the host's id), remembered with its bounds; hosts with one display leave this out. */
  displayId?(): number | null
  /** Brief vibration for a gesture landmark; hosts without haptics leave this out. */
  haptic?(kind: HapticKind): void
  /** Recolour the native caption buttons drawn over the chrome (hosts with an overlay). */
  setCaptionColors?(colors: CaptionColors): void
  /**
   * The marked chrome element (`data-zen-menu`) under a point of the chrome document, for the
   * chrome's own context menus – with the tab it acts on (`data-zen-menu-tab`) and, for a
   * toolbar control's button, which control (`data-zen-menu-control`); hosts whose chrome draws
   * its menus itself leave it out.
   */
  menuTargetAt?(
    x: number,
    y: number
  ): Promise<{ target: string; tabId: string | null; control?: string | null } | null>
  /**
   * The box of the chrome document's focused element (chrome CSS pixels, window coordinates),
   * where a menu the keyboard asked for hangs (§9.23); null when nothing but the document has
   * the focus. Hosts whose chrome draws its menus itself leave it out.
   */
  focusedRect?(): Promise<Rect | null>
  /**
   * Show the popup surface – a second chrome document (`index.html?surface=popup`: the autofill
   * picker, the selection's mini menu) floated above the page views – at `bounds` (window CSS
   * pixels), or take it down with null. It never takes the keyboard when shown; the page the
   * picker or the menu hangs from keeps it. Hosts without a layered view
   * (`HostCapabilities.popupSurface` false) leave this out.
   */
  setPopupSurface?(bounds: Rect | null): void
}

export interface WindowCreateInit {
  bounds: Rect | null
  /** The display `bounds` were saved on; the window goes back to it when it is still there. */
  displayId: number | null
  maximized: boolean
  /** Offset the new window from this one (new windows cascade like Firefox). */
  cascadeFrom: ZenWindow | null
  title: string
  chrome: WindowChrome
  material: WindowMaterial
  /** Solid colour approximating the space gradient, painted before the chrome loads. */
  backgroundColor: string
  /** Colours for native caption buttons drawn over the chrome. */
  captionColors: CaptionColors
  /**
   * The web app of a standalone window (`chrome` `app`): hosts show its icon on the frame and
   * in the taskbar where they can; null for browser windows.
   */
  app: AppWindowInfo | null
}

export interface WindowHostFactory {
  create(win: ZenWindow, init: WindowCreateInit): WindowHost
}

// ---------------------------------------------------------------------------
// Menus, dialogs, misc
// ---------------------------------------------------------------------------

/**
 * Items the host implements itself. The editing roles work in every menu; the rest are the
 * standard entries of a macOS menu bar (`window`, `help` and `services` mark a whole submenu as
 * the system's Window, Help or Services menu).
 */
export type MenuRole =
  | 'undo'
  | 'redo'
  | 'cut'
  | 'copy'
  | 'paste'
  | 'pasteAndMatchStyle'
  | 'delete'
  | 'selectAll'
  | 'startSpeaking'
  | 'stopSpeaking'
  | 'about'
  | 'services'
  | 'hide'
  | 'hideOthers'
  | 'unhide'
  | 'quit'
  | 'minimize'
  | 'zoom'
  | 'front'
  | 'window'
  | 'help'

/**
 * The modifier keys held when a menu row was picked, where the host can tell (a native menu's
 * click event): the back/forward stack's rows open their entry in a new tab on Ctrl+click
 * (⌘+click on macOS), as Chrome's do (shortcuts-menus-93).
 */
export interface MenuClickEvent {
  control: boolean
  meta: boolean
  shift: boolean
  alt: boolean
}

/** Chrome's "open in a new tab" modifier on a click: Ctrl, or ⌘ on macOS (either is taken on every host). */
export function opensInNewTab(event: MenuClickEvent | undefined): boolean {
  return Boolean(event && (event.control || event.meta))
}

export interface MenuItemTemplate {
  type?: 'normal' | 'separator' | 'checkbox' | 'radio'
  label?: string
  enabled?: boolean
  checked?: boolean
  role?: MenuRole
  /**
   * A name the item keeps from one opening to the next (`icon.forward`, `row.settings`, the
   * phone app menu's items alone carry one): what a saved order names (`settings.menuOrder`,
   * `shared/menuOrder.ts`) and what the sheet's edit mode moves. Serialised ids are numbered per
   * opening and stand for the click, not the item; native menu hosts ignore the key.
   */
  key?: string
  /**
   * A favicon or extension icon (`data:` URL) shown before the label where the host's menus can
   * (recently closed entries, `chrome.contextMenus` items).
   */
  icon?: string | null
  /**
   * A tab group's mark before the label of a renderer-drawn menu's row (the app menu's Tab
   * Groups submenu, shortcuts-menus-111): the chrome draws the one group glyph from the group's
   * colour and icon, the ring for a saved group. Native menu hosts draw the row as text.
   */
  group?: MenuGroupMark
  /**
   * Another device's mark before the label of a renderer-drawn menu's row (the app menu's Send
   * to Your Devices submenu; services pass 4): the chrome draws the device's kind glyph, the
   * stand-in for a kind it did not announce. Native menu hosts draw the row as text.
   */
  device?: MenuDeviceMark
  /**
   * An icon-row item of a renderer-drawn menu (the phone app menu's first group, design language
   * v2 §9.3): the chrome draws the glyph in a 44 px button named by `label`. Native menu hosts
   * have no such row and ignore it; the phone layout alone builds one.
   */
  glyph?: MenuGlyph
  submenu?: MenuItemTemplate[]
  /**
   * The pick. A host that knows the modifier keys held on it (Electron's native menus) passes
   * them; a renderer-drawn menu or a phone sheet passes nothing, and a handler that does not
   * care ignores the argument.
   */
  click?: (event?: MenuClickEvent) => void
  /**
   * The shortcut action the item stands for. The core fills `accelerator` from the active key
   * table, and runs the action when the item has no `click` of its own.
   */
  action?: ShortcutAction
  /**
   * The chord shown after the label, in Electron's accelerator syntax (`Ctrl+Shift+N`; macOS
   * draws it as glyphs). Display only: the key table handles the keys, so hosts must not
   * register it.
   */
  accelerator?: string
  /**
   * The same chord as the user reads it (`formatChord`: `Ctrl+Shift+N`, `⌘⇧N` on macOS), for a
   * menu the renderer draws itself (`RendererMenuHost`, the desktop's in-chrome app menu): a
   * native menu draws `accelerator` in the OS's own spelling and ignores this.
   */
  hint?: string
  /**
   * A plain sentence rather than a command – a menu's empty state (design language v2 §9.17:
   * "No recently closed tabs", sentence case, no full stop). A renderer-drawn menu writes it in
   * the deemphasised ink on a row of its own that takes no focus and answers no click; a native
   * host has no such row and shows the disabled item `enabled: false` makes of it.
   */
  note?: boolean
  /**
   * A destructive item (Close Group, Delete Group): a renderer-drawn menu writes it in the
   * danger ink (v2 §9.1, as the phone's sheets do), a native host draws it as any other.
   */
  danger?: boolean
  /**
   * An item whose action mounts a field of the chrome's own (Rename Group…, Rename Tab…): a
   * renderer-drawn menu's pick leaves the keyboard in the chrome for it instead of handing the
   * focus back to the page as every other pick does – the host's focus move would otherwise land
   * on the page while the field is mounting and blur it away (the tablet's rename, nightly
   * `tablet-groups` §6). A native menu host has no such hand-back and ignores it.
   */
  keepsKeyboard?: boolean
  /**
   * A mark after the label (`MenuItemDescriptor.mark`): `managed` is Chrome's `ic_domain` on the
   * "Managed Browser" row (TB-13), which a renderer-drawn menu draws in the row's trailing slot;
   * a native host draws the text.
   */
  mark?: 'managed'
}

export type MenuSource =
  | 'page'
  | 'tab'
  | 'selection'
  | 'space'
  | 'folder'
  | 'newtab'
  | 'topsite'
  | 'app'
  /** An extension's toolbar button's context menu (a context menu: native on the desktop). */
  | 'extension'
  | 'bookmark'
  | 'history'
  | 'download'
  /** A reading list row's menu (W6-1). */
  | 'readingList'
  | 'urlbar'
  | 'translate'

/** The apps a `tel:` or `mailto:` link's menu items hand the link to (`ShellHost.openLinkIn`). */
export type LinkAppTarget = 'call' | 'message' | 'addContact' | 'email'

export interface MenuPopupOptions {
  source: MenuSource
  win: ZenWindow
  /**
   * Where to open, in chrome CSS pixels: the anchor of renderer-hosted menus, and of native menus
   * opened from a control rather than the pointer. Omitted: native menus open at the pointer.
   */
  x?: number
  y?: number
  /** Opened by the keyboard: the first item starts selected so the arrow keys take over at once. */
  keyboard?: boolean
  /**
   * The box of the element the menu belongs to (chrome CSS pixels, window coordinates): the
   * focused element for Shift+F10 and the Menu key, a "⋯" button for its press. A native host
   * hangs the menu from its bottom-left (§9.23) in preference to `x`,`y`; the phone's sheets
   * have no position to read.
   */
  rect?: Rect
  /**
   * The link's or image's header (PUI-18) for the phone's sheet: the renderer-drawn host carries
   * it to the sheet; hosts with native menus have no header to draw and leave it be.
   */
  header?: MenuHeader
  /**
   * What the renderer-drawn surface calls the menu – the phone's sheet title, the tablet
   * popover's name – when the source's generic name is not it: the tab overview's ⋯ menu is
   * titled as the overview is ("Work · 10 tabs"; cleanup spec §4, `MenuDescriptor.title`).
   * Native menus have no title to draw and leave it be.
   */
  title?: string
  /**
   * The phone app menu's keys in the build's default order, for the sheet's edit mode (TB-22;
   * `MenuDescriptor.defaultOrder`). Native hosts have no edit mode and leave it be.
   */
  defaultOrder?: string[]
}

export interface MenuHost {
  popup(items: MenuItemTemplate[], options: MenuPopupOptions): void
  /** Renderer-hosted menus report clicks/dismissals back through these. */
  activate?(menuId: string, itemId: string): void
  dismiss?(menuId: string): void
  /**
   * Hosts with a menu bar (macOS) show `menus` as the application menu: one entry per top-level
   * menu, roles where the system provides the menu. Called at start and whenever what the menus
   * show changed; hosts without a menu bar leave it out.
   */
  setApplicationMenu?(menus: MenuItemTemplate[]): void
}

export interface ConfirmOptions {
  message: string
  detail?: string
  okLabel: string
  cancelLabel: string
  /** Visual hint for destructive confirmations. */
  danger?: boolean
}

export interface PickedTextFile {
  name: string
  text: string
}

export interface SaveTextFileOptions {
  title: string
  /** Suggested file name, extension included (e.g. `bookmarks.html`). */
  defaultName: string
  extensions: string[]
  /** MIME type for hosts whose pickers filter by type (Android's document picker). */
  mimeType: string
  text: string
}

export interface DialogHost {
  confirm(options: ConfirmOptions, win?: ZenWindow): Promise<boolean>
  /**
   * Let the user pick text files (e.g. CSS mods); resolves with their contents. `maxBytes` lifts
   * a host's default size cap for files that are legitimately large (a bookmarks HTML with its
   * favicons inline); a file over the cap is left out of the result.
   */
  pickTextFiles(
    options: { title: string; extensions: string[]; maxBytes?: number },
    win?: ZenWindow
  ): Promise<PickedTextFile[]>
  /** Save text where the user chooses (bookmark export); false when cancelled or failed. */
  saveTextFile(options: SaveTextFileOptions, win?: ZenWindow): Promise<boolean>
  /**
   * Let the user pick files to open as pages ("Open File…"); resolves with their paths, empty
   * when cancelled. Hosts whose pages cannot show local files leave it out.
   */
  pickFiles?(options: { title: string }, win?: ZenWindow): Promise<string[]>
}

/**
 * Where permission prompts are shown. The core's own implementation queues them per tab for the
 * chrome to render as non-modal bubbles (answered by `permissions.respond`); a host may supply
 * its own through `Platform.permissionPrompts` instead.
 */
export interface PermissionPromptHost {
  /** Show the prompt; resolves with the user's answer, or null when it was withdrawn unanswered. */
  show(request: PermissionPrompt): Promise<PermissionPromptAnswer | null>
  /** Withdraw a pending prompt (its page navigated away, its tab closed). */
  cancel(id: string): void
}

export interface ClipboardHost {
  /**
   * `sensitive` marks a password or card number: hosts whose clipboard has a preview (Android 13+
   * `ClipDescription.EXTRA_IS_SENSITIVE`) hide the value there; the core clears it again after
   * the configured timeout through `clearText`.
   */
  writeText(text: string, sensitive?: boolean): void
  /** Fetch an image and put it on the clipboard; resolves false when unsupported / failed. */
  writeImageFromUrl(url: string): Promise<boolean>
  /**
   * The clipboard's plain text ('' when it holds none). Hosts that cannot read the clipboard
   * leave it out; the URL bar's paste-and-go actions then do nothing.
   */
  readText?(): Promise<string>
  /**
   * Empty the clipboard if it still holds exactly `expected` (a secret copied earlier); a
   * clipboard the user has meanwhile used for something else is left alone. Hosts without it
   * cannot clear, and the core says so in the copy toast.
   */
  clearText?(expected: string): Promise<void>
  /**
   * What the clipboard holds, from its DESCRIPTION alone (Android's
   * `getPrimaryClipDescription()`: mime types, the system's URL classification, the sensitive
   * flag, the timestamp) – never its content, which Android 12+ announces to the user with a
   * toast. Hosts with it get the URL bar's "Link you copied" / "Text you copied" row; `none`
   * for an empty, stale (over ten minutes), sensitive or unreadable clip.
   */
  peek?(): Promise<ClipboardPeekKind>
  /**
   * The clipboard's text, read ONCE when the user reveals or picks the clipboard row (the
   * system may toast the read); '' when it holds none.
   */
  read?(): Promise<string>
  /**
   * The clipboard's text AND, when its first item carries one, its image as a bounded PNG
   * (base64), for a page's `navigator.clipboard.read()` behind the `clipboard-read` prompt
   * (`ClipboardReadService`; MW-38) – one read, one system toast, both representations. Hosts
   * without it hand the text alone through `readText`; `readText()` never asks for the image.
   */
  readItems?(): Promise<ClipboardReadItems>
  /**
   * The clip on the clipboard now was OPENED through the row (the pick, not a reveal): `peek`
   * answers `none` for it until the clipboard changes (Chrome's `SuppressClipboardContent`),
   * so the row does not offer the same link again on the next focus. Hosts without it offer it
   * again.
   */
  markUsed?(): void
}

export interface ShellHost {
  openExternal(url: string): void
  openPath(path: string): Promise<void>
  showItemInFolder(path: string): void
  /**
   * The system share sheet (`capabilities.share`). Resolves once the sheet is up – or, with
   * `payload.awaitOutcome`, once it has closed, with how it ended (`shared`: a target took the
   * share; `aborted`: the sheet was dismissed), for a page's `navigator.share` promise. Hosts
   * without one leave it out and the core copies the link instead.
   */
  share?(payload: SharePayload): Promise<ShareOutcome | void>
  /**
   * The chrome's answer to the host's own share panel (Android below 14, SH-03; the host sent
   * `share.panel` and holds the share's intent under the panel's id): send it to the chosen app,
   * open the system sheet for More, or let it go. Absent on hosts whose share sheet is the
   * system's alone (the desktop).
   */
  sharePanelAction?(action: SharePanelAction): Promise<void>
  /**
   * The QR code sheet's Download (SH-06; the host sent `qr.code` for the share sheet's "QR code"):
   * keep the link's code as a picture in Downloads and say so. Absent on hosts whose share sheet
   * has no QR code option (the desktop).
   */
  downloadQrCode?(url: string): Promise<void>
  /** The OS screen for which links open in this app (`capabilities.appLinkSettings`). */
  openAppLinkSettings?(): void
  /**
   * A phone number's or an email address's own apps (Chrome for Android's link items, PUI-22):
   * the dialer with the number filled in (`call`), a new text to it (`message`), the contacts
   * app's new-contact form (`addContact`), a new mail to the address (`email`). `url` is the
   * link's `tel:` or `mailto:` URL as it stands. Hosts without those apps leave it out.
   */
  openLinkIn?(target: LinkAppTarget, url: string): void
  /**
   * The OS screen for this app's notifications (Android's per-app notification settings, where
   * each channel is turned on or off); hosts whose notifications the OS does not manage leave it out.
   */
  openNotificationSettings?(): void
  /**
   * The OS screen where encrypted DNS is set for every app (Android's Private DNS); for hosts
   * without a resolver of their own (`capabilities.secureDns` false).
   */
  openPrivateDnsSettings?(): void
  /**
   * The OS's keyboard settings (Android's "On-screen keyboard"), where the spell checker that
   * checks the WebView's fields is chosen; for hosts without a spellchecker of the browser's own.
   */
  openKeyboardSettings?(): void
  /**
   * The computer's proxy settings panel (Settings › System, Chrome's "Open your computer's
   * proxy settings"): Windows Settings' Proxy page, macOS's Network › Proxies, the Linux
   * desktop's network settings by Chrome's table of desktops. Resolves with whether one opened;
   * the desktop host's alone – a phone's proxy is its network's.
   */
  openProxySettings?(): Promise<ProxySettingsDoor>
}

/**
 * The host's spellchecker: Chromium's per-session Hunspell checker on Electron (Windows, Linux;
 * dictionaries download from Chromium's CDN on a language's first use), the OS's checker with the
 * OS's languages on macOS. Android's WebView has none of the browser's own – the system spell
 * checker service the keyboard settings name checks its fields – so that host leaves this out,
 * and Settings shows the limit with `ShellHost.openKeyboardSettings`.
 */
export interface SpellcheckHost {
  /**
   * The host follows the OS's languages and ignores the list it is given (macOS): the languages
   * are shown, not chosen.
   */
  readonly systemLanguages: boolean
  /** The UI languages (BCP-47), most preferred first: a fresh profile checks in the first with a dictionary. */
  readonly locales: readonly string[]
  /** Every dictionary code the host can check in (`session.availableSpellCheckerLanguages`). */
  availableLanguages(): string[]
  /** Check (or stop checking) the fields, in these languages, in every session present and future. */
  apply(enabled: boolean, languages: readonly string[]): void
  /** A dictionary's download and initialisation as Chromium reports them, by language code. */
  onDictionaryStatus(listener: (code: string, status: SpellcheckDictionaryStatus) => void): void
  /** The custom dictionary – the words "Add to Dictionary" collected – one per profile. */
  listWords(): Promise<string[]>
  /** False when the word was there already (or is not a word). */
  addWord(word: string): Promise<boolean>
  removeWord(word: string): Promise<boolean>
}

/**
 * A page asked to leave the web. The host holds the navigation, describes it to the core with
 * `Browser.externalProtocols.request`, and the core answers here once the user (or a remembered
 * choice) has decided; `allow` hands the link to the other app.
 */
export interface ExternalProtocolHost {
  respond(requestId: string, allow: boolean): void
}

/**
 * What the host does with the privacy settings the core cannot enforce from inside the request
 * engine's rule sets: the third-party cookie policy, the `Sec-GPC` / `DNT` headers and their
 * `navigator` flags, the plaintext exemptions of HTTPS-only mode (applied at once, before the
 * rule set catches up on hosts that compile it asynchronously) and, on desktop, secure DNS.
 * `apply` runs once the browser is up and again after every change; the host keeps the copy.
 */
export interface PrivacyHost {
  apply(flags: PrivacyFlags): void
  /**
   * The Safe Browsing feed table this build ships for `id` (the JSON document
   * `SafeBrowsingService` persists, as text), or null when the build has no snapshot of it.
   */
  bundledSafeBrowsingFeed?(id: string): Promise<string | null>
  /**
   * One of the lookalike check's bundled tables (`resources/lookalikes/<name>.txt.gz`, shipped
   * gzipped and handed over as text): `tranco-top`, the most visited registrable domains;
   * `confusables`, Unicode's confusable characters with a Latin prototype. Null when the build
   * has no copy – the check then stays off, as it does before the tables are read.
   */
  bundledLookalikeTable?(name: LookalikeTableName): Promise<string | null>
  /**
   * Who holds the Safe Browsing tables. `'core'` (the default): the service loads them from the
   * feed documents at start and answers `lookup` itself; Electron's request handler asks it for
   * every request. `'host'`: the host reads the documents the service writes and checks
   * requests against tables of its own (Android's Kotlin engine, `privacy/SafeBrowsing.kt`,
   * which reports a refused navigation as the `unsafe` view event); the service then builds no
   * table, reads the documents after start – off the boot path – for their metadata alone (the
   * refresh schedule, the status card) and asks {@link lookupSafeBrowsing} where it needs a
   * table's word (a download's verdict).
   */
  readonly safeBrowsingTables?: 'core' | 'host'
  /**
   * With `safeBrowsingTables: 'host'`: the host's tables' word on `url` under its own switch and
   * bypasses – the hit, or null for nothing listed (or tables not loaded yet).
   */
  lookupSafeBrowsing?(url: string): Promise<SafeBrowsingHit | null>
}

/**
 * The device's connectivity as the host sees it (`core/connectivity.ts`): Android's
 * `ConnectivityManager` reports a network with internet access that has been validated
 * (`ConnectivityMonitor.kt`). The host's word is raw – a Wi-Fi to mobile switch reports lost
 * then available within a second – and the core debounces it before the chrome shows anything.
 * Hosts without it are online for good: no banner, no self-reloading error pages.
 */
export interface ConnectivityHost {
  /** The host's current verdict. */
  isOnline(): boolean
  /** Hear every change of the verdict as the host reports it; returns the unsubscribe. */
  onChange(listener: (online: boolean) => void): () => void
}

/**
 * What the host does for the core's background work (`core/background/work.ts`): the worker the
 * heavy parsing and hashing of the Safe Browsing feeds and the filter lists runs in, and the
 * hold a demo harness puts on the startup sweeps. Both optional: without a worker the work runs
 * on the main thread in chunks; without a hold the sweeps run on their schedule.
 */
export interface PerformanceHost {
  /**
   * Spawn the background worker (a module Web Worker in the Android chrome, a `worker_threads`
   * worker in Electron's main process) serving `CORE_BACKGROUND_TASKS` and the host's own tasks;
   * null when this host cannot (the preview host, a test).
   */
  createBackgroundWorker?(): BackgroundWorkerHandle | null
  /**
   * Whether the startup sweeps should wait: true while the demo harness's scenes run (Android:
   * the `holdBackgroundWork` boot flag from the launch intent's extra; Electron:
   * `--hold-background-work`). Consulted every `HOLD_RECHECK_MS` by a sweep whose time has come;
   * the `performance.releaseBackgroundWork` command ends the hold whatever this says. Never true
   * in production: no host sets it on its own.
   */
  holdBackgroundWork?(): boolean
}

export interface NetHost {
  fetchText(
    url: string,
    options: {
      signal?: AbortSignal
      headers?: Record<string, string>
      /** Overall time limit; hosts default to a few seconds (suggestions, Live Folders). */
      timeoutMs?: number
      /**
       * The most body bytes the host reads: a body past it fails the fetch (`ok: false`) with
       * the download stopped there, so a caller's cap (an OpenSearch description's 64 KB)
       * bounds the transfer and not only what is kept of it. Unset: the host's own limit.
       */
      maxBytes?: number
      /** `POST` with `body` (the network location query); GET without. */
      method?: 'GET' | 'POST'
      body?: string
    }
  ): Promise<{
    ok: boolean
    status: number
    text: string
    /** Response headers the caller may condition a later fetch on (`etag`, `last-modified`), lowercase names. */
    headers?: Record<string, string>
  }>
  /**
   * Whether `host` resolves in DNS (Chrome's intranet probe behind "Did you mean to go to
   * http://host/?"). Resolves false on any failure; hosts without a resolver leave it out and
   * the URL bar offers no such row.
   */
  resolveHost?(host: string, options: { signal?: AbortSignal }): Promise<boolean>
}

/**
 * Live-download control; the core keeps the records, the host owns the transfers. Hosts write
 * in-flight files under `PARTIAL_SUFFIX` and hand the final name over only in `release`, which
 * is how flagged files stay quarantined until the user keeps them.
 */
export interface DownloadHost {
  /**
   * Who retries a transient network interruption: the core (default) schedules `resume` with
   * backoff once the host reports the network back, or the host's own downloader does before
   * the interruption ever reaches the core (Android's `Downloads.kt`), in which case the core
   * schedules nothing so no interruption is retried twice.
   */
  readonly autoResume?: 'core' | 'host'
  /**
   * Whether the machine has a network right now (Electron `net.isOnline()`); the core holds an
   * automatic resume until it does. Hosts without an answer leave it out: the core assumes online.
   */
  isOnline?(): boolean
  /** Call `listener` once the network is back (or is up already); returns the unsubscribe. */
  onOnline?(listener: () => void): () => void
  pause(id: string): void
  /** Continue a paused or resumable interrupted transfer; after a restart only the record is known. */
  resume(item: DownloadItem): void
  cancel(id: string): void
  /**
   * A fresh request for the same URL and referrer, reported through `begin` with
   * `resumes: item.id` so the row keeps its identity.
   */
  retry(item: DownloadItem): void
  /**
   * Rename the finished partial file to `item.finalName`; resolves with where it ended up.
   * `notify` is the "notify on complete" setting for hosts whose downloader owns the completion
   * notification (Android); desktop notifications are the desktop program's, from `download.changed`.
   */
  release(
    item: DownloadItem,
    options: { notify: boolean }
  ): Promise<{ savePath: string; finalName: string } | null>
  /** Delete the partial or quarantined file (nothing to do when it is already gone). */
  deletePartial(item: DownloadItem): Promise<void>
  /**
   * Whether a completed download's file is still at `item.savePath` (a stat on desktop, a
   * content query on Android): cheap, run over the list when it loads and on demand.
   */
  exists(item: DownloadItem): Promise<boolean>
  /**
   * Delete a completed download's file (Chrome's "Delete file"; desktop `fs.rm`, Android the
   * MediaStore or SAF document behind the recorded URI): `missing` when it was gone already,
   * `failed` when it is still there (locked, a folder, no permission).
   */
  deleteFile(item: DownloadItem): Promise<'deleted' | 'missing' | 'failed'>
  open(item: DownloadItem): Promise<void>
  /**
   * Chrome's "Open with": the system's chooser of apps for the file, whatever the default is
   * (the PDF viewer's escape to another app). Hosts without a chooser leave it out and the core
   * opens the file as `open` would.
   */
  openWith?(item: DownloadItem): Promise<void>
  /** The system share sheet with the file itself (`capabilities.share`); hosts without one leave it out. */
  share?(item: DownloadItem): Promise<void>
  showInFolder(item: DownloadItem): void
  /** Folder picker for Settings › Downloads; resolves with the chosen directory or null. */
  chooseDirectory?(win?: ZenWindow): Promise<string | null>
  /**
   * The folder new downloads go to right now (the setting when it names one, else the
   * platform's Downloads folder), for Settings › Downloads › Location; hosts that cannot name
   * one leave it out.
   */
  currentDirectory?(): string
  /**
   * Write a file the browser made itself – the capture UI's Save, holding the picture as bytes
   * – into the folder new downloads go to (the setting, else the platform's), under `name` or
   * the first free variant of it, never over a file there; resolves with where it landed (a
   * path, or Android's `content:` address), null when it could not be written. The core lists
   * the file as a completed download. Hosts without it have no capture save.
   */
  saveFile?(file: { name: string; mimeType: string; data: string }): Promise<string | null>
  /**
   * The app is quitting and the host's engine is about to tear the in-flight transfer down
   * (Chromium cancels it and deletes its file): keep the partial file and return where it now
   * lives, or null when it could not be kept. Synchronous: it runs from the quit handler.
   */
  park?(item: DownloadItem): string | null
  /** Desktop UI plumbing: begin a native drag of a finished file out of the chrome. */
  startFileDrag?(item: DownloadItem, win: ZenWindow): void
  /** Desktop UI plumbing: open the folder downloads land in with the system file manager. */
  openDownloadsFolder?(): void
}

/** What "Clear browsing data" asks the engine to drop, across containers. */
export type EngineDataKind = 'cookies' | 'storage' | 'cache'

/** Engine-side readings for the clear-browsing-data preview; null when the engine cannot count. */
export interface EngineDataCounts {
  /** Distinct cookie domains across the given containers. */
  cookieSites: number | null
  cacheBytes: number | null
}

export interface SessionHost {
  clearContainerData(containerId: string): Promise<void>
  /** Wipe the private-browsing session once its last window closed. */
  clearPrivate(): Promise<void>
  /**
   * Drop the HTTP credentials and client-certificate choices the engine itself cached for this
   * session, so a site asks again (the core forgets its own copies alongside).
   */
  clearAuthCache?(): Promise<void>
  /**
   * The user proceeded past the certificate interstitial: engines that decide certificate errors
   * on their own side (the Android WebView) mirror the core's exception (`CertificateExceptions`)
   * so the next request for the site of `url` over this certificate goes ahead. Resolves once
   * mirrored; the core loads the address again after. Electron asks the core directly.
   */
  allowCertificate?(containerId: string, url: string, fingerprint: string): Promise<void>
  /**
   * Clear browsing data: `kinds` of every listed container. Engines cannot limit these to a
   * time range (Chromium's session API has none), so the core tells the user everything goes.
   */
  clearBrowsingData?(containerIds: string[], kinds: EngineDataKind[]): Promise<void>
  /** Readings for the clear-browsing-data preview across the listed containers. */
  browsingDataCounts?(containerIds: string[]): Promise<EngineDataCounts>
  /**
   * Apply the user's in-app proxy settings to the browsing sessions (desktop). A host without
   * per-session proxy (Android) ignores this; the Settings page still stores the configuration.
   */
  applyUserProxy?(settings: AppProxySettings): void
}

/** Stored data of a site as the host's storage layer reports it. */
export interface SiteStorageReading {
  usageBytes: number | null
  quotaBytes: number | null
  /** Origins of the site that hold data. */
  origins: string[]
}

/** One origin of the site-data viewer as the engine holds it (`SiteDataHost.listOrigins`). */
export interface SiteDataOriginReading {
  /** `scheme://host[:port]`. */
  origin: string
  /** Cookies a page of the origin receives (Electron: the cookies stored under the host). */
  cookies: number
  /** Quota-managed storage in bytes; null where the engine cannot size an origin (Electron). */
  usageBytes: number | null
}

/**
 * Cookies and stored data of one site inside a container, for the site-information sheet and
 * the site-data viewer. Cookie values never cross this boundary – names and attributes are all
 * the chrome shows.
 */
export interface SiteDataHost {
  /** The cookies a page at `url` receives (its host's and its parent domains'). */
  cookies(containerId: string, url: string): Promise<SiteCookie[]>
  storage(containerId: string, site: string): Promise<SiteStorageReading>
  /** Remove the cookies a page at `url` receives; resolves with how many went away. */
  clearCookies(containerId: string, url: string): Promise<number>
  /**
   * Delete the stored data of `site` (hosts that can; an empty `site` asks for the origins
   * alone) or of the given origins (the rest).
   */
  clearStorage(containerId: string, site: string, origins: string[]): Promise<void>
  /**
   * The site-data viewer's raw material for one container: every origin the engine holds
   * cookies or quota-managed storage for. `probe` names origins the core knows of (visited,
   * with permissions) for an engine that cannot enumerate its cookie jar (Android's
   * `CookieManager`) to look up one by one; an engine that can (Electron) ignores it. Hosts
   * without the reading leave it out: the viewer then lists the permissions' origins alone.
   */
  listOrigins?(containerId: string, probe: string[]): Promise<SiteDataOriginReading[]>
  /**
   * Every cookie of the container's jar, values included – the one path where values cross this
   * boundary, for sign-in sync and an agent's sign-in hand-off, both of which encrypt them before
   * they leave the device (`core/sync/signIns.ts`, `core/agent/signInTransfer.ts`). Hosts that
   * cannot enumerate their jar (Android's `CookieManager`) leave it out: they take sign-ins in
   * and publish none.
   */
  jarCookies?(containerId: string): Promise<PortableCookie[]>
  /**
   * Make `site`'s cookies in the container exactly `cookies` (sign-ins from another device): the
   * site's cookies not among them removed, the others set. An empty list signs the site out.
   * Analytics cookies the user's jar holds for the site may stay. Resolves with how many were set.
   */
  replaceSiteCookies?(
    containerId: string,
    site: string,
    cookies: PortableCookie[],
    options?: ReplaceSiteCookiesOptions
  ): Promise<number>
  /**
   * The cookies each of `hosts` receives (`https://<host>/`), values included, for a host that
   * cannot list its whole jar (Android WebView: `CookieManagerCompat.getCookieInfo`). Sign-in
   * sync then reads the jar address by address and publishes a partial document
   * (`core/sync/signIns.ts`). Absent where the host can list the jar (`jarCookies`) or cannot
   * read attributes at all; resolves null where the engine turns out not to offer it.
   */
  probeCookies?(containerId: string, hosts: string[]): Promise<PortableCookie[] | null>
  /** Fire when any container's cookies changed (debounced by the caller); returns the unsubscribe. */
  watchCookies?(listener: () => void): () => void
}

export interface ReplaceSiteCookiesOptions {
  /**
   * Add and update `cookies` only, keeping the site's others: what a device that sees only part
   * of its jar (the phone) sent cannot say which of this jar's cookies are gone.
   */
  merge?: boolean
  /** Where a host that reads its jar by address looks for the site's cookies to clear. */
  hosts?: string[]
}

export interface AppHost {
  quit(): void
  /** Quit and start again (after changing the process profile). */
  relaunch(): void
  /** The last browser window closed (desktop hosts quit here except on macOS). */
  lastWindowClosed(): void
  /**
   * Show the app under this icon colour from now on: the launcher alias on Android, the window
   * and taskbar icons (Windows, Linux) or the Dock icon (macOS) on desktop. Called once at start
   * with the persisted choice and again whenever the setting changes.
   */
  setAppIcon?(id: AppIconId): void
  /**
   * Whether this app is the system's default browser. Android answers from the browser role
   * (`app.isDefaultBrowser` over the bridge); hosts without `capabilities.defaultBrowser` resolve
   * null, meaning "not supported here".
   */
  isDefaultBrowser(): Promise<boolean | null>
  /**
   * What the OS screen for which links open in this app (`ShellHost.openAppLinkSettings`) is
   * set to (DEF-06): whether the system hands web links from other apps to this app – Android
   * 12+'s link-handling switch (`DomainVerificationManager`), the default handler of a plain
   * `http://` link before it. Read with the role at start and on every return to the
   * foreground; hosts without the screen leave it out.
   */
  appLinkState?(): Promise<AppLinkState | null>
  /**
   * Ask the system to make this app the default browser (`app.requestDefaultBrowser`): the role
   * dialog on Android 10+, which answers with the outcome; the default-apps settings screen on
   * Android 8–9, which resolves null once the user comes back so the core reads the role again.
   * Unsupported hosts resolve null without doing anything.
   */
  requestDefaultBrowser(): Promise<boolean | null>
  /**
   * The OS emoji picker for the focused text field (Chrome's "Emoji" in editable menus); present
   * only where the system has one (Windows, macOS).
   */
  showEmojiPanel?(): void
  /**
   * What the system does to a window whose title bar is double-clicked, read live from the
   * user's setting: macOS's System Settings › Desktop & Dock › "Double-click a window's title bar
   * to" (the `AppleActionOnDoubleClick` user default). Only the macOS host has it; the chrome's
   * empty caption room follows it (`captionDoubleClickEffect`), and toggles maximise elsewhere.
   */
  titleBarDoubleClickAction?(): TitleBarDoubleClickAction
  /**
   * The desktop drives' stand-in for the macOS hold-to-quit (`--test-quit-hold` on the command
   * line; never set in a normal launch): the quit chord holds on this host whatever its OS, so
   * the "Hold ⌘Q to Quit" overlay can be driven and measured under an X server. Hosts without
   * it hold on macOS alone (`QuitHoldService.applies`).
   */
  quitHoldEverywhere?(): boolean
}

/** The three choices of macOS's title-bar double-click setting. */
export type TitleBarDoubleClickAction = 'zoom' | 'minimize' | 'none'

/**
 * The OS colour scheme as the engine sees it. Desktop hosts read it from the native theme so the
 * chrome follows a system-wide flip without waiting for the renderer's media query, which on
 * Windows can lag behind or disagree with it; hosts without this leave the renderer to
 * `prefers-color-scheme`.
 */
export interface ThemeHost {
  /** Whether the engine resolves the scheme to dark right now. */
  systemDark(): boolean
  onChanged(listener: () => void): void
  /** Which scheme pages and native UI use; `system` follows the OS. */
  setSource(scheme: ColorScheme): void
  /**
   * The OS accent colour, `#rrggbb`, or null where the OS has none the host can read (Settings ›
   * Appearance › Use system accent colour, settings-116). The Electron host reads Windows' and
   * macOS's through `systemPreferences.getAccentColor` and has no reading on Linux; a host
   * without the method has no accent to follow, and the row is held.
   */
  systemAccent?(): string | null
  /** The OS accent changed (Windows' `accent-color-changed`, macOS's system colours notice). */
  onAccentChanged?(listener: () => void): void
}

/**
 * The page fonts (Settings › Appearance › Customize fonts, CT-25) as the engine takes them:
 * the Electron host puts them into every new page view's web preferences and, where the view's
 * debugger is free, applies them to open pages through the DevTools protocol; the Android host
 * sets every tab WebView's `WebSettings`. Called at boot and whenever the setting changes (a
 * Settings row, a sync merge). Hosts without page fonts of their own leave this out.
 */
export interface PageFontsHost {
  apply(fonts: PageFontSettings): void
}

/**
 * The preferred languages (Settings › Languages, CT-41) as the pages see them: the Electron
 * host sets every session's `Accept-Language` from the list (`session.setUserAgent(ua,
 * acceptLanguages)`), at boot and on change, private session included. Android's WebView sends
 * the system's languages and offers no way to set them (`capabilities.pageLanguages` is off
 * there), so that host has no `LanguagesHost`; the list still drives translate and spellcheck.
 *
 * Recorded limit (desktop): only the request header follows. Electron fills a renderer's
 * `navigator.languages` from the application locale when its WebContents is made and exposes
 * no way to set it, so a page's script reads the app locale while its requests carry the list.
 */
export interface LanguagesHost {
  apply(languages: readonly string[]): void
}

// ---------------------------------------------------------------------------
// Host-backed services (Electron-only features expose a no-op on other hosts)
// ---------------------------------------------------------------------------

/**
 * The resource governor keeps every Chromium process within the budgets from Settings →
 * Resources. Only Electron can reach the lifecycle machinery (DevTools protocol), so the core
 * talks to it through this interface; `NoopGovernor` loads pages straight away and never acts.
 */
export interface Governor {
  start(): void
  stop(): void
  watchWindow(win: ZenWindow): void
  /**
   * Ask for a background load. Returns true when the page may load now; otherwise it is queued
   * and the governor calls `TabManager.load` once a slot is free.
   */
  requestLoad(tabId: string, windowId: string | undefined): boolean
  /** A page was created outside the queue (visible load); keep the scheduler's counts right. */
  trackLoad(tabId: string): void
  /** Evict a hidden page if the live-page cap would otherwise be exceeded by loading `tabId`. */
  makeRoomFor(tabId: string): void
  onViewCreated(tabId: string, view: TabView): void
  onViewDestroyed(tabId: string, view: TabView): void
  onTabRemoved(tabId: string): void
  onLoadFinished(tabId: string): void
  onMedia(tabId: string, playing: boolean): void
  /** Visible pages of `win` (or every window) must not stay frozen / throttled. */
  wakeVisible(win?: ZenWindow): void
  onSettingsChanged(): void
  /** A frozen page cannot navigate; wake it (quietly) before touching it. */
  thaw(tabId: string, quiet?: boolean): Promise<void>
  record(kind: string, tabId: string | null, reason: string, title?: string): void
  freezeTab(tabId: string): Promise<void>
  wakeTab(tabId: string): Promise<void>
  freezeOthers(): Promise<void>
  wakeAll(): Promise<void>
  sample(): Promise<ResourceSnapshot>
  trim(): Promise<void>
  relaunch(): void
  /**
   * Energy Saver's "Turn off now" (W8-2, the toolbar leaf's bubble; Chrome's
   * `SetTemporaryBatterySaverDisabledForSession`): off until the charger is plugged in or the
   * mode is changed, the setting untouched. Hosts without a battery to read leave this out.
   */
  setEnergySaverDisabledForSession?(disabled: boolean): void
  /**
   * Memory (MB) attributed to a tab's page at the last sample, for the "memory saved" line of a
   * tab put to sleep; null when the governor has no figure for it. Hosts that do not measure
   * leave this out.
   */
  memoryOf?(tabId: string): number | null
}

/**
 * One `extension` record as the sync engine hands it to the host (ID-44): the extension's id,
 * the record read (`readExtensionData`) with both switch clocks filled in – an absent clock
 * read as 0, older than any written one (`syncedExtensionData`) – or null for a tombstone, the
 * extension removed on `from` – and the device whose file carried the record, as that device
 * names itself (`SyncStatus.devices`' name), null when the engine cannot say.
 */
export interface SyncedExtensionChange {
  id: string
  data: SyncedExtensionData | null
  from: string | null
}

/** Browser extensions (Chromium extension API); Electron only. */
export interface ExtensionHost {
  start(): Promise<void>
  list(): ExtensionInfo[]
  /**
   * What the sync engine collects of the installed extensions (ID-44), from the registry alone
   * – id, source, the two synced switches with their clocks, `pendingApproval` – without the
   * manifest reads `list()` does for an extension that is not loaded. The engine falls back to
   * `list()` on a host without it.
   */
  syncSources?(): readonly ExtensionSyncSource[]
  /**
   * The extensions whose winning `extension` record is with the applier and not committed yet
   * (`applySyncedExtensions` handed over, the host's registry not yet changed for it). The
   * engine leaves them out of the round's re-snapshot, so the copy the record found here is
   * never published under the winner's time; the applier's commit is the edit that publishes
   * the applied state.
   */
  syncedExtensionsInFlight?(): ReadonlySet<string>
  /** Load an unpacked folder picked in a native dialog. */
  addFromDialog(win: ZenWindow): Promise<void>
  /** Install a `.crx` or `.zip` picked in a native dialog. */
  installFromFileDialog(win: ZenWindow): Promise<void>
  /** Install from a store by extension id or listing URL. */
  installFromStore(
    ref: string,
    store: 'chrome-web-store' | 'edge-add-ons' | null,
    win?: ZenWindow
  ): Promise<void>
  /**
   * Install one extension another browser had (an import the user asked for, with the list in
   * front of them): from its store, without a prompt per extension. `present` when it is already
   * installed. Absent where extensions cannot be installed.
   */
  installImported?(
    id: string,
    store: 'chrome-web-store' | 'edge-add-ons'
  ): Promise<'installed' | 'present' | 'failed'>
  /** Paths dropped on the management page: packages install, folders load unpacked after a prompt. */
  installFromDrop(paths: string[], win: ZenWindow): Promise<void>
  remove(id: string): Promise<void>
  setEnabled(id: string, enabled: boolean, win?: ZenWindow): Promise<void>
  /** Pin to a version: left out of update checks. */
  setPinned(id: string, pinned: boolean): void
  /** Show as a toolbar button. */
  setToolbarPinned(id: string, pinned: boolean): void
  setAllowFileAccess(id: string, allow: boolean): Promise<void>
  /** Lets this extension's `chrome_url_overrides.newtab` page open new tabs (one at most), or stops it. */
  setNewTabOverride(id: string, enabled: boolean): void
  /** The page new tabs open with while an enabled extension holds the override, else null. */
  newTabUrl(): string | null
  /**
   * An enabled extension's `chrome_settings_overrides.startup_pages` (the newest-installed of
   * several, `resolveStartupOverride`), read from the registry alone so the boot – which opens
   * its windows before the extensions load – can follow it; null while none holds the setting.
   * Hosts without it (the phone) never let an extension set the startup.
   */
  startupPagesOverride?(): StartupOverride | null
  /**
   * The `extension` records other devices published, as they win or stand outstanding
   * (`SyncEngine.run` → `applyRemote`; services pass 16, ID-44): a live record for an extension
   * this host lacks is installed from its store and lands TURNED OFF, waiting for the user's
   * approval of its permissions (`ExtensionInfo.pendingApproval`), its toolbar switch and the
   * clocks as the record carries them; one for an extension it holds is merged SWITCH BY SWITCH
   * through the ordinary paths – each of `enabled` and `toolbarPinned` taken from the record
   * only when the record's clock for that switch is not older than the host's own (ties take
   * the record's), the other kept – and `enabled: true` lands only once the user approved the
   * install here; a tombstone uninstalls, with a toast naming the device the removal came from
   * and Undo. Serialised per id; every path – install, switch, tombstone – waits for the
   * extension host's startup attach and for the id's own busy work (an install or update in
   * flight) to finish, so a tombstone that arrives during an update lands after it rather than
   * being undone by it; never during the extension layer's startup hold; one console line and
   * a per-id back-off for a store that will not hand the extension over; the same records again
   * do nothing more (the engine hands the outstanding ones over every round,
   * `pendingExtensionRequests`). Hosts without it (the phone) publish their store installs and
   * apply nothing – and the engine never re-publishes, under a winner's stamp, a copy such a
   * host could not change: an id whose record lost a round there is left out of its file until
   * the host's own registry changes for it (`SyncEngine.sources`).
   */
  applySyncedExtensions?(changes: readonly SyncedExtensionChange[]): void
  /** Chrome's "Allow in Incognito": whether the extension's request rules reach private windows. */
  setAllowPrivate(id: string, allowed: boolean): void
  /** Chrome's "Allow user scripts": whether `chrome.userScripts` works for the extension. */
  setAllowUserScripts(id: string, allowed: boolean): void
  reload(id: string): Promise<void>
  /** Empties the extension's error console (`ExtensionInfo.errors`). */
  clearErrors(id: string): void
  checkForUpdates(win?: ZenWindow): Promise<void>
  update(id: string, win?: ZenWindow): Promise<void>
  /** The last update check across all extensions, for the management page's caption. */
  updateCheck(): ExtensionUpdateCheck
  openOptions(id: string, win: ZenWindow): void
  /** `frame` is where the renderer's popup panel wants the view (see `extension.openPopup`). */
  openPopup(id: string, anchor: Rect, win: ZenWindow, frame?: PopupFrame): void
  /** Move the open popup view (and show it once the renderer's frame has popped in). */
  resizePopup(bounds: Rect, visible: boolean): void
  closePopup(): void
  /**
   * Whether an action popup is up right now. Chrome refuses `chrome.action.openPopup()` while
   * one shows ("Failed to open popup."): a popup whose worker answers its first message with
   * `openPopup` would otherwise replace itself forever.
   */
  popupOpen(): boolean
  /** The `chrome.sidePanel` a window shows beside its page right now (for `UIState.sidePanel`). */
  sidePanel(win: ZenWindow): SidePanelInfo | null
  /** Open an extension's side panel in `win`, or close it when that extension's panel is showing. */
  toggleSidePanel(id: string, win: ZenWindow): void
  closeSidePanel(win: ZenWindow): void
  /** The chrome laid the side panel out here (null: it is not showing); place the panel's view. */
  placeSidePanel(win: ZenWindow, rect: Rect | null): void
  /**
   * `chrome.omnibox`: input starting with an extension's manifest keyword and a space belongs
   * to that extension. `omniboxSuggest` answers the rows for such input (null: no keyword
   * matched, the URL bar suggests as usual), `omniboxSubmit` hands an entered input over (true
   * when an extension took it), `omniboxCancel` ends a session without an entry, and
   * `omniboxDeleteSuggestion` reports a deleted row.
   */
  omniboxSuggest(input: string, win: ZenWindow): Promise<Suggestion[] | null>
  omniboxSubmit(input: string, newTab: boolean, background: boolean, win: ZenWindow): boolean
  omniboxCancel(win: ZenWindow): void
  omniboxDeleteSuggestion(input: string, win: ZenWindow): void
  /**
   * The `chrome.contextMenus` items extensions add to a page's context menu, already grouped
   * per extension the way Chrome does; empty when nothing matches the click.
   */
  pageContextMenuItems(tabId: string, params: PageContextParams, win: ZenWindow): MenuItemTemplate[]
  /** The items an extension adds to its own toolbar button's context menu. */
  actionContextMenuItems(id: string, win: ZenWindow): MenuItemTemplate[]
  /**
   * A key press no Zenium shortcut claimed: true when an extension command is bound to it and
   * the host dispatched it (`commands.onCommand`, or the toolbar action for `_execute_action`).
   */
  handleKey(input: KeyEventInput, win: ZenWindow): boolean
  /** The user answered an install or permission prompt the host raised. */
  respondPrompt(requestId: string, accept: boolean): void
  /**
   * A running extension's `permissions.request` whose new permissions carry warnings (Chrome
   * prompts only for a privilege increase): the chrome's dialog when a window can show it
   * (`extensionPermissionRequest`, kind `request`, answered through `respondPrompt`), else a
   * native message box. Resolves with the user's decision.
   */
  confirmPermissionRequest(id: string, warnings: string[], win?: ZenWindow): Promise<boolean>
  flushSync(): void
}

/** Where the renderer's popup frame puts the popup view: exact bounds and the inner corner. */
export interface PopupFrame {
  bounds: Rect
  radius: number
}

/**
 * Cross-device sync through a shared folder, as the chrome's `sync.*` commands see it. The
 * core's `sync/engine.ts` implements it on top of a host's `SyncPlatformHost`; hosts without
 * one get the built-in stand-in (`NoSync`).
 */
export interface SyncHost {
  start(): void
  status(): SyncStatus
  chooseFolder(win: ZenWindow): Promise<string | null>
  setup(
    opts: {
      folder: string
      passphrase: string
      deviceName: string
      scope: SyncScope
      transport?: SyncTransportKind
      webdav?: WebDavSyncCredentials
    },
    win: ZenWindow
  ): Promise<SyncSetupRefusal | null>
  /** Reach a WebDAV server once with these credentials; nothing is created or kept (ID-32). */
  testWebDav(credentials: WebDavSyncCredentials): Promise<WebDavProbe>
  /**
   * A new app password for the configured WebDAV server; the round runs again with it. A secret
   * store that cannot keep it is the typed refusal (as `setup`'s), never a rejection.
   */
  setWebDavPassword(password: string): Promise<SyncSetupRefusal | null>
  /**
   * Sign in to the Zenium account: the sign-in page opens in a new tab of `win`'s and the code
   * it shows is in the status; resolves once it is shown, the approval awaited in the background.
   */
  startAccountLink(win: ZenWindow): Promise<void>
  /** Stop waiting for the sign-in under way. */
  cancelAccountLink(): void
  /** Sign out of the Zenium account at the service and here; sync turns off. */
  signOutAccount(): void
  setScope(patch: Partial<SyncScope>): void
  setDeviceName(name: string): void
  /** Re-point a configured device at a folder (after `folderLost`, or to move); the key stays. */
  setFolder(folder: string, win: ZenWindow): Promise<void>
  syncNow(): Promise<void>
  confirmMerge(merge: boolean): Promise<void>
  disconnect(wipeRemote: boolean): void
  /** The code another device scans or pastes to join this one's sync (`shared/syncLink.ts`). */
  linkCode(win: ZenWindow): Promise<SyncLinkCodeResult>
  /** Stop serving the sync folder to the local network. */
  stopSharing(): Promise<void>
  /**
   * A key of its own derived from the sync key under `label` (`deriveSubkey`), or null while
   * sync is off: what an agent's sign-in bundle is sealed with, so only the user's devices open it.
   */
  subkey(label: string): Promise<Uint8Array | null>
  /** Open this computer's pairing door (`core/sync/pairing.ts`). */
  openPairing(win: ZenWindow): Promise<{ ok: boolean }>
  closePairing(): void
  decidePairing(allow: boolean): Promise<void>
  /** Look for open doors nearby, then pair with one and join its sync. */
  findNearby(): Promise<void>
  joinNearby(url: string, deviceName: string, scope: SyncScope, win: ZenWindow): Promise<void>
  cancelJoin(): void
  /** Join the sync of the device whose link code this is. */
  link(code: string, deviceName: string, scope: SyncScope, win: ZenWindow): Promise<SyncLinkResult>
  flushSync(): void
  /** The other devices' open tabs as they last published them (ID-28); [] with Open tabs off. */
  tabsFromDevices(): SyncDeviceTabs[]
  /** Send a page to another device, where it opens as a tab once (ID-27). */
  sendTab(
    opts: { deviceId: string; url: string; title?: string; tabId?: string },
    win: ZenWindow
  ): Promise<void>
}

/**
 * The bytes of a sync folder: text documents by name inside the folder's `zenium-sync`
 * directory (`core/sync/transport.ts` has the full contract and the shared helpers).
 */
export interface SyncTransport {
  list(): Promise<string[]>
  read(name: string): Promise<string | null>
  readMany?(names: string[]): Promise<(string | null)[]>
  write(name: string, text: string): Promise<void>
  remove(name: string): Promise<void>
  removeAll(): Promise<void>
  watch?(onChange: () => void): () => void
}

/** A host's own scrypt (Node's native one is quicker than the shared JavaScript implementation). */
export type SyncScryptFn = (
  passphrase: Uint8Array,
  salt: Uint8Array,
  params: { N: number; r: number; p: number; dkLen: number }
) => Promise<Uint8Array>

/**
 * What the platform-neutral sync engine needs from a host: a folder picker, a name for this
 * device, and a transport for the folder the user picked. The passphrase prompt, the merge
 * question and every other piece of UI are the chrome's.
 */
export interface SyncPlatformHost {
  /**
   * The platform's folder picker: an absolute path on desktop, a persisted document-tree URI
   * on Android (opaque to the core), or null when the user dismissed it.
   */
  chooseFolder(win: ZenWindow): Promise<string | null>
  /** The folder as the user knows it (the path itself; a tree's display name), for the status. */
  folderName?(folder: string): Promise<string>
  /** What this device is called until the user renames it (the hostname; `Build.MODEL`). */
  deviceNameDefault(): string
  /**
   * What this device is, for the other devices' rows (`SyncDeviceKind`): Android tells a phone
   * from a tablet by its form factor; a desktop says `desktop` unless the platform has a
   * reliable signal that it is a laptop (Electron's `powerMonitor` only says whether the
   * machine is on battery right now, so the Electron host never guesses `laptop`). A host
   * without the method announces no kind, as builds before it did.
   */
  deviceKind?(): SyncDeviceKind
  createTransport(folder: string): SyncTransport
  /** Native scrypt, when the host has one; must equal the shared implementation bit for bit. */
  scrypt?: SyncScryptFn
  /**
   * How often the engine re-reads the folder on its own; the default (45 s) suits a desktop
   * whose transport also watches. 0 leaves polling to the transport's `watch`.
   */
  pollMs?: number
  /** False while the app is in the background: the poll skips its turn (Android, no service). */
  foreground?(): boolean
  /**
   * The app's return to the foreground (Android's activity resuming), for a transport that
   * watches by asking (the Zenium account's version poll); returns the unsubscribe.
   */
  onForeground?(listener: () => void): () => void
  /**
   * The HTTP behind the WebDAV transport (ID-32, `core/sync/webdav.ts`): a fetch that reaches
   * any server with any method (PROPFIND, MKCOL, MOVE), from a process no page origin binds.
   * Together with `Platform.secrets` it makes the WebDAV choice available, and the Zenium account
   * (`core/sync/account.ts`: JSON POSTs to the account service, which the WebView's own fetch
   * could not make across origins); hosts without one offer the folder transport only.
   */
  fetch?: SyncFetch
  /**
   * This computer as the home sync point for linked devices (`main/sync/hub.ts`, the desktop
   * only): serves a folder's `zenium-sync` directory to the local network. Absent on Android.
   */
  hub?: SyncHubHost
  /**
   * Pairing over the local network with no QR code (`core/sync/pairing.ts`): the computer opens
   * a door other devices find; every host with `fetch` can knock on one.
   */
  pairing?: SyncPairingHost
}

export interface SyncPairingHost {
  /**
   * Serve the door's calls on the network and announce it (mDNS) until `close`; the port bound.
   * Absent on a host that only joins (the phone).
   */
  open?(
    name: string,
    handler: (call: string, body: string) => Promise<PairResponse>
  ): Promise<{
    port: number
  }>
  close?(): Promise<void>
  /** This device's IPv4 addresses now (the knock covers their networks). */
  addresses(): Promise<string[]>
  /** Doors announced by mDNS within `timeoutMs`; hosts without mDNS leave it out. */
  browse?(timeoutMs: number): Promise<NearbyDoor[]>
}

export interface SyncHubHost {
  /** Serve `root`'s sync directory with `token`; the port actually bound and this computer's addresses. */
  start(options: {
    root: string
    token: string
    port: number
  }): Promise<{ port: number; addresses: string[] }>
  stop(): Promise<void>
  /** This computer's network addresses now (a laptop moves between networks). */
  addresses(): string[]
  /** A new folder of this computer's for sync started from a link code (no folder was chosen). */
  newHomeFolder(): string
}

/**
 * The request the WebDAV transport makes: the standard `fetch`'s shape narrowed to what it uses,
 * so a host whose fetch is the standard one (Electron's `net.fetch` in the main process) passes
 * it as it is, and a host without one builds it over its own client.
 */
export interface SyncFetchInit {
  method: string
  headers: Record<string, string>
  body?: string
  signal?: AbortSignal
  cache?: 'no-store'
}

/** What the transport reads of a response: the status, the headers by name, the body as text. */
export interface SyncFetchResponse {
  status: number
  headers: { get(name: string): string | null }
  text(): Promise<string>
}

export type SyncFetch = (url: string, init: SyncFetchInit) => Promise<SyncFetchResponse>

/**
 * Small secrets the core keeps outside its JSON stores – a WebDAV app password – encrypted at
 * rest by the host: Electron's `safeStorage` (Keychain, DPAPI, libsecret) on desktop,
 * `EncryptedSharedPreferences` on Android. Keys are the core's own names (`sync.webdav.password`);
 * a value that cannot be opened any more reads as absent, never as an error.
 */
export interface SecretStore {
  get(key: string): Promise<string | null>
  set(key: string, value: string): Promise<void>
  delete(key: string): Promise<void>
}

/**
 * The byte transport of the MCP server for AI agents. The core owns the protocol (`agent/http.ts`
 * turns HTTP requests into responses); hosts only listen on a socket and hand requests over.
 */
export interface AgentTransport {
  /**
   * Listen and resolve with the port actually bound plus the LAN addresses (when `lan`). A bind
   * that fails rejects with an error whose message the Settings row shows; a host that can
   * name the failure puts `code` (`EADDRINUSE`, `EACCES`), `address` and `port` on the error,
   * and the core carries them into `agent.json` and its log line (`AgentService.startServer`).
   */
  start(options: {
    port: number
    lan: boolean
    onRequest: (request: AgentHttpRequest) => Promise<AgentHttpResponse>
  }): Promise<{ port: number; lanAddresses: string[] }>
  stop(): Promise<void>
}

/**
 * The host that installs the `zenium-browser` Agent Skill into the coding harnesses' global
 * skills directories (`capabilities.agentSkills`; the desktop's `main/agent/skills.ts`). Every
 * call settles with the whole status; a failure is reported in it, never thrown.
 */
export interface AgentSkillsHost {
  /**
   * Detect the harnesses and read what is installed. `sync` also rewrites every installed copy
   * whose recorded version is not this app's – the once-per-update refresh, run at start.
   */
  status(options?: { sync?: boolean }): Promise<AgentSkillStatus>
  /** Install into the named targets, or into every detected one when none are named. */
  install(targets?: readonly string[]): Promise<AgentSkillStatus>
  /** Remove Zenium's copies from the named targets (every installed one when none are named). */
  uninstall(targets?: readonly string[]): Promise<AgentSkillStatus>
}

/**
 * The host that adds Zenium's MCP server to each coding agent's own settings file (the
 * desktop's `main/agent/mcpClients.ts`). Every call settles with the whole status; a failure is
 * reported in it, never thrown.
 */
export interface AgentClientsHost {
  /** Detect the agents and read what is installed; `sync` also follows a moved executable. */
  status(options?: { sync?: boolean }): Promise<AgentClientsStatus>
  /** Add the entry to the named agents, or to every detected one when none are named. */
  install(ids?: readonly string[]): Promise<AgentClientsStatus>
  /** Take Zenium's entries out of the named agents (every installed one when none are named). */
  uninstall(ids?: readonly string[]): Promise<AgentClientsStatus>
}

/**
 * The host side of automatic updates. The core (`updates.ts`) finds the release, validates the
 * manifest and decides which package applies; the host knows how it was installed and does the
 * platform-specific fetch and install: electron-updater on desktop installs that can be swapped
 * in place, a checksummed download plus the system installer elsewhere.
 */
export interface UpdateHost {
  /** How this app was installed (fixed for the lifetime of the process). */
  target(): UpdateTarget
  /** Base64 raw ed25519 public keys built into this app; empty = manifest signatures not enforced. */
  publicKeys(): string[]
  /** Android: hex SHA-256 of the certificate the running app is signed with. */
  signer(): string | null
  /** Android: the running app's applicationId; null on hosts where packages have no identity. */
  packageName(): string | null
  /**
   * Fetch and verify `asset`. Resolves with the local file for `installer` mode (opened by
   * `install`) or null when the update is staged for an in-place install. Rejects with an error
   * named `AbortError` after `cancel()`.
   */
  download(
    release: UpdateRelease,
    asset: UpdateAsset,
    onProgress: (progress: UpdateProgress) => void
  ): Promise<string | null>
  /**
   * Apply the downloaded update: hand the file to the system installer, or – an in-place
   * install, `restart` given – swap the installation and restart into it. The core has asked
   * the quit's questions by then; the host calls `restart.quit()` once nothing can fail any
   * more and ends the process right after it, without going through the app's quit request
   * again.
   */
  install(
    release: UpdateRelease,
    downloadedPath: string | null,
    restart?: UpdateRestart
  ): Promise<void>
  cancel(): void
  /**
   * A release folder standing in for GitHub (`UpdateSourceOverride`), or null – every build a
   * user runs. Only the desktop reads one, from its own environment, for the update proof.
   */
  sourceOverride?(): UpdateSourceOverride | null
  /**
   * The host's standing word on an update outside the chrome (Android's shade, NOT-17): the
   * release found (`available`), the one downloaded and waiting to be applied (`ready`), or null
   * when there is nothing to say – idle, checking, up to date, downloading, an error. Told once
   * per edge, not per progress tick. Optional: a host without a shade leaves it out.
   */
  notify?(notice: UpdateNotice | null): void
}

/**
 * The core's side of the restart an in-place update is. `quit()` is the browser's shutdown –
 * the services stopped, the profile written one last time with its clean-exit marker – and
 * resolves once those writes have landed; from then on the process only has to go away.
 */
export interface UpdateRestart {
  quit(): Promise<void>
}

/** What the host's shade says of an update: which edge, and the release's version. */
export interface UpdateNotice {
  kind: 'available' | 'ready'
  version: string
}

// ---------------------------------------------------------------------------
// Passwords: key protection and re-authentication
// ---------------------------------------------------------------------------

/** Passphrase key derivation parameters, recorded in the vault so the writing host can undo it. */
export type KdfParams =
  { kdf: 'scrypt'; n: number; r: number; p: number } | { kdf: 'pbkdf2-sha256'; iterations: number }

/**
 * Why a `KeyWrapHost` refused. Everything but `'invalidated'` is worth asking again for: the user
 * dismissed or failed the system prompt (`'cancelled'`), or the keystore cannot be used right now
 * (`'unavailable'`: a locked keychain, a denied Keychain access request, a silent call against a
 * key that wants a fresh authentication). `'invalidated'` means the wrapped key is gone for good
 * on this device (the screen lock was removed, the keychain item deleted).
 */
export type KeyWrapFailure = 'cancelled' | 'unavailable' | 'invalidated'

export class KeyWrapError extends Error {
  constructor(
    readonly code: KeyWrapFailure,
    message: string
  ) {
    super(message)
    this.name = 'KeyWrapError'
  }
}

/**
 * Protects the vault's random data key with something only this device and user can undo:
 * Electron's `safeStorage` (Keychain, DPAPI, libsecret) on desktop, an Android Keystore key on
 * Android. `wrap` / `unwrap` may show system UI (Android asks for the device credential when the
 * Keystore key demands a recent authentication).
 */
export interface KeyWrapHost {
  /** The OS keystore is usable right now (false on Linux without a secret service). */
  osAvailable(): Promise<boolean>
  /**
   * Opaque, host-specific blob; only this host on this device can `unwrap` it. Rejects with a
   * `KeyWrapError` when the user dismisses the system prompt or the keystore is not usable.
   */
  wrap(dataKey: Uint8Array): Promise<string>
  /**
   * Rejects with a `KeyWrapError` when the OS refuses, the user cancels or the blob was not
   * written here; only `'invalidated'` means the blob will never open again on this device. Only
   * an `interactive` call may put up system UI (Android's device-credential prompt); the silent
   * variant runs at startup and simply fails when the key wants a fresh authentication.
   */
  unwrap(blob: string, interactive: boolean): Promise<Uint8Array>
  /** Parameters this host uses for new passphrase wrappings. */
  kdfParams(): KdfParams
  /** Derive the 32-byte passphrase key (`node:crypto` scrypt on desktop, PBKDF2 elsewhere). */
  deriveKey(passphrase: string, salt: Uint8Array, params: KdfParams): Promise<Uint8Array>
}

/** The OS verifies the user before a password is shown, copied or exported. */
export interface ReauthHost {
  /** Touch ID, Windows Hello, or Android biometrics / device credential can be used right now. */
  available(): Promise<boolean>
  /** Show the OS prompt; resolves true only when the user verified themselves. */
  verify(reason: string, win?: ZenWindow): Promise<boolean>
}

export interface PasswordsHost {
  keys: KeyWrapHost
  reauth: ReauthHost
}

/** What Android's autofill framework says about the device (`AutofillManager`). */
export interface SystemAutofillStatus {
  /** A system autofill service is set for the user (Google, Bitwarden, 1Password, …). */
  enabled: boolean
  /** The service's component name when the system reveals it (API 28+), else null. */
  service: string | null
}

/**
 * The host side of in-page autofill beyond the page script: on Android the WebView is always a
 * client of the system Autofill Framework, so the core needs to know whether a service is set
 * and be able to keep it off the pages when Zenium is the chosen provider. Desktop hosts leave
 * this out.
 */
export interface AutofillHost {
  systemStatus(): Promise<SystemAutofillStatus>
  /** `zenium`: the pages stop taking part in system autofill; `system`: the framework fills them. */
  setProvider(provider: 'system' | 'zenium'): void
  /** Status changes while the app runs (the user set a service in the system settings). */
  onSystemStatusChanged?(listener: (status: SystemAutofillStatus) => void): void
}

/** A default filter list whose snapshot is built into the app (`resources/blocking/`). */
export interface BundledFilterList {
  id: string
  /** `! Version:` of the snapshot, when the list has one. */
  version: string | null
  /** When the snapshot was built (ms since epoch). */
  builtAt: number
  filterCount: number
}

/**
 * The host side of ad and tracker blocking. Matching itself is the core's `RuleEngine` plus the
 * platform's text matcher (Ghostery's engine behind Electron's `webRequest`, the Kotlin engine
 * inside `shouldInterceptRequest`); this interface says whose engine decides the host's
 * requests and hands over the bundled snapshot of the default lists so the very first run is
 * protected before any list has been downloaded.
 */
export interface BlockingHost {
  /**
   * Whose engine decides the host's requests. `'host'` (the default): the host's own engine
   * reads the set documents the service writes and decides natively (Android's Kotlin engine
   * inside `shouldInterceptRequest`); the core's `RuleEngine` counts and persists the sets and
   * never builds a table of them. `'core'`: the host's request hook asks the core's engine
   * (`engine.decide` behind Electron's `webRequest`), so the service warms the engine's tables
   * the moment its sets are loaded – in the same synchronous tick as the startup windows, ahead
   * of any request hook – and the first request after boot pays no build.
   */
  readonly requestEngine?: 'core' | 'host'
  /** The lists this build ships a snapshot of. */
  bundledLists(): Promise<BundledFilterList[]>
  /**
   * Write the bundled snapshot of `set.id` to `file` (a path under the profile, as the
   * `RuleSetStore` names it) as a complete rule-set document: `set` plus the snapshot's
   * `filterText`. Copying host-side keeps megabytes of filter text out of the core. Resolves
   * with the snapshot's metadata, or null when the build has no snapshot for the list.
   */
  installBundled(set: RuleSet, file: string): Promise<BundledFilterList | null>
}

/** One file of a translation model to fetch from the registry's CDN. */
export interface TranslateModelDownload {
  url: string
  /** File name inside the host's model directory. */
  name: string
  /** Byte count and hex SHA-256 the registry states; a mismatch fails the download. */
  size: number
  sha256: string
}

/**
 * Translation model files on the device (`<userData>/zen/translate/` on desktop, the app's files
 * on Android). Models are downloaded on first use and never bundled.
 */
export interface TranslateModelStore {
  /** Names and sizes of the stored files. */
  list(): Promise<{ name: string; size: number }[]>
  /**
   * Fetch one file, verifying size and checksum; `onProgress` receives the bytes so far. A failed
   * or aborted download leaves nothing behind.
   */
  download(
    file: TranslateModelDownload,
    onProgress: (received: number) => void,
    signal?: AbortSignal
  ): Promise<void>
  delete(names: string[]): Promise<void>
  /** A stored file as the engine worker takes it: its bytes, or a URL of the chrome's own origin. */
  source(name: string): Promise<ByteSource>
}

/**
 * The host side of page translation. The Bergamot engine runs in a Web Worker of the chrome
 * document; the core drives it through the transport and keeps the models the store holds.
 */
export interface TranslateHost {
  /** Start an engine worker (the core creates one lazily and stops it when idle). */
  createEngine(): EngineTransport
  /** The runtime binaries shipped with the app (Bergamot, fastText and its lid.176 model). */
  assets(): Promise<EngineAssets>
  readonly models: TranslateModelStore
  /** The user's UI languages (BCP-47), most preferred first; seeds the preferred-language list. */
  readonly locales: readonly string[]
  /** Hosts whose engine is relayed through the chrome receive its answers here. */
  onRelayResponse?(response: EngineRelayResponse): void
}

/** What the host needs to put a page on the launcher / Home screen. */
export interface ShortcutRequest {
  /** Stable id (the app's manifest id or the page URL); pinning it again updates the tile. */
  id: string
  /** URL the shortcut opens (an ACTION_VIEW back into the browser on Android). */
  url: string
  title: string
  /** Icon image to fetch and decode; null draws a letter tile. */
  iconUrl: string | null
  /** How the icon is meant to be drawn (see `shortcutIcon`); ignored without an icon. */
  iconKind: ShortcutIconKind | null
  /** Colour behind an inset `any` icon / the letter tile: manifest theme, else the space accent. */
  background: string
  /** The `any` icon's own background when the manifest names one (fills the safe zone edges). */
  iconBackground: string | null
  /**
   * The manifest's display mode; a host that opens `standalone` / `fullscreen` / `minimal-ui`
   * apps in a window (activity) of their own reads it from here. Absent (and for `browser`)
   * the shortcut opens a tab.
   */
  display?: WebAppDisplay
  /** The manifest's absolute scope; navigations outside it leave the app's window. */
  scope?: string
  /** The manifest's `theme_color` as `#rrggbb`, for the window's system bars and Recents entry. */
  themeColor?: string | null
  /** The manifest's `background_color` as `#rrggbb`, the window's colour before the page paints. */
  backgroundColor?: string | null
  /**
   * The desktop's "Open as window" (Chrome's box in "Create shortcut?"): true, the launcher
   * runs `zenium --app=<url>` and the page opens in an app window of its own; false, it runs
   * `zenium <url>` and the page opens as a tab in the running Zenium (the second-instance
   * path). Absent, the host's own rule – a window on the desktop; Android reads `display`.
   */
  openAsWindow?: boolean
}

/**
 * Launcher shortcuts (Android's `ShortcutManagerCompat.requestPinShortcut`; on desktop a
 * launcher – Start menu / desktop `.lnk`, `.desktop` entry, `.app` bundle – that runs the app in
 * a window of its own, `zenium --app=<url>`, or as a tab, `zenium <url>`, as `openAsWindow`
 * says). `pin` resolves once the request reached the launcher; the launcher's confirmation
 * arrives later through `Browser.webApps.onPinned` because Android's system dialog has no cancel
 * callback (desktop hosts confirm as soon as the files are written, with the icon they kept).
 */
export interface ShortcutHost {
  pin(request: ShortcutRequest): Promise<boolean>
  /**
   * Remove the launcher `pin` made for `id` (its files and icon). Hosts whose launcher owns its
   * shortcuts (Android) leave it out; the core then only forgets the record.
   */
  unpin?(id: string): Promise<void>
}

/**
 * Voice search on a host with a speech recogniser (Android's `SpeechRecognizer`, `Voice.kt`).
 * `start` asks for the microphone – the runtime permission prompt may show – and starts the
 * recogniser in the user's language; while it listens the host raises `voice.event`s, which the
 * platform hands to the window (`Browser.emit`). One session at a time: a start while one runs
 * cancels the first.
 */
export interface VoiceHost {
  start(): Promise<VoiceStartOutcome>
  cancel(): void
  /** The app's system settings screen, for a microphone refused for good. */
  openSettings(): void
}

/**
 * Tab card thumbnails the host keeps on disk, one picture per tab (`thumbnail.*` in `Commands`).
 * The host captures on its own – a page leaving the screen, the app going to the background,
 * the cover it takes for a sheet – and raises `thumbnail.captured` to the window; the chrome
 * reads a card's picture when it shows the card, and says which pictures are to go.
 */
export interface ThumbnailHost {
  /** How wide a card is, in device pixels: what captures are scaled to. */
  configure(width: number): void
  /** The persisted picture of a tab at `url`, or null when there is none (or none of that page). */
  load(tabId: string, url: string): Promise<ThumbnailPicture | null>
  /**
   * The tab left `url`: its picture of that page is not to be shown again (one of another page,
   * a newer capture the word overtook, stays). Without `url` the tab is gone for good, and so
   * is whatever picture is under its id.
   */
  drop(tabId: string, url?: string): void
  /** Once at boot: every picture but those of `keep` (the session's tabs) goes. */
  sweep(keep: readonly string[]): void
}

/**
 * QR scanning on a host with a back camera (Android's camera2 behind `QrScan.kt`). `start` asks
 * for the camera – the runtime permission prompt may show – and opens it into a native preview
 * the host lays over the sheet's slot (`layout`); while it scans the host raises `qr.event`s,
 * which the platform hands to the window (`Browser.emit`). One session at a time: a start while
 * one runs cancels the first.
 */
export interface QrScanHost {
  start(): Promise<QrStartOutcome>
  cancel(): void
  layout(slot: { rect: Rect; radius: number; visible: boolean }): void
  setTorch(on: boolean): void
  /** The app's system settings screen, for a camera refused for good. */
  openSettings(): void
}

/**
 * The host side of the print preview (`capabilities.printPreview`; `core/print.ts`): the
 * system's printers, the job that takes the rendered document to one, and the file Save as PDF
 * writes. The render itself is the tab's (`TabView.printToPDF`), as the engine hangs it on the
 * page.
 */
export interface PrintingHost {
  /** The system's printers (`webContents.getPrintersAsync`), the default one flagged. */
  printers(): Promise<PrinterDescription[]>
  /**
   * Send `document` – the PDF the preview rendered, its pages laid out for the paper the job
   * names – to the printer the job names, without asking anything more (the preview asked
   * everything; Electron prints it silently from Chromium's PDF viewer, page for page). Resolves
   * once the job is handed to the system; rejects with the engine's reason when it is not.
   */
  print(document: Uint8Array, job: PrintJobOptions): Promise<void>
  /**
   * Save as PDF: ask where to save – Chrome's save dialog, with `defaultName` filled in – and
   * write `bytes` there. Resolves with the file's path, or null when the dialog was dismissed.
   */
  savePdf(
    bytes: Uint8Array,
    options: { defaultName: string },
    win?: ZenWindow
  ): Promise<string | null>
}

/**
 * A PDF the inline viewer shows (`capabilities.pdfViewer`; `core/pdf.ts`), for the system's
 * print flow (`capabilities.pdfPrint`; Android's `PrintManager` with a document adapter that
 * writes the PDF's bytes to the job – Chrome Android prints its viewer's PDF the same way). The
 * document is exactly one of `path` and `data`; a job with both or neither is refused (the host
 * answers false). The core hands `data` for both of its cases – the file's bytes as downloaded
 * when the form was not touched, the bytes of a copy with the form's values written in
 * (pdf.js's incremental save) when it was: the download's file lives in the public collection,
 * which is no path the host takes.
 */
export interface PdfPrintJob {
  tabId: string
  /** The job's name in the print queue: the file's (the host drops a `.pdf`). */
  name: string
  /**
   * A file the host holds under its own directories (its files or cache directory – the host
   * accepts no other file through the bridge, `PdfPrint.kt`); null with `data`.
   */
  path: string | null
  /** The bytes to print, base64; null with `path`. */
  data: string | null
}

/**
 * The OS media controls on a host whose engine feeds none of its own (the Android WebView), or
 * whose own instance Zenium replaces (Linux MPRIS, so the desktop sees "Zenium" and one player;
 * Windows' SMTC and macOS's Now Playing stay Chromium's). The core resolves one session – the
 * page playing, or the last one that did – from the pages' reports and hands it over; the host
 * shows it (a `MediaSessionCompat` behind a media-style notification, the lock screen and the
 * headset buttons; a D-Bus player) and sends the controls' actions back through
 * `Browser.mediaSession.act`.
 */
export interface MediaSessionHost {
  /** Show `session` on the OS controls, or take them down with null. */
  update(session: MediaSessionInfo | null): void
  /**
   * Put the window into the OS's picture-in-picture for the video of `session`'s tab
   * (`enterPictureInPictureMode` on Android). Resolves false when the OS refused (no video, PiP
   * off for the app, another app's window on top); hosts without it leave it out.
   */
  enterPictureInPicture?(session: MediaSessionInfo): Promise<boolean>
}

/**
 * The chrome's media hub on a host whose chrome has one (the windowed desktop: the sidebar's
 * control and its popover, the ⋯ menu's Media Controls… row at narrow widths). The one thing the
 * core asks of it is Chrome's linger: how long a session whose media paused or ended stays in
 * the hub, with Play, before the hub lets it go (Chrome's global media controls dismiss an
 * inactive item after `kAutoDismissTimerInMinutesDefault`, 60 minutes without an interaction;
 * `MEDIA_HUB_INACTIVE_MS`). A host without one (Android, whose mini player and notification
 * stay until dismissed or the tab goes) leaves it out, and no session ever lingers or expires.
 */
export interface MediaHubHost {
  /**
   * The linger (ms): the time without an interaction – a playback, a seek, a control pressed in
   * the hub – after which a paused or ended session leaves the hub. Production hosts pass
   * `MEDIA_HUB_INACTIVE_MS`; a drive shortens it through the host's test hook alone.
   */
  readonly inactiveAfterMs: number
}

/** What the read-aloud core asks the speech host to say an utterance with. */
export interface SpeechUtteranceOptions {
  /** The voice's id (`ReadAloudVoice.id`), or null for the engine's default for `lang`. */
  voiceId: string | null
  /** BCP-47 tag of the utterance's text ('' when unknown). */
  lang: string
  /** 0.5–4 (`READ_ALOUD_RATES`). */
  rate: number
  /**
   * `chrome.tts`'s prosody, when an extension speaks through the host (Chrome's 0–2, 1 the
   * voice's own; 0–1, 1 full): read aloud leaves both out, and a host without the knobs ignores them.
   */
  pitch?: number
  volume?: number
}

/** What a speech host reports about an utterance it was given. */
export interface SpeechHostEvent {
  type: 'start' | 'word' | 'end' | 'error'
  /** `word`: where the word starts in the utterance's text. */
  charIndex?: number
  /** `word`: how many characters the word spans (hosts that cannot tell leave it out). */
  length?: number
  /**
   * `error`: the host's message. `interrupted` (`SPEECH_INTERRUPTED`) when another speaker's
   * utterance replaced this one, or a `stop` dropped it, before it ended: the host says so about
   * the one it dropped, so no listener waits on an `end` that never comes (each listener knows
   * its own stops and speaks, and drops the reports about those).
   */
  message?: string
}

/** `SpeechHostEvent.message` of an utterance another speaker (or a `stop`) cut short. */
export const SPEECH_INTERRUPTED = 'interrupted'

/**
 * The speech engine behind read aloud (`capabilities.readAloud`): the voices on the device, one
 * utterance at a time – the core speaks a sentence per utterance – and the utterance's events
 * back. Desktop: an adapter over the hidden `speechSynthesis` page (`main/platform/speech.ts`);
 * Android: `TextToSpeech` (the Android program's host half). Hosts without one leave it out.
 */
export interface SpeechHost {
  voices(): Promise<ReadAloudVoice[]>
  /**
   * Optional: ask the engine to list its voices again (a `readAloud.voices` re-ask after an empty
   * first answer, a picker's refresh); hosts without it answer `voices()` again.
   */
  refreshVoices?(): Promise<ReadAloudVoice[]>
  onVoicesChanged(listener: () => void): void
  /** Speak one utterance now (any utterance in progress is replaced); events name `utteranceId`. */
  speak(utteranceId: string, text: string, options: SpeechUtteranceOptions): void
  /** Optional: get the next utterance ready so it starts without a gap after the current one ends. */
  prepare?(utteranceId: string, text: string, options: SpeechUtteranceOptions): void
  stop(): void
  /** Hosts without it: the core stops and resumes from the sentence's start. */
  pause?(): void
  resume?(): void
  /**
   * `word` events carry `charIndex` / `length` within the utterance's text; a host that cannot
   * report words sends none (the core then highlights sentences only). The core needs no
   * `sentence` events: one sentence per utterance.
   */
  onEvent(listener: (utteranceId: string, event: SpeechHostEvent) => void): void
}

/** One notification a page shows, as the host posts it under the site's channel. */
export interface WebNotificationRequest {
  /** Browser-wide id (the tab's id and the page's own), what the host's events name. */
  id: string
  /** The origin of the page (the channel's identity and the notification's sub text). */
  origin: string
  tabId: string
  /** The page's URL: what a tap opens when the tab (or the core) is gone by then. */
  url: string
  title: string
  body: string
  /** Absolute URL of the icon, '' for none; the host fetches and decodes it. */
  icon: string
  /** The page's tag: a notification with the same one under the same origin replaces it. */
  tag: string
  silent: boolean
  requireInteraction: boolean
  /** With a tag: alert again on the replace (else the replace is quiet). */
  renotify: boolean
  /** Epoch ms shown as the notification's time. */
  timestamp: number
  /**
   * The browser's own notification rather than a page's: posted under the app's "Sharing"
   * channel (Chrome Android's for tabs sent from another device), not the site's, and never
   * counted against the site's permission. Absent for a page's notification.
   */
  channel?: 'sharing'
}

/**
 * Web Notifications on a host whose engine has no `Notification` for pages (the Android
 * WebView): the page script polyfills the API and the core routes it here – one notification
 * channel per site (Chrome Android's), the shade's tap and swipe reported back through
 * `Browser.webNotifications.onHostEvent`. Desktop hosts leave it out: Chromium shows theirs.
 */
export interface WebNotificationHost {
  /** Post (or replace, by origin and tag) a notification; resolves false when the OS refused. */
  show(request: WebNotificationRequest): Promise<boolean>
  /** Take a notification down without an event (the page's `close()`). */
  close(id: string): void
  /** The site's permission was withdrawn: its notifications and its channel go. */
  forgetOrigin(origin: string): void
  /**
   * The app itself may post notifications (Android 13+'s runtime permission): ask once the
   * site was allowed, so the first notification is not lost to a prompt. Resolves the grant.
   */
  ensureAllowed(): Promise<boolean>
}

/**
 * The private session as a host shows it outside the chrome (Android: Chrome's "Close all
 * Incognito tabs" notification while private tabs are open, gone with the last of them). Hosts
 * with private windows leave it out; the window is the session's presence there.
 */
export interface PrivateSessionHost {
  /** How many private tabs are open now (0: the session ended, the wipe is on its way). */
  setOpenTabs(count: number): void
}

/**
 * The managed configuration a device or profile owner handed the app (Android's app
 * restrictions, `RestrictionsManager.getApplicationRestrictions()`; TB-13, `shared/managed.ts`).
 * The core asks once, lazily – the app menu's first build or the Management page's first mount,
 * never at start (`ManagedService`) – and the host reads the bundle then, off its main thread,
 * answering the organisation's name if a key gives one and the bundle's keys, never its values.
 * Hosts with no such bundle leave it out and are unmanaged.
 */
export interface ManagedHost {
  read(): Promise<ManagedStatus>
}

export type { MediaSessionAction }

// ---------------------------------------------------------------------------
// Screen capture, share sheet, network location (desktop platform rows)
// ---------------------------------------------------------------------------

/**
 * The host's side of screen capture (MW-19): it lists what can be shared and hands the picked
 * source to the engine. The core owns the picker (`ScreenCaptureService`), one request at a time
 * per tab.
 */
export interface ScreenCaptureHost {
  /**
   * The screens and windows the OS offers right now, with thumbnails. On Wayland the portal's
   * own dialog is what the user sees; the list then holds the one source it granted.
   */
  sources(kinds: Array<'screen' | 'window'>): Promise<ScreenCaptureSource[]>
  /** Whether a screen share may come with the system's audio (Windows' loopback). */
  systemAudio(): boolean
}

/**
 * Extras behind the chrome's share sheet (`capabilities.shareSheet`): the files a page shared
 * go to the downloads folder, and an OS with a share sheet of its own (macOS) offers it too.
 */
export interface ShareSheetHost {
  /** Write shared files to the downloads folder; resolves with where they landed. */
  saveFiles(files: ShareFile[]): Promise<string[]>
  /**
   * The OS's share sheet for the payload, anchored to the window (macOS's `ShareMenu`);
   * resolves once the sheet is up. Hosts without one leave it out and the chrome offers no
   * "More…" row.
   */
  system?(
    payload: { title: string; text: string; url: string; files: ShareFile[] },
    win: ZenWindow
  ): Promise<void>
}

/**
 * Screenshots to the device's gallery (Android; SH-07, SH-08): Take Screenshot flashes the page
 * and puts the visible area in `MediaStore.Images` under Pictures/Zenium, the card's Capture
 * more takes the whole page for the editor to crop. Hosts without a gallery leave it out and
 * Take Screenshot saves a PNG to Downloads, as it always did.
 */
export interface ScreenshotHost {
  /**
   * Flash the page (120 ms white to clear over the content frame) and save the visible area to
   * the gallery; null when the page could not be drawn or the write failed.
   */
  capture(tabId: string): Promise<ScreenshotSaved | null>
  /** The whole page from the top, cut at about ten screens, held for `saveLong`; null when it could not be drawn. */
  captureLong(tabId: string): Promise<LongCapture | null>
  /** Crop the held capture, save it to the gallery and – with `share` – offer it on the system share sheet. */
  saveLong(id: string, crop: LongCaptureCrop, share: boolean): Promise<ScreenshotSaved | null>
  /** Let a held capture go. */
  discardLong(id: string): void
  /** The system share sheet with the picture. */
  share(uri: string): Promise<void>
  /** Take the picture out of the gallery; false when it could not be. */
  delete(uri: string): Promise<boolean>
  /** The picture in the system's viewer. */
  open(uri: string): Promise<void>
}

/**
 * What a network location provider needs from the host (MW-04, Linux): the Wi-Fi networks in
 * range. Hosts whose engine locates on its own (Windows, macOS, Android) leave the whole host out.
 */
export interface GeolocationHost {
  /** The access points in range (BSSID, signal, frequency); empty when there is no Wi-Fi or no scanner. */
  scanWifi(): Promise<WifiAccessPoint[]>
}

export type ImportFileKind = 'file' | 'dir' | 'symlink' | 'missing'

/** A SQLite database opened read-only on a copy of a browser's file (`ImportHost.openSqlite`). */
export interface ImportDatabase {
  /** Every row of a `SELECT`; column names as keys, SQLite's values (numbers, strings, blobs as bytes, null). */
  all(sql: string): Record<string, unknown>[]
  close(): void
}

export interface ImportTempCopy {
  /** The temporary directory holding the copies; the core removes it with `removeTemp`. */
  dir: string
  /** The copy of each requested path in order, null for a source that does not exist. */
  copies: (string | null)[]
}

/**
 * The file access the import from other browsers needs (desktop hosts; `core/import`). Every
 * path decision – where Chrome, Edge, Firefox and Safari keep their profiles, which files hold
 * what, how a running browser shows – is the core's; the host only reads, lists, copies and opens.
 * Databases are never opened in place: the core copies them (with their `-wal` / `-journal`
 * companions) into a temp dir first, the way Chrome's importer does, so the source browser's own
 * locks are the only thing that can refuse the read.
 */
/** One cookie read from another browser's jar, in the shape an engine's `cookies.set` takes. */
export interface ImportedCookie {
  /** `https://host/path` the cookie is set through. */
  url: string
  name: string
  value: string
  /** The `Domain` attribute (a leading dot for a domain cookie); absent for a host-only cookie. */
  domain?: string
  path: string
  secure: boolean
  httpOnly: boolean
  sameSite: 'unspecified' | 'no_restriction' | 'lax' | 'strict'
  /** Seconds since the epoch; absent for a session cookie. */
  expirationDate?: number
}

export interface ImportHost {
  /** The user's home directory. */
  readonly homeDir: string
  /** The process environment (`LOCALAPPDATA`, `APPDATA`, `XDG_CONFIG_HOME`). */
  readonly env: Readonly<Record<string, string | undefined>>
  /** What is at `path`, without following a symlink (Chrome's `SingletonLock` is one). */
  stat(path: string): Promise<ImportFileKind>
  readText(path: string): Promise<string>
  readBytes(path: string): Promise<Uint8Array>
  /** The entries of a directory (names, not paths); empty when it does not exist. */
  list(dir: string): Promise<string[]>
  /**
   * Copy the files that exist among `paths` into a fresh temporary directory. Throws when a copy
   * fails for a reason other than the source missing (a browser holding an exclusive lock).
   */
  copyToTemp(paths: string[]): Promise<ImportTempCopy>
  removeTemp(dir: string): Promise<void>
  /** Open a database read-only (`node:sqlite`); the core always passes a temp copy. */
  openSqlite(path: string): Promise<ImportDatabase>
  /**
   * The OS keyring secret Chrome / Chromium / Edge encrypt their v11 (Linux) and v10 (macOS)
   * logins with ("Chrome Safe Storage"), or null when the OS has none to give (Windows, no
   * `secret-tool`, a locked keyring).
   */
  safeStorageSecret(browser: ChromiumBrowser): Promise<string | null>
  /**
   * Windows: open a DPAPI blob sealed for the user Zenium runs as (Chrome's `Local State` key,
   * pre-Chrome-80 rows). Null when it will not open; absent on other systems.
   */
  unprotectData?(blob: Uint8Array): Promise<Uint8Array | null>
  /**
   * Windows: whether a running program holds the lock file at `path` open. A browser that
   * crashed or was killed can leave its lock file behind, so there the file being present does
   * not mean the browser is open. Absent elsewhere, where the file's presence is the answer.
   */
  lockHeld?(path: string): Promise<boolean>
  /**
   * Write imported cookies into a container's cookie jar; resolves with how many were taken.
   * Absent where the engine's jar cannot be written (Android imports none).
   */
  setCookies?(containerId: string, cookies: readonly ImportedCookie[]): Promise<number>
  /** When the file was last written (ms), or null when it is missing; lets Keep in sync skip unchanged files. */
  modifiedAt?(path: string): Promise<number | null>
  /**
   * Replace a Chrome / Edge `Bookmarks` file with `text` (Keep in sync adding Zenium's new
   * bookmarks there while that browser is closed). Absent where profiles are not writable.
   */
  replaceBookmarksFile?(path: string, text: string): Promise<void>
}

/**
 * One live process as the host sees it (`TaskHost.sample`). The host only places the process –
 * which tabs its renderer hosts, which extension it belongs to, which tab's DevTools it draws –
 * by the ids it shares with the core; the naming (tab titles and favicons, extension names,
 * "GPU process", "Network service") is the core's (`core/tasks.ts`), so the task manager page
 * reads the same on every host that has one.
 */
export interface TaskSample {
  pid: number
  /** The engine's process type folded to the page's kinds; `renderer` for a web contents the host cannot place. */
  kind: TaskKind
  /** The tabs this renderer hosts – several when the engine put them in one process. */
  tabIds: string[]
  /** The extension whose background page / pages this renderer hosts. */
  extensionId: string | null
  /** The tab whose DevTools this frontend inspects, when it is a tab's (null for the chrome's own). */
  devtoolsForTabId: string | null
  /**
   * The window whose own chrome this renderer draws (kind `browser`, a window's web contents),
   * by the core's window id – the row carries the window's name when the user gave it one; null
   * for every other process.
   */
  windowId: string | null
  /** The engine's name for a helper ("Network Service", "Audio Service"), when it has one. */
  serviceName: string | null
  /** The working set, in bytes. */
  memoryBytes: number
  /** Private (non-shared) bytes where the OS reports them cheaply (Windows); null elsewhere. */
  privateBytes: number | null
  /** The share of one core since the previous sample, 0…100 (and above on several cores). */
  cpuPercent: number
  /** Bytes received over the network per second since the previous sample; null where the host does not count. */
  networkBytesPerSecond: number | null
}

/**
 * The per-process view the task manager page (`zen://tasks`) draws from, on hosts that have
 * one (the desktop's `app.getAppMetrics()` mapped through every live web contents). Android has
 * no process list to give and omits the host; the page id is desktop-only with it.
 */
export interface TaskHost {
  /** Every live process, a fresh sample per call; the page asks every second or two while visible. */
  sample(): TaskSample[]
  /**
   * End a process the user picked: a tab's renderer crashed in place (the tab shows its crashed
   * page and reloads on demand), a helper killed. False when the host refuses – the browser
   * process itself, a pid that is not one of ours any more.
   */
  end(pid: number): boolean
}

export interface Platform {
  readonly info: PlatformInfo
  readonly capabilities: HostCapabilities
  readonly io: StoreIO
  readonly windows: WindowHostFactory
  readonly views: TabViewHost
  readonly menus: MenuHost
  readonly dialogs: DialogHost
  readonly clipboard: ClipboardHost
  readonly shell: ShellHost
  readonly net: NetHost
  readonly downloads: DownloadHost
  readonly sessions: SessionHost
  readonly app: AppHost
  /** The OS colour scheme; hosts without it leave the renderer to `prefers-color-scheme`. */
  readonly theme?: ThemeHost
  /** The page fonts in the engine's page views (CT-25); hosts without it leave pages at the engine's fonts. */
  readonly pageFonts?: PageFontsHost
  /** The preferred languages in the pages' `Accept-Language` (CT-41); omit when `capabilities.pageLanguages` is off. */
  readonly languages?: LanguagesHost
  /** Cookies and storage per site; hosts without it show a sheet with the connection only. */
  readonly siteData?: SiteDataHost
  /** Native permission prompts; omit to have the chrome render the core's per-tab queue. */
  readonly permissionPrompts?: PermissionPromptHost
  /** Hosts that ask before a page may open another app (Android). */
  readonly externalProtocols?: ExternalProtocolHost
  /** Key protection and re-authentication for the password vault; omit when `capabilities.passwords` is off. */
  readonly passwords?: PasswordsHost
  /** The system autofill framework (Android); desktop hosts have none. */
  readonly autofill?: AutofillHost
  /** Bundled filter-list snapshots; hosts without it start unprotected until the lists download. */
  readonly blocking?: BlockingHost
  /**
   * The privacy policy the host enforces itself (cookies, GPC / DNT, HTTPS-only exemptions, secure
   * DNS) and the Safe Browsing snapshot it ships; hosts without it get none of those.
   */
  readonly privacy?: PrivacyHost
  /** The new tab page's custom background image; hosts without it offer no "Image" option. */
  readonly newTabBackground?: NewTabBackgroundHost
  /** Home-screen shortcuts; hosts without it hide "Add to Home screen". */
  readonly shortcuts?: ShortcutHost
  /** Voice search through the device's recogniser; omit when `capabilities.voiceSearch` is off. */
  readonly voice?: VoiceHost
  /** Tab card thumbnails kept across restarts; hosts without it show placeholder cards. */
  readonly thumbnails?: ThumbnailHost
  /** QR scanning through the device's back camera; omit when `capabilities.qrScan` is off. */
  readonly qrScan?: QrScanHost
  /** OS media controls fed by the core (Android); hosts whose engine feeds them itself leave it out. */
  readonly mediaSession?: MediaSessionHost
  /** The chrome's media hub and its linger for a paused session (desktop); hosts without the hub leave it out. */
  readonly mediaHub?: MediaHubHost
  /** The speech engine behind read aloud (`capabilities.readAloud`); hosts without one leave it out. */
  readonly speech?: SpeechHost
  /** Web Notifications for pages of a host whose engine lacks the API (Android). */
  readonly webNotifications?: WebNotificationHost
  /** The private session's presence outside the chrome (Android's notification); optional. */
  readonly privateSession?: PrivateSessionHost
  /** The app-restrictions bundle behind the "Managed Browser" row (Android); hosts without one are unmanaged. */
  readonly managed?: ManagedHost
  /** Source of Mozilla's Readability library for Reader View, or null when unavailable. */
  readabilitySource(file: 'Readability.js' | 'Readability-readerable.js'): string | null
  /** Offline page translation; hosts without it report the feature as unavailable. */
  readonly translate?: TranslateHost
  /** Spell checking of text fields; hosts without a checker of their own leave it out. */
  readonly spellcheck?: SpellcheckHost
  /** The print preview's printers and Save as PDF; omit when `capabilities.printPreview` is off. */
  readonly printing?: PrintingHost
  /**
   * The system print flow for a PDF the inline viewer shows (`capabilities.pdfPrint`; Android).
   * Resolves true once the job is handed to the system's print dialog, false when the host
   * would not take it; omit where the engine prints its own PDF viewer's document.
   */
  readonly printPdf?: (job: PdfPrintJob) => Promise<boolean>
  /** Screens, windows and tabs a page may capture (`capabilities.screenCapture`). */
  readonly screenCapture?: ScreenCaptureHost
  /** Extras of the chrome's share sheet: saving shared files, the OS's own sheet where there is one. */
  readonly shareSheet?: ShareSheetHost
  /** Screenshots to the device's gallery (Android); hosts without one save to Downloads. */
  readonly screenshots?: ScreenshotHost
  /** A network location source's inputs (the Wi-Fi networks in range) for hosts whose engine has no location provider. */
  readonly geolocation?: GeolocationHost
  /** The folder picker, device name and folder transport behind cross-device sync (`capabilities.sync`). */
  readonly sync?: SyncPlatformHost
  /** Secrets encrypted at rest by the host (a WebDAV app password, ID-32); hosts without one offer no WebDAV sync. */
  readonly secrets?: SecretStore
  /** Other browsers' profiles on this machine (desktop); hosts without it import from files only. */
  readonly importHost?: ImportHost
  /** The background worker and the demo harness's hold on the startup sweeps; omit for neither. */
  readonly performance?: PerformanceHost
  /** The device's connectivity (Android); hosts without it are online for good. */
  readonly connectivity?: ConnectivityHost
  /** The per-process list behind the task manager page (desktop); hosts without it list nothing. */
  readonly tasks?: TaskHost
  /** The Agent Skill installer (`capabilities.agentSkills`); hosts without harnesses leave it out. */
  readonly agentSkills?: AgentSkillsHost
  /** Zenium's MCP server in the coding agents' settings files; hosts without agents leave it out. */
  readonly agentClients?: AgentClientsHost
  /** Host-backed services; omit for the built-in no-op versions. */
  createGovernor?(browser: Browser): Governor
  createExtensions?(browser: Browser): ExtensionHost
  createAgentTransport?(browser: Browser): AgentTransport
  createUpdateHost?(browser: Browser): UpdateHost
}

/** Schedule work for the next macrotask in Node and browsers alike. */
export function defer(fn: () => void): void {
  const g = globalThis as { setImmediate?: (cb: () => void) => void }
  if (typeof g.setImmediate === 'function') g.setImmediate(fn)
  else setTimeout(fn, 0)
}
