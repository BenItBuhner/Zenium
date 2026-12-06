import {
  WebContentsView,
  app,
  dialog,
  nativeImage,
  net,
  webContents,
  type Extension,
  type Session,
  type WebContents
} from 'electron'
import { existsSync, promises as fs, readFileSync } from 'node:fs'
import { basename, extname, join } from 'node:path'
import type {
  ExtensionInfo,
  ExtensionPromptRequest,
  ExtensionSource,
  ExtensionUpdateCheck,
  ExtensionUpdateState,
  Rect,
  SidePanelInfo,
  Suggestion,
  Tab
} from '../../shared/types'
import { JsonStore } from '../../core/store/JsonStore'
import type { Browser } from '../../core/browser'
import type {
  ExtensionHost,
  KeyEventInput,
  MenuItemTemplate,
  PageContextParams,
  PopupFrame,
  SyncedExtensionChange
} from '../../core/platform'
import { TOAST_UNDO_MS } from '../../shared/toastCard'
import type { ZenWindow } from '../../core/window'
import {
  checkForUpdates,
  installFromCrx,
  type ExtensionPackage,
  type UpdateCheckResult
} from '../../core/extensions/install'
import { manifestIssueReport, withheldPermissionReport } from '../../core/extensions/errorConsole'
import {
  ChromePrompts,
  type ConfirmInstall,
  type InstallConfirmation
} from '../../core/extensions/hostStore'
import { isManagedPath } from '../../core/extensions/installLayout'
import {
  buildMessageCatalog,
  localeFallbackChain,
  localizeManifest,
  stripJsonComments,
  validateManifest,
  type LocaleMessages
} from '../../core/extensions/manifest'
import {
  newWarnings,
  permissionWarningLines,
  permissionWarnings,
  type WarningPlatform
} from '../../core/extensions/permissionMessages'
import {
  manifestFields,
  migrateRegistry,
  newRecord,
  newTabOverrideUrl,
  setNewTabOverride,
  startupOverrideOf,
  withManifest,
  type ExtensionRecord,
  type ExtensionRegistry
} from '../../core/extensions/registry'
import { STORE_UPDATE_URLS, isExtensionId, type StoreId } from '../../core/extensions/store'
import type { StartupOverride } from '../../core/startup'
import {
  extensionStoreOf,
  type ExtensionSyncSource,
  type SyncedExtensionData
} from '../../core/sync/records'
import {
  NO_PREVIOUS_BEGIN_INSTALL_ERROR,
  USER_CANCELLED_ERROR,
  installStatusFor,
  type BeginInstallDetails,
  type WebstoreBeginInstallOutcome,
  type WebstoreInstallStatus
} from '../../core/extensions/webstorePrivate'
import {
  hasWithheldPermissions,
  noWithheldPermissions,
  restoreWithheldPermissions,
  withheldPermissionNames,
  withheldPermissionsOf,
  type WithheldPermissions
} from '../../core/extensions/withheldPermissions'
import {
  declaredManifestPath,
  downloadFromStores,
  downloadUpdate,
  electronStoreFetch,
  grantedHostPermissions,
  idForUnpackedPath,
  packageFromFile,
  parseStoreRef,
  prepareInstallDir,
  pruneOldVersions,
  removeInstalledFiles,
  removeShadow,
  shadowUnpacked,
  storeLabel,
  sweepStagingDirs,
  withoutGrantedHosts,
  writePackage
} from './extensionStore'
import type { ExtensionApiHooks } from './extensionApi'
import { visibleToExtensions } from './extensionApi/model'
import type { PermissionsApi } from './extensionApi/permissions'
import type { ApiStore } from './extensionApi/store'
import { ExtensionErrorConsole } from './extensionErrors'
import { popupKey } from './extensionPopupKeys'
import {
  ExtensionSyncApplier,
  StartupHoldSlot,
  approvalPrompt,
  flipClock,
  syncedRemovalToast,
  type SyncedExtensionRecord
} from './extensionSync'
import type { StartupHold } from './startupHold'
import { extensionPageOpenHandler } from './extensionPopupOpen'
import { liveWebContents } from './popupContents'
import type { SessionManager } from './sessions'
import { ElectronTabViewHost } from './views'
import type { ElectronWindow } from './window'

interface Manifest {
  name?: string
  version?: string
  description?: string
  default_locale?: string
  manifest_version?: number
  icons?: Record<string, string>
  action?: { default_popup?: string; default_icon?: string | Record<string, string> }
  browser_action?: { default_popup?: string; default_icon?: string | Record<string, string> }
}

/** The lists `restoreWithheldPermissions` puts the declaration back into. */
interface PermissionLists {
  permissions?: unknown
  optional_permissions?: unknown
}

/** Chrome's popup limits: the document sizes the view between these, the frame follows. */
const POPUP_MIN = { width: 25, height: 25 }
const POPUP_MAX = { width: 800, height: 600 }
/** Width and height of the popup view before its document has asked for a size. */
const POPUP_INITIAL = { width: 380, height: 200 }

/**
 * How long after a `chrome.permissions` grant or removal of host patterns the extension is
 * reloaded with them (`hostGrantsChanged`): long enough for the extension to finish what it
 * does on the answer – Markdown Viewer's options page tells its worker to store the origin it
 * just got – and for several requests in a row to fold into one reload.
 */
const HOST_GRANT_RELOAD_DELAY_MS = 1_500

/** Chrome checks about every five hours; the first check waits for the browser to settle. */
const UPDATE_CHECK_STARTUP_DELAY_MS = 45_000
const UPDATE_CHECK_INTERVAL_MS = 5 * 60 * 60 * 1000
/** How long an approval from the store page's prompt stays valid for the install that follows. */
const WEBSTORE_APPROVAL_TTL_MS = 10 * 60 * 1000
const ICON_FETCH_TIMEOUT_MS = 5_000

/** The prompt's shape is shared with the Android host (`core/extensions/hostStore.ts`). */
export type { ConfirmInstall, InstallConfirmation }

/** What the chrome's dialog is asked: an install prompt or a running extension's `request`. */
type PromptRequest = Omit<ExtensionPromptRequest, 'requestId'>

export type InstallOutcome =
  | { status: 'installed'; record: ExtensionRecord }
  | { status: 'cancelled' }
  | { status: 'in-progress' }

export interface InstallMeta {
  source: ExtensionSource
  publisher: ExtensionRecord['publisher']
  updateUrl: string | null
}

export type RegistryEvent =
  | { type: 'installed'; id: string }
  | { type: 'updated'; id: string }
  | { type: 'uninstalled'; id: string }
  | { type: 'enabled'; id: string }
  | { type: 'disabled'; id: string }
  /** The user allowed (or stopped allowing) the extension in private windows. */
  | { type: 'allowPrivate'; id: string; allowed: boolean }
  /** The user turned the extension's "Allow user scripts" toggle on or off. */
  | { type: 'allowUserScripts'; id: string; allowed: boolean }

interface UpdateInfo {
  state: ExtensionUpdateState
  availableVersion: string | null
  error: string | null
  checkedAt: number | null
}

const NO_UPDATE_INFO: UpdateInfo = {
  state: 'unknown',
  availableVersion: null,
  error: null,
  checkedAt: null
}

/**
 * The chrome.* API layer as the service holds it: the hooks (`ExtensionApiHooks`) and, for the
 * runtime host grants, the persisted grants it reads at every load and the notice that a
 * `chrome.permissions` call moved an extension's origins. `ExtensionApiHost` is one.
 */
export type AttachedApi = ExtensionApiHooks & {
  readonly store: Pick<ApiStore, 'grants'>
  readonly permissions: Pick<PermissionsApi, 'onOriginsChanged' | 'noteManifestHostGrants'>
}

/**
 * Chrome extensions in Electron: installed from the Chrome Web Store or Edge Add-ons (verified
 * CRX3 packages unpacked under `<userData>/extensions/<id>/<version>/`), sideloaded from `.crx`
 * and `.zip` files, or loaded unpacked from a folder. Every extension is loaded into every
 * persistent container session so content scripts run in all containers; the registry
 * (`extensions.json`) remembers them across restarts, and store installs update through their
 * store on Chrome's schedule. Browser-action popups are shown from the toolbar since Electron has
 * no extension UI of its own.
 *
 * The popup is a `WebContentsView` owned here, but the renderer draws the panel it sits in: it
 * hands over the exact bounds for the view (`extension.openPopup`), this service reports the
 * document's preferred size back (`extension.popupSize`) and moves or shows the view when the
 * renderer answers with `extension.resizePopup`. The view stays hidden until the frame has popped
 * in, so both appear as one surface. Install and permission prompts go to the renderer's dialog
 * the same way (`extensionInstallRequest` / `extensionPermissionRequest`, answered through
 * `respondPrompt`); the native message box is the fallback when no window can show one.
 *
 * Hook points for the chrome.* API layer: `onLoaded` / `onUnloaded` fire per session, and
 * `loaded(id)` looks up a running extension.
 */
export class ExtensionService implements ExtensionHost {
  /** `<userData>/extensions`: where store and file installs live. */
  readonly root: string
  private registry: ExtensionRegistry
  private readonly store: JsonStore<ExtensionRegistry>
  private readonly loadedById = new Map<string, Extension>()
  /** Why an extension is not running (`ExtensionInfo.error`): the load's failure message. */
  private readonly errors = new Map<string, string>()
  /**
   * What each extension declared that the engine's manifest does not carry
   * (`ExtensionInfo.withheld`), read from the manifest as declared at every load, so `list()`
   * restores the declaration over the engine's copy without touching the disk.
   */
  private readonly withheld = new Map<string, WithheldPermissions>()
  /** Chrome's "Errors" per extension (`ExtensionInfo.errors`), for the extensions the registry knows. */
  private readonly console = new ExtensionErrorConsole({
    accept: (id) => this.record(id) !== undefined
  })
  private readonly updates = new Map<string, UpdateInfo>()
  /** Ids with an install or update in flight; `whenIdle` waits for one to finish (the synced records do, ID-44). */
  private readonly busy = new BusyIds()
  /** Loads in flight, by path (see `load`). */
  private readonly loading = new Map<string, Promise<void>>()
  /**
   * The startup loads under way (`start`'s and each `attachSession`'s), for `whenAttached`: the
   * synced records wait for them (ID-44), so a record's switch never lands in the middle of the
   * loop that loads the enabled extensions into a fresh session.
   */
  private readonly attaching = new Set<Promise<void>>()
  /** Approvals the store pages' prompt produced, consumed by `completeInstall`. */
  private readonly approvals = new Map<
    string,
    { warnings: string[]; expires: number; store: StoreId }
  >()
  private readonly loadedListeners = new Set<(ext: Extension, ses: Session) => void>()
  private readonly unloadedListeners = new Set<(id: string) => void>()
  private readonly changeListeners = new Set<(event: RegistryEvent) => void>()
  private readonly iconCache = new Map<string, string | null>()
  /** The open action popup; `shown` once its view is visible (at once without a renderer frame). */
  private popup: {
    id: string
    view: WebContentsView
    /** Taken at creation: `view.webContents` reads undefined once the document destroyed itself. */
    wc: WebContents
    win: ZenWindow
    shown: boolean
  } | null = null
  private checking: Promise<void> | null = null
  private updateTimer: ReturnType<typeof setInterval> | null = null
  /** Install and permission prompts put to the renderer's dialog, waiting for its answer. */
  private readonly prompts: ChromePrompts
  /** The chrome.* API layer (`platform/extensionApi`): toolbar state and click routing. */
  private api: AttachedApi | null = null
  private detachApi: (() => void) | null = null
  /**
   * The runtime-granted host patterns folded into each running extension's engine manifest
   * (`grantedHostPermissions`), as of its load; what `applyHostGrants` compares against.
   */
  private readonly folded = new Map<string, string[]>()
  /** Reloads due for a grant or a removal of host patterns, by id (`hostGrantsChanged`). */
  private readonly grantReloads = new Map<string, ReturnType<typeof setTimeout>>()
  /**
   * The applier's seat for the extension layer's startup hold (ID-44; Desktop's read of #715):
   * the applier is built below, in the constructor, and `platform/index.ts` hands the hold over
   * afterwards through `startupHold`'s setter. Until then a round's records QUEUE in the slot –
   * nothing lands on a device whose hold is not yet known – and run through the hold once it is
   * seated (at once if open, else when it opens).
   */
  private readonly holdSlot = new StartupHoldSlot()
  private startupHoldValue: StartupHold | null = null
  /**
   * The extension layer's startup hold (`platform/index.ts` sets it): the records another
   * device published wait for it (`applySyncedExtensions`, ID-44). Null in a host without one –
   * assigned null, the queued records run and every later round runs at once; never assigned,
   * they wait.
   */
  get startupHold(): StartupHold | null {
    return this.startupHoldValue
  }

  set startupHold(hold: StartupHold | null) {
    this.startupHoldValue = hold
    this.holdSlot.assign(hold)
  }

  /** The synced records' schedule (ID-44): per-id order, the back-off, the hold. */
  readonly sync: ExtensionSyncApplier

  /**
   * Shows the install prompt and resolves with the user's decision: the chrome's dialog when a
   * window can show it, else a native message box. Reassignable so a host can swap the prompt
   * without touching the install flow.
   */
  confirmInstall: ConfirmInstall = (request, win) =>
    win?.alive ? this.prompts.ask(request, win) : this.nativeConfirm(request, win)

  constructor(
    private readonly browser: Browser,
    private readonly sessions: SessionManager,
    userDataDir: string
  ) {
    this.prompts = new ChromePrompts(browser)
    this.sync = new ExtensionSyncApplier({
      record: (id) => this.record(id),
      whenIdle: (id) => this.busy.whenIdle(id),
      whenAttached: () => this.whenAttached(),
      download: (id, store) => this.downloadPackage(id, store),
      install: async (pkg, store, data) => {
        const outcome = await this.installPackage(
          pkg,
          { source: store, publisher: pkg.publisher, updateUrl: STORE_UPDATE_URLS[store] },
          { confirm: false, synced: data }
        )
        return outcome.status === 'installed' ? 'installed' : 'in-progress'
      },
      remove: (id) => this.remove(id),
      setEnabled: (id, enabled, at) => this.switchEnabled(id, enabled, at),
      setToolbarPinned: (id, pinned, at) => this.switchToolbarPinned(id, pinned, at),
      adoptInstalledAt: (id, at) => this.adoptInstalledAt(id, at),
      republish: () => this.browser.state.commitVolatile(),
      toastRemoved: (record, store, from) => this.toastSyncedRemoval(record, store, from),
      error: (message) => console.error(message),
      now: () => Date.now(),
      // The slot, not the hold: `platform/index.ts` seats the hold after the service is built,
      // and a round that comes before that queues in the slot (`startupHold`'s setter).
      hold: this.holdSlot
    })
    this.root = join(userDataDir, 'extensions')
    this.store = new JsonStore<ExtensionRegistry>(browser.platform.io, 'extensions.json', 300)
    this.registry = migrateRegistry(
      this.store.readSync(),
      { idForPath: idForUnpackedPath, readManifest },
      Date.now()
    )
    // Before any window exists: the popup, options and background documents and the tab pages
    // running content scripts all print through their WebContents.
    this.console.install({
      allWebContents: () => webContents.getAllWebContents(),
      onWebContentsCreated: (listener) =>
        app.on('web-contents-created', (_event, contents) => listener(contents))
    })
    this.console.onChange(() => this.browser.state.commitVolatile())
  }

  attachApi(api: AttachedApi): void {
    this.api = api
    this.detachApi?.()
    this.detachApi = api.permissions.onOriginsChanged((id) => this.hostGrantsChanged(id))
  }

  async start(): Promise<void> {
    await sweepStagingDirs(this.root).catch(() => [])
    await this.attach(this.loadEnabled())
    this.browser.state.commitVolatile()
    this.scheduleUpdateChecks()
  }

  /** The enabled extensions, loaded one after the other (the startup's and each new session's loop). */
  private async loadEnabled(): Promise<void> {
    for (const record of this.registry.extensions) if (record.enabled) await this.load(record)
  }

  /** A startup load loop, kept in `attaching` until it is done (`whenAttached`). */
  private attach(loads: Promise<void>): Promise<void> {
    const tracked = loads.finally(() => this.attaching.delete(tracked))
    this.attaching.add(tracked)
    return tracked
  }

  /**
   * Resolves once no startup load loop is under way (`start`, `attachSession`) – at once when
   * none is. The synced records wait for this before their first apply (ID-44): the first sync
   * round can come before the sessions' loads are through, and a switch landing in the middle of
   * a loop would load or unload an extension the loop is about to load.
   */
  whenAttached(): Promise<void> {
    const settle = async (): Promise<void> => {
      while (this.attaching.size > 0) await Promise.allSettled([...this.attaching])
    }
    return settle()
  }

  // ---------------------------------------------------------------------------
  // Hook points for the chrome.* API layer
  // ---------------------------------------------------------------------------

  /** The running extension with this id (in the first persistent session), if loaded. */
  loaded(id: string): Extension | undefined {
    return this.loadedById.get(id)
  }

  /** Fires once per session an extension is loaded into; returns the unsubscribe function. */
  onLoaded(listener: (ext: Extension, ses: Session) => void): () => void {
    this.loadedListeners.add(listener)
    return () => this.loadedListeners.delete(listener)
  }

  /** Fires once when an extension is removed from its sessions; returns the unsubscribe function. */
  onUnloaded(listener: (id: string) => void): () => void {
    this.unloadedListeners.add(listener)
    return () => this.unloadedListeners.delete(listener)
  }

  /** Registry changes (install, update, uninstall, enable, disable); returns the unsubscribe function. */
  onChange(listener: (event: RegistryEvent) => void): () => void {
    this.changeListeners.add(listener)
    return () => this.changeListeners.delete(listener)
  }

  record(id: string): ExtensionRecord | undefined {
    return this.registry.extensions.find((r) => r.id === id)
  }

  records(): readonly ExtensionRecord[] {
    return this.registry.extensions
  }

  // ---------------------------------------------------------------------------
  // Loading into sessions
  // ---------------------------------------------------------------------------

  /**
   * Load into every persistent session so content scripts run in all containers. `start()` and
   * the session hook's `attachSession()` overlap at boot; a second `loadExtension` for a path
   * whose first one is still in flight makes Chromium activate the extension twice (two worker
   * registrations), so one load per record runs at a time.
   */
  private load(record: ExtensionRecord): Promise<void> {
    const inFlight = this.loading.get(record.path)
    if (inFlight) return inFlight
    const task = this.loadIntoSessions(record).finally(() => this.loading.delete(record.path))
    this.loading.set(record.path, task)
    return task
  }

  private async loadIntoSessions(record: ExtensionRecord): Promise<void> {
    this.errors.delete(record.id)
    // A load (not a further session joining) starts the console's load lines over: Chrome keeps
    // an extension's runtime errors across a reload and replaces its manifest ones.
    const fresh = !this.loadedById.has(record.id)
    if (fresh) this.console.remove(record.id, (entry) => entry.source === 'load')
    if (!existsSync(join(record.path, 'manifest.json'))) {
      this.loadFailed(record, 'manifest.json not found')
      return
    }
    // From the manifest as declared: an install directory's `manifest.json` is the engine's copy
    // once it has been loaded (`prepareInstallDir`), the declaration is kept beside it.
    const declared = readManifest(record.path)
    const withheld = withheldPermissionsOf(declared)
    this.withheld.set(record.id, withheld)
    if (fresh) {
      this.reportManifestWarnings(record)
      for (const permission of withheldPermissionNames(withheld))
        this.console.report(record.id, withheldPermissionReport(record.id, permission))
    }
    // The host patterns the user granted at run time go into the engine's manifest
    // (`engineManifest`), the only way into Chromium's permission set; what the API layer and
    // the chrome see (`loadedById`) reads as declared, the fold taken out again.
    const granted = this.grantedOrigins(record.id)
    const folded = declared ? grantedHostPermissions(asRecord(declared), granted) : []
    const path = await this.loadPathFor(record, withheld, granted)
    if (!path) return
    this.folded.set(record.id, folded)
    // Before the engine loads the manifest: the API layer would read the folded origins (in the
    // engine's `host_permissions`) as required and refuse to remove them; tell it they are runtime
    // grants (declared optional), so a revoke can take them back.
    this.api?.permissions.noteManifestHostGrants(record.id, folded)
    for (const [, ses] of this.sessions.persistent()) {
      try {
        const loaded =
          ses.extensions.getAllExtensions().find((e) => e.path === path) ??
          (await ses.extensions.loadExtension(path, {
            allowFileAccess: record.allowFileAccess
          }))
        const ext = publishedExtension(loaded, folded)
        // Electron derives the id itself (from `manifest.key` or the path); trust what it says.
        if (ext.id !== record.id) this.rekey(record, ext.id)
        this.backfillNewTabPage(record, ext.manifest)
        this.syncStartupPages(record, ext.manifest)
        if (!this.loadedById.has(ext.id)) this.loadedById.set(ext.id, ext)
        for (const listener of this.loadedListeners) listener(ext, ses)
      } catch (error) {
        this.loadFailed(record, (error as Error).message)
      }
    }
  }

  /** The persisted `chrome.permissions` grants' host patterns (the API layer's store). */
  private grantedOrigins(id: string): string[] {
    return this.api?.store.grants(id)?.origins ?? []
  }

  /**
   * A `chrome.permissions` call moved the extension's host patterns. Electron cannot change a
   * running extension's permission set, so the extension is reloaded with the patterns folded
   * into its manifest (`applyHostGrants`), once, a moment later: the extension gets to finish
   * what it does on the answer first (Markdown Viewer's options page hands the origin to its
   * worker to store), and requests in a row fold into one reload.
   */
  private hostGrantsChanged(id: string): void {
    const pending = this.grantReloads.get(id)
    if (pending) clearTimeout(pending)
    const timer = setTimeout(() => {
      this.grantReloads.delete(id)
      void this.applyHostGrants(id)
    }, HOST_GRANT_RELOAD_DELAY_MS)
    timer.unref?.()
    this.grantReloads.set(id, timer)
  }

  /**
   * Reloads a running extension whose fold (`grantedHostPermissions`) no longer matches the
   * grants, and brings its open pages – the options page, its own tabs – back at their URLs
   * (the engine's unload leaves them dead); its popup closes with the reload, as it does with
   * any. Nothing happens when the grants leave the fold as it is (a removal of a pattern the
   * manifest no longer offers) or while an install or a load of the extension is in flight (the
   * reload waits for it).
   */
  private async applyHostGrants(id: string): Promise<void> {
    const record = this.record(id)
    if (!record || !record.enabled || !this.loadedById.has(id)) return
    if (this.busy.has(id) || this.loading.has(record.path)) {
      this.hostGrantsChanged(id)
      return
    }
    const declared = readManifest(record.path)
    const next = declared ? grantedHostPermissions(asRecord(declared), this.grantedOrigins(id)) : []
    if (sameStrings(next, this.folded.get(id) ?? [])) return
    const pages = extensionPagesToReopen(Object.values(this.browser.state.model.tabs), id)
    await this.reload(id)
    if (!this.loadedById.has(id)) return
    for (const page of pages) this.browser.tabs.navigate(page.tabId, page.url)
  }

  /**
   * The directory the engine loads for a record: the install directory itself, brought to the
   * current layout when it was written by an earlier Zenium (`prepareInstallDir`: the
   * content-script storage prelude, the withheld permissions out of the engine's manifest); for
   * an unpacked folder its shadow (`shadowUnpacked`). When neither can be done the folder itself
   * is loaded as is (the extension then runs without `storage.sync` in its content scripts, as
   * before), unless its manifest declares a permission the engine must not see: that load is
   * refused (`null`, reported as the load's failure), since the engine would crash the browser.
   */
  private async loadPathFor(
    record: ExtensionRecord,
    withheld: WithheldPermissions,
    granted: readonly string[]
  ): Promise<string | null> {
    let problem: string
    if (record.source === 'unpacked') {
      try {
        return await shadowUnpacked(this.root, record.id, record.path, granted)
      } catch (error) {
        problem = `could not shadow ${record.path}: ${(error as Error).message}`
      }
    } else {
      if (await prepareInstallDir(record.path, granted)) return record.path
      problem = `could not prepare ${record.path} for the engine`
    }
    if (!hasWithheldPermissions(withheld)) {
      console.warn(`[zen] extensions: ${problem}, loading it as is`)
      return record.path
    }
    const names = withheldPermissionNames(withheld)
      .map((p) => `'${p}'`)
      .join(', ')
    this.loadFailed(
      record,
      `Zenium could not withhold ${names} from the manifest and did not load the extension (${problem}).`
    )
    return null
  }

  private loadFailed(record: ExtensionRecord, message: string): void {
    this.errors.set(record.id, message)
    this.console.report(record.id, {
      level: 'error',
      source: 'load',
      message,
      url: `chrome-extension://${record.id}/manifest.json`,
      context: record.path
    })
  }

  /** What Chrome lists as the install's warnings: unknown keys, malformed patterns and the like. */
  private reportManifestWarnings(record: ExtensionRecord): void {
    let raw: unknown
    try {
      raw = JSON.parse(stripJsonComments(readFileSync(declaredManifestPath(record.path), 'utf8')))
    } catch {
      return
    }
    for (const issue of validateManifest(raw).warnings)
      this.console.report(record.id, manifestIssueReport(record.id, issue, 'warning'))
  }

  private unload(record: ExtensionRecord): void {
    const ext = this.loadedById.get(record.id)
    if (!ext) return
    for (const [, ses] of this.sessions.persistent()) {
      try {
        ses.extensions.removeExtension(ext.id)
      } catch {
        /* not loaded in this session */
      }
    }
    this.loadedById.delete(record.id)
    this.folded.delete(record.id)
    for (const listener of this.unloadedListeners) listener(record.id)
  }

  /** Records written before `newTabPage` existed learn theirs from the manifest Electron loaded. */
  private backfillNewTabPage(record: ExtensionRecord, manifest: unknown): void {
    if (record.newTabPage !== null) return
    const page = manifestFields(manifest).newTabPage
    if (!page) return
    record.newTabPage = page
    this.persist()
  }

  /**
   * The record's `startupPages` as the manifest Electron loaded declares them: records written
   * before the field existed learn theirs, and an unpacked folder whose manifest changed on disk
   * between boots is brought up to date, so the registry – what the boot reads before any
   * extension loads, and what the Settings page's indicator shows (`startupPagesOverride`) –
   * speaks for the extension as it runs.
   */
  private syncStartupPages(record: ExtensionRecord, manifest: unknown): void {
    const pages = manifestFields(manifest).startupPages
    if (record.startupPages !== undefined && sameStartupPages(record.startupPages, pages)) return
    record.startupPages = pages
    this.persist()
  }

  private rekey(record: ExtensionRecord, id: string): void {
    console.warn(`[zen] extensions: ${record.id} loads as ${id} (${record.path})`)
    for (const map of [this.errors, this.updates] as Array<Map<string, unknown>>) {
      const value = map.get(record.id)
      map.delete(record.id)
      if (value !== undefined) map.set(id, value)
    }
    this.console.rekey(record.id, id)
    record.id = id
    this.persist()
  }

  /** A new container session appeared: hear its workers' console and bring the enabled extensions along. */
  async attachSession(ses: Session): Promise<void> {
    this.console.attachSession(ses)
    await this.attach(this.loadEnabled())
  }

  // ---------------------------------------------------------------------------
  // What the chrome sees
  // ---------------------------------------------------------------------------

  list(): ExtensionInfo[] {
    return this.registry.extensions.map((record) => {
      const ext = this.loadedById.get(record.id)
      // The engine's manifest lacks what was withheld; the declaration is put back for the
      // warnings (a disabled extension's manifest is read as declared).
      const withheld = this.withheld.get(record.id) ?? noWithheldPermissions()
      const manifest = ext
        ? restoreWithheldPermissions(ext.manifest as Manifest & PermissionLists, withheld)
        : readManifest(record.path)
      const update = this.updates.get(record.id) ?? NO_UPDATE_INFO
      const commands = ext && this.api ? this.api.commandsInfo(ext.id) : null
      return {
        id: record.id,
        name: ext?.name || record.name || manifest?.name || basename(record.path) || 'Extension',
        version: ext?.version ?? record.version,
        description: manifest?.description ?? record.description,
        path: record.path,
        enabled: record.enabled,
        icon: this.icon(record.path, record.version, manifest),
        popup: record.popup,
        error: this.errors.get(record.id) ?? null,
        source: record.source,
        publisher: record.publisher,
        updateUrl: record.updateUrl,
        installedAt: record.installedAt,
        updatedAt: record.updatedAt,
        pinned: record.pinned,
        toolbarPinned: record.toolbarPinned,
        ...syncClocks(record),
        allowFileAccess: record.allowFileAccess,
        allowPrivate: record.allowPrivate,
        allowUserScripts: record.allowUserScripts,
        manifestVersion: record.manifestVersion,
        permissions: record.permissions,
        hostPermissions: record.hostPermissions,
        optionsPage: record.optionsPage,
        newTabPage: record.newTabPage,
        newTabOverride: record.newTabOverride,
        warnings: permissionWarningLines(manifest ?? {}, warningPlatform()),
        withheld: ext ? withheld : withheldPermissionsOf(manifest),
        pendingWarnings: record.pendingWarnings,
        ...(record.pendingApproval ? { pendingApproval: true } : {}),
        updateState: update.state,
        availableVersion: update.availableVersion,
        updateError: update.error,
        updateCheckedAt: update.checkedAt,
        action: (ext && this.api ? this.api.actionState(ext.id) : null) ?? undefined,
        ...(commands ? { commands: commands.commands, commandConflicts: commands.conflicts } : {}),
        errors: this.console.list(record.id)
      }
    })
  }

  /**
   * What the sync engine collects (`ExtensionHost.syncSources`, ID-44), from the registry alone:
   * no manifest is read for it, where `list()` reads one per extension that is not loaded – the
   * engine reads this at every state broadcast. The install time published is the one the
   * record travels with (round 5): a synced landing's is the time its record carried
   * (`syncedInstalledAt`, 0 for none – left out of the record by `extensionRecordData`), an
   * install made here its own.
   */
  syncSources(): ExtensionSyncSource[] {
    return this.registry.extensions.map((record) => ({
      id: record.id,
      source: record.source,
      enabled: record.enabled,
      toolbarPinned: record.toolbarPinned,
      installedAt: record.syncedInstalledAt ?? record.installedAt,
      ...(record.pendingApproval ? { pendingApproval: true } : {}),
      ...syncClocks(record)
    }))
  }

  /** The ids whose synced record is with the applier and not committed yet (`ExtensionHost.syncedExtensionsInFlight`). */
  syncedExtensionsInFlight(): ReadonlySet<string> {
    return this.sync.inFlight()
  }

  /** Chrome's "Clear all" on the extension's errors page. */
  clearErrors(id: string): void {
    const record = this.record(id)
    if (!record) return
    this.console.clear(record.id)
    this.browser.state.commitVolatile()
  }

  // ---------------------------------------------------------------------------
  // Menus and keys (the chrome.* layer answers; nothing without it)
  // ---------------------------------------------------------------------------

  pageContextMenuItems(tabId: string, params: PageContextParams): MenuItemTemplate[] {
    return this.api ? this.api.pageContextMenuItems(tabId, params) : []
  }

  actionContextMenuItems(id: string, win: ZenWindow): MenuItemTemplate[] {
    const record = this.record(id)
    if (!record || !this.loadedById.has(record.id)) return []
    return this.api ? this.api.actionContextMenuItems(record.id, win) : []
  }

  handleKey(input: KeyEventInput, win: ZenWindow): boolean {
    return this.api ? this.api.handleKey(input, win) : false
  }

  private icon(path: string, version: string, manifest: Manifest | null): string | null {
    const key = `${path}\u0000${version}`
    let icon = this.iconCache.get(key)
    if (icon === undefined) {
      icon = iconDataUrl(path, manifest)
      this.iconCache.set(key, icon)
    }
    return icon
  }

  // ---------------------------------------------------------------------------
  // Unpacked folders
  // ---------------------------------------------------------------------------

  async addFromDialog(win: ZenWindow): Promise<void> {
    const result = await dialog.showOpenDialog((win.host as ElectronWindow).win, {
      title: 'Load unpacked extension',
      properties: ['openDirectory'],
      buttonLabel: 'Load extension'
    })
    if (result.canceled || !result.filePaths[0]) return
    await this.add(result.filePaths[0], win)
  }

  async add(path: string, win?: ZenWindow): Promise<void> {
    if (this.registry.extensions.some((e) => e.path === path)) {
      this.browser.toast('This extension is already installed.', 'info', win)
      return
    }
    const manifest = readManifest(path)
    if (!manifest) {
      this.browser.toast('That folder has no manifest.json.', 'error', win)
      return
    }
    const record = newRecord({
      id: idForUnpackedPath(path),
      source: 'unpacked',
      path,
      manifest,
      now: Date.now()
    })
    this.registry.extensions.push(record)
    await this.load(record)
    this.persist()
    const error = this.errors.get(record.id)
    if (error) this.browser.toast(`Could not load extension: ${error}`, 'error', win)
    else this.announceInstalled(record, win)
    this.emit({ type: 'installed', id: record.id })
    this.browser.state.commitVolatile()
  }

  /**
   * Dropped or picked paths: `.crx` and `.zip` packages install like a file pick; a folder with a
   * manifest is confirmed like a store install (a drop is not the explicit intent a dialog is)
   * and then loaded unpacked.
   */
  async installFromDrop(paths: string[], win: ZenWindow): Promise<void> {
    for (const path of paths) {
      const stat = await fs.stat(path).catch(() => null)
      if (stat?.isDirectory()) {
        if (this.registry.extensions.some((e) => e.path === path)) {
          this.browser.toast('This extension is already installed.', 'info', win)
          continue
        }
        const manifest = readManifest(path)
        if (!manifest) {
          this.browser.toast('That folder has no manifest.json.', 'error', win)
          continue
        }
        const accepted = await this.confirmInstall(
          {
            kind: 'install',
            name: manifest.name ?? basename(path) ?? 'Extension',
            icon: iconDataUrl(path, manifest),
            warnings: permissionWarningLines(manifest, warningPlatform()),
            source: 'unpacked'
          },
          win
        )
        if (accepted) await this.add(path, win)
        continue
      }
      const kind = extname(path).toLowerCase()
      if (kind === '.crx' || kind === '.zip') await this.installFromFile(path, win)
      else
        this.browser.toast(
          'Drop a .crx or .zip package, or an unpacked extension folder.',
          'error',
          win
        )
    }
  }

  /** "<name> was added to Zenium" with a Pin action, drawn by the renderer's toast. */
  private announceInstalled(record: ExtensionRecord, win?: ZenWindow): void {
    const payload = {
      id: record.id,
      name: record.name || 'Extension',
      toolbarPinned: record.toolbarPinned
    }
    if (win?.alive) this.browser.emit('extension.installed', payload, win)
    else this.browser.toast(`Added ${payload.name}`, 'info', win)
  }

  // ---------------------------------------------------------------------------
  // Installing packages (store, .crx, .zip)
  // ---------------------------------------------------------------------------

  async installFromFileDialog(win: ZenWindow): Promise<void> {
    const result = await dialog.showOpenDialog((win.host as ElectronWindow).win, {
      title: 'Install extension from file',
      properties: ['openFile'],
      filters: [{ name: 'Extension packages', extensions: ['crx', 'zip'] }],
      buttonLabel: 'Install'
    })
    if (result.canceled || !result.filePaths[0]) return
    await this.installFromFile(result.filePaths[0], win)
  }

  /** Installs a `.crx` (verified; unsigned or tampered packages are refused) or an unsigned `.zip`. */
  async installFromFile(path: string, win?: ZenWindow): Promise<void> {
    const name = basename(path)
    const started = Date.now()
    try {
      const bytes = new Uint8Array(await fs.readFile(path))
      const { pkg, kind } = await packageFromFile(name, bytes, {
        locale: app.getLocale(),
        chromiumVersion: process.versions.chrome
      })
      console.log(
        `[zen] extensions: read ${name} as ${pkg.id} ${pkg.version} (${kind}, ${pkg.files.length} files, ${elapsed(started)})`
      )
      const outcome = await this.installPackage(
        pkg,
        {
          source: kind,
          publisher: pkg.signed ? pkg.publisher : null,
          updateUrl: pkg.manifest.update_url ?? null
        },
        { confirm: true, win }
      )
      this.toastOutcome(outcome, pkg, win)
    } catch (error) {
      const message = (error as Error).message
      console.warn(`[zen] extensions: could not install ${name}:`, message)
      this.browser.toast(`Could not install ${name}: ${message}`, 'error', win)
    }
  }

  /** Installs from the Chrome Web Store or Edge Add-ons by id or listing URL. */
  async installFromStore(ref: string, store: StoreId | null, win?: ZenWindow): Promise<void> {
    const parsed = parseStoreRef(ref)
    if (!parsed) {
      this.browser.toast('Enter an extension id or a store listing URL.', 'error', win)
      return
    }
    const existing = this.record(parsed.id)
    if (existing) {
      this.browser.toast(`${existing.name || 'This extension'} is already installed.`, 'info', win)
      return
    }
    try {
      const { pkg, store: from } = await this.downloadPackage(parsed.id, store ?? parsed.store)
      const outcome = await this.installPackage(
        pkg,
        { source: from, publisher: pkg.publisher, updateUrl: STORE_UPDATE_URLS[from] },
        { confirm: true, win }
      )
      this.toastOutcome(outcome, pkg, win)
    } catch (error) {
      const message = (error as Error).message
      console.warn(`[zen] extensions: could not install ${parsed.id}:`, message)
      this.browser.toast(`Could not install extension: ${message}`, 'error', win)
    }
  }

  async installImported(id: string, store: StoreId): Promise<'installed' | 'present' | 'failed'> {
    if (this.record(id)) return 'present'
    try {
      const { pkg, store: from } = await this.downloadPackage(id, store)
      const outcome = await this.installPackage(
        pkg,
        { source: from, publisher: pkg.publisher, updateUrl: STORE_UPDATE_URLS[from] },
        { confirm: false }
      )
      return outcome.status === 'installed' ? 'installed' : 'failed'
    } catch (error) {
      console.warn(`[zen] extensions: could not import ${id}:`, (error as Error).message)
      return 'failed'
    }
  }

  private async downloadPackage(
    id: string,
    preferred: StoreId | null
  ): Promise<{ pkg: ExtensionPackage; store: StoreId }> {
    const started = Date.now()
    const download = await downloadFromStores(
      electronStoreFetch,
      id,
      preferred,
      process.versions.chrome
    )
    const downloaded = Date.now()
    const pkg = await installFromCrx(download.bytes, {
      expectedId: id,
      locale: app.getLocale(),
      chromiumVersion: process.versions.chrome
    })
    const skipped = download.skipped
      .map((s) => ` (${storeLabel(s.store)}: HTTP ${s.status})`)
      .join('')
    console.log(
      `[zen] extensions: downloaded ${id} ${pkg.version} from ${storeLabel(download.store)}${skipped}: ${download.bytes.length} bytes in ${elapsed(started, downloaded)}, verified ${pkg.publisher} signature and unpacked ${pkg.files.length} files in ${elapsed(downloaded)}`
    )
    return { pkg, store: download.store }
  }

  private toastOutcome(outcome: InstallOutcome, pkg: ExtensionPackage, win?: ZenWindow): void {
    if (outcome.status === 'in-progress')
      this.browser.toast(`${pkg.manifest.name} is already being installed.`, 'info', win)
    else if (outcome.status === 'installed') {
      const error = this.errors.get(outcome.record.id)
      if (error)
        this.browser.toast(
          `Installed ${pkg.manifest.name}, but it could not be loaded: ${error}`,
          'error',
          win
        )
      else this.announceInstalled(outcome.record, win)
    }
  }

  /**
   * The one install path: confirm (unless already approved), write the version directory, swap
   * the registry record, load, prune older versions. A failed load of an update rolls back to the
   * version that was running.
   *
   * `synced` (ID-44): the package came from another device's `extension` record, not from a
   * hand here – no prompt was shown, so the record lands TURNED OFF with `pendingApproval` set
   * and is not loaded; `setEnabled` shows the install prompt before it ever runs. Pinned to the
   * toolbar as the record says (no permission in a pin), the switches' clocks the record's, so
   * the landing hashes as the record once approved and a later flip anywhere merges against the
   * right times. Only a fresh install lands this way: an extension that arrived meanwhile on
   * another path is left as it is (`'in-progress'`). An install made here stamps both clocks
   * with its own time.
   */
  async installPackage(
    pkg: ExtensionPackage,
    meta: InstallMeta,
    options: { confirm: boolean; win?: ZenWindow; synced?: SyncedExtensionData }
  ): Promise<InstallOutcome> {
    if (this.busy.has(pkg.id)) return { status: 'in-progress' }
    this.busy.add(pkg.id)
    try {
      const existing = this.record(pkg.id)
      if (options.synced && existing) return { status: 'in-progress' }
      if (options.confirm) {
        const ok = await this.confirmInstall(
          {
            kind: existing ? 'update' : 'install',
            name: pkg.manifest.name,
            icon: await packageIcon(pkg),
            warnings: permissionWarningLines(pkg.manifest, warningPlatform()),
            source: meta.source
          },
          options.win
        )
        if (!ok) return { status: 'cancelled' }
      }
      const started = Date.now()
      const dir = await writePackage(this.root, pkg)
      console.log(
        `[zen] extensions: wrote ${pkg.id} ${pkg.version} to ${dir} in ${elapsed(started)}`
      )
      const now = Date.now()
      const record = existing
        ? withManifest(existing, pkg.manifest, {
            source: meta.source,
            path: dir,
            publisher: meta.publisher,
            updateUrl: meta.updateUrl,
            updatedAt: now
          })
        : newRecord({
            id: pkg.id,
            source: meta.source,
            path: dir,
            manifest: pkg.manifest,
            now,
            publisher: meta.publisher,
            updateUrl: meta.updateUrl,
            ...(options.synced ? { enabled: false } : {})
          })
      if (options.synced) {
        record.pendingApproval = true
        record.toolbarPinned = options.synced.toolbarPinned
        if (options.synced.enabledAt > 0) record.enabledAt = options.synced.enabledAt
        if (options.synced.toolbarPinnedAt > 0)
          record.toolbarPinnedAt = options.synced.toolbarPinnedAt
        // A landing is nobody's install: what this copy publishes as the install's time is the
        // record's (0 when it carried none), never the landing's own (`syncSources`).
        record.syncedInstalledAt = options.synced.installedAt
      } else if (!existing) {
        record.enabledAt = now
        record.toolbarPinnedAt = now
      }
      if (existing) this.unload(existing)
      this.replace(record)
      if (record.enabled) await this.load(record)
      const error = this.errors.get(record.id)
      if (error && existing && existing.path !== dir) {
        console.warn(
          `[zen] extensions: ${pkg.id} ${pkg.version} failed to load, keeping ${existing.version}:`,
          error
        )
        this.replace(existing)
        await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined)
        if (existing.enabled) await this.load(existing)
        this.persist()
        this.browser.state.commitVolatile()
        throw new Error(error)
      }
      if (existing && isManagedPath(this.root, existing.path) && existing.path !== dir) {
        const pruned = await pruneOldVersions(this.root, record.id, dir).catch(() => [])
        if (pruned.length > 0) console.log(`[zen] extensions: pruned ${pruned.join(', ')}`)
      }
      this.persist()
      this.emit({ type: existing ? 'updated' : 'installed', id: record.id })
      this.browser.state.commitVolatile()
      return { status: 'installed', record }
    } finally {
      this.busy.delete(pkg.id)
    }
  }

  private replace(record: ExtensionRecord): void {
    const index = this.registry.extensions.findIndex((r) => r.id === record.id)
    if (index >= 0) this.registry.extensions[index] = record
    else this.registry.extensions.push(record)
  }

  // ---------------------------------------------------------------------------
  // Management
  // ---------------------------------------------------------------------------

  /** Chrome's "Remove <name>?" question, asked before a page (the store) may uninstall. */
  confirmUninstall(record: ExtensionRecord, win?: ZenWindow): Promise<boolean> {
    return this.browser.platform.dialogs.confirm(
      {
        message: `Remove "${record.name || 'this extension'}"?`,
        okLabel: 'Remove',
        cancelLabel: 'Cancel',
        danger: true
      },
      win
    )
  }

  async remove(id: string): Promise<void> {
    const record = this.record(id) ?? this.registry.extensions.find((r) => r.path === id)
    if (!record) return
    // A synced landing removed before its approval is DECLINED here, not uninstalled everywhere
    // (ID-44; the lead's ruling, round 4): the engine sees the pending record go at this
    // commit and writes no tombstone (`SyncEngine.sources`), and the applier drops any record
    // for it handed over before now, so nothing puts the landing back.
    if (record.pendingApproval && extensionStoreOf(record.source)) this.sync.declined(record.id)
    if (this.popup?.id === record.id) this.closePopup()
    this.unload(record)
    this.registry.extensions = this.registry.extensions.filter((r) => r !== record)
    this.errors.delete(record.id)
    this.withheld.delete(record.id)
    this.console.forget(record.id)
    this.updates.delete(record.id)
    if (record.source === 'unpacked')
      await removeShadow(this.root, record.id).catch(() => undefined)
    else if (isManagedPath(this.root, record.path))
      await removeInstalledFiles(this.root, record.id).catch((error: Error) =>
        console.warn(`[zen] extensions: could not delete ${record.path}:`, error.message)
      )
    this.persist()
    this.emit({ type: 'uninstalled', id: record.id })
    this.browser.state.commitVolatile()
  }

  async setEnabled(id: string, enabled: boolean, win?: ZenWindow): Promise<void> {
    const record = this.record(id)
    if (!record || record.enabled === enabled) return
    await this.switchEnabled(id, enabled, null, win)
  }

  /**
   * The Enabled switch written under a clock (ID-44): the user's flip (`setEnabled`, `at` null)
   * at the time the flip COMPLETES – after the prompts it may raise are answered, never the
   * click's (`flipClock`: a peer's flip landing while the prompt stood open must not outrank
   * the approval the user then gave) – or a synced record's under the record's clock for the
   * switch – the merge (`ExtensionSyncApplier.applyOne`) calls this only when that clock is not
   * older than the one here. An equal value under a later clock takes the clock alone – no load
   * or unload, no registry event – so the two devices' records hash the same afterwards and
   * neither re-publishes the other's state as its own edit.
   */
  private async switchEnabled(
    id: string,
    enabled: boolean,
    at: number | null,
    win?: ZenWindow
  ): Promise<void> {
    const record = this.record(id)
    if (!record) return
    if (record.enabled === enabled) {
      const clock = at ?? Date.now()
      if (record.enabledAt !== undefined && clock <= record.enabledAt) return
      record.enabledAt = clock
      this.persist()
      this.browser.state.commitVolatile()
      return
    }
    const clock = await flipClock(at, async () => {
      if (enabled && record.pendingApproval) {
        // A synced landing (ID-44): the install prompt an install made here would have shown –
        // the extension's name, its icon, every permission warning of its manifest, the store
        // it came from – before it runs for the first time. Declined, it stays off and waiting.
        const manifest = readManifest(record.path)
        const ok = await this.confirmInstall(
          approvalPrompt(
            record,
            permissionWarningLines(manifest ?? {}, warningPlatform()),
            this.icon(record.path, record.version, manifest)
          ),
          win
        )
        if (!ok) return false
        delete record.pendingApproval
      }
      if (enabled && record.pendingWarnings && record.pendingWarnings.length > 0) {
        const ok = await this.confirmInstall(
          {
            kind: 'permissions',
            name: record.name,
            icon: this.icon(record.path, record.version, readManifest(record.path)),
            warnings: record.pendingWarnings,
            source: record.source
          },
          win
        )
        if (!ok) return false
        record.pendingWarnings = null
      }
      return true
    })
    if (clock === null) return
    record.enabled = enabled
    record.enabledAt = clock
    if (enabled) await this.load(record)
    else {
      if (this.popup?.id === record.id) this.closePopup()
      this.unload(record)
    }
    this.persist()
    this.emit({ type: enabled ? 'enabled' : 'disabled', id: record.id })
    this.browser.state.commitVolatile()
  }

  setPinned(id: string, pinned: boolean): void {
    const record = this.record(id)
    if (!record || record.pinned === pinned) return
    record.pinned = pinned
    this.persist()
    this.browser.state.commitVolatile()
  }

  setToolbarPinned(id: string, pinned: boolean): void {
    const record = this.record(id)
    if (!record || record.toolbarPinned === pinned) return
    this.switchToolbarPinned(id, pinned, Date.now())
  }

  /** The toolbar switch written under a clock (ID-44); see `switchEnabled` for the rule. */
  private switchToolbarPinned(id: string, pinned: boolean, at: number): void {
    const record = this.record(id)
    if (!record) return
    if (record.toolbarPinned === pinned) {
      if (record.toolbarPinnedAt !== undefined && at <= record.toolbarPinnedAt) return
    } else record.toolbarPinned = pinned
    record.toolbarPinnedAt = at
    this.persist()
    this.browser.state.commitVolatile()
  }

  /**
   * A peer's record carries a LATER install of this extension than the time this copy publishes
   * (ID-44, round 5; `ExtensionSyncApplier.mergeSwitches`): the extension was installed by hand
   * again somewhere after this copy's time, and every copy travels with the latest such
   * install, so this one publishes the peer's from now on (`syncedInstalledAt`; `syncSources`)
   * – its own `installedAt`, the time shown here, stands. A time not later than the published
   * one moves nothing.
   */
  private adoptInstalledAt(id: string, at: number): void {
    const record = this.record(id)
    if (!record || at <= (record.syncedInstalledAt ?? record.installedAt)) return
    record.syncedInstalledAt = at
    this.persist()
    this.browser.state.commitVolatile()
  }

  // ---------------------------------------------------------------------------
  // The extension records of the other devices (sync, ID-44)
  // ---------------------------------------------------------------------------

  /**
   * The `extension` records the sync engine hands over (`applyRemote`): queued per id behind
   * the startup hold, after the startup loads (`whenAttached`) and the id's own busy work
   * (`busy.whenIdle`), and applied through this service's own paths – `downloadPackage` and
   * `installPackage` (`synced`: a landing turned off, waiting for approval), `switchEnabled`,
   * `switchToolbarPinned` under the record's clocks, `remove` (`ExtensionSyncApplier` says
   * what lands when).
   */
  applySyncedExtensions(changes: readonly SyncedExtensionChange[]): void {
    this.sync.apply(changes)
  }

  /**
   * The removal a peer's tombstone made here (ID-44): what went and which device removed it –
   * "<Name> removed on <device>", "<Name> removed on another device" when the engine could not
   * name it (the lead's words, round 4) – Undo reinstalling from the store: the ordinary
   * `extension.installFromStore`, prompt and all, as the user asked for it back.
   */
  private toastSyncedRemoval(
    record: SyncedExtensionRecord,
    store: StoreId,
    from: string | null
  ): void {
    this.browser.toast(
      syncedRemovalToast(record, from),
      'info',
      undefined,
      { label: 'Undo', command: 'extension.installFromStore', args: { ref: record.id, store } },
      TOAST_UNDO_MS
    )
  }

  /** Chrome applies the file-URL toggle by reloading the extension; so does this. */
  async setAllowFileAccess(id: string, allow: boolean): Promise<void> {
    const record = this.record(id)
    if (!record || record.allowFileAccess === allow) return
    record.allowFileAccess = allow
    this.persist()
    if (record.enabled) {
      if (this.popup?.id === record.id) this.closePopup()
      this.unload(record)
      await this.load(record)
    }
    this.browser.state.commitVolatile()
  }

  setNewTabOverride(id: string, enabled: boolean): void {
    if (setNewTabOverride(this.registry.extensions, id, enabled).length === 0) return
    this.persist()
    this.browser.state.commitVolatile()
  }

  newTabUrl(): string | null {
    for (const record of this.registry.extensions) {
      const url = newTabOverrideUrl(record)
      // A record that failed to load has no page to show; the URL bar is better than an error.
      if (url && this.loadedById.has(record.id)) return url
    }
    return null
  }

  /**
   * The enabled extension whose `chrome_settings_overrides.startup_pages` the boot follows
   * (`ExtensionHost.startupPagesOverride`): from the registry alone, as Chrome reads the
   * preference from `ExtensionPrefs` before the extensions load – the boot opens its windows
   * first (`Browser.start`) – the newest-installed of several (`startupOverrideOf`). The Settings
   * page's indicator (`StartupPagesApi`) reads the same registry through this, so the two name
   * one extension.
   */
  startupPagesOverride(): StartupOverride | null {
    return startupOverrideOf(this.registry.extensions)
  }

  /**
   * Chrome's "Allow in Incognito": lets the extension's request rules and listeners reach the
   * private window's session. The private session loads no extension, so this is the only
   * effect for now.
   */
  setAllowPrivate(id: string, allowed: boolean): void {
    const record = this.record(id)
    if (!record || record.allowPrivate === allowed) return
    record.allowPrivate = allowed
    this.persist()
    this.emit({ type: 'allowPrivate', id: record.id, allowed })
    this.browser.state.commitVolatile()
  }

  /**
   * Chrome's "Allow user scripts": makes `chrome.userScripts` available to the extension's
   * contexts and lets its registered user scripts run. The chrome.* layer hears the event and
   * tells the extension's live contexts; a loaded extension reloads as well, because the
   * managers (Tampermonkey, Violentmonkey) look for the API once, as their worker starts, and
   * register their scripts from that first look.
   */
  setAllowUserScripts(id: string, allowed: boolean): void {
    const record = this.record(id)
    if (!record || record.allowUserScripts === allowed) return
    record.allowUserScripts = allowed
    this.persist()
    this.emit({ type: 'allowUserScripts', id: record.id, allowed })
    this.browser.state.commitVolatile()
    if (this.loadedById.has(record.id)) void this.reload(record.id)
  }

  /** Unload and load again, picking up changes an unpacked folder saw on disk. */
  async reload(id: string): Promise<void> {
    const record = this.record(id)
    if (!record) return
    if (this.popup?.id === record.id) this.closePopup()
    this.unload(record)
    if (record.source === 'unpacked') {
      const manifest = readManifest(record.path)
      if (manifest) this.replace(withManifest(record, manifest))
    }
    this.iconCache.delete(`${record.path}\u0000${record.version}`)
    const current = this.record(id) ?? record
    if (current.enabled) await this.load(current)
    this.persist()
    this.browser.state.commitVolatile()
  }

  openOptions(id: string, win: ZenWindow): void {
    const record = this.record(id)
    if (!record) return
    if (!record.optionsPage) {
      this.browser.toast(`${record.name || 'This extension'} has no options page.`, 'info', win)
      return
    }
    this.browser.tabs.createTab(
      { url: `chrome-extension://${record.id}/${record.optionsPage}`, active: true },
      win
    )
  }

  // ---------------------------------------------------------------------------
  // Updates
  // ---------------------------------------------------------------------------

  private scheduleUpdateChecks(): void {
    const first = setTimeout(() => void this.checkForUpdates(), UPDATE_CHECK_STARTUP_DELAY_MS)
    first.unref?.()
    this.updateTimer = setInterval(() => void this.checkForUpdates(), UPDATE_CHECK_INTERVAL_MS)
    this.updateTimer.unref?.()
  }

  /** Extensions that update: store installs and packages with an `update_url`, unless pinned. */
  private updatable(): ExtensionRecord[] {
    return this.registry.extensions.filter(
      (r) => !r.pinned && r.source !== 'unpacked' && r.updateUrl !== null && isExtensionId(r.id)
    )
  }

  /** Checks every updatable extension and installs what the update servers offer. */
  checkForUpdates(win?: ZenWindow): Promise<void> {
    if (this.checking) return this.checking
    this.checking = this.runUpdateCheck(this.updatable(), win).finally(() => {
      this.checking = null
      this.browser.state.commitVolatile()
    })
    this.browser.state.commitVolatile()
    return this.checking
  }

  updateCheck(): ExtensionUpdateCheck {
    return { lastCheckedAt: this.registry.lastUpdateCheck, checking: this.checking !== null }
  }

  /** Checks (and installs) an update for one extension. */
  async update(id: string, win?: ZenWindow): Promise<void> {
    const record = this.record(id)
    if (!record) return
    if (!this.updatable().includes(record)) {
      this.browser.toast(
        record.pinned
          ? `${record.name} is pinned to version ${record.version}.`
          : `${record.name} has no update source.`,
        'info',
        win
      )
      return
    }
    await this.runUpdateCheck([record], win)
  }

  private async runUpdateCheck(records: ExtensionRecord[], win?: ZenWindow): Promise<void> {
    const interactive = win !== undefined
    const started = Date.now()
    if (records.length === 0) {
      this.registry.lastUpdateCheck = started
      this.persist()
      if (interactive) this.browser.toast('No installed extension can be updated.', 'info', win)
      return
    }
    const results = await checkForUpdates(
      electronStoreFetch,
      records.map((r) => ({
        id: r.id,
        version: r.version,
        updateUrl: r.updateUrl,
        store: storeOf(r.source)
      })),
      { chromiumVersion: process.versions.chrome }
    )
    const checkedAt = Date.now()
    this.registry.lastUpdateCheck = checkedAt
    let installed = 0
    let failed = 0
    for (const record of records) {
      const result = results.get(record.id) ?? { status: 'error' as const, reason: 'no-response' }
      console.log(
        `[zen] extensions: update check ${record.id} ${record.version} (${record.source}): ${describe(result)}`
      )
      if (result.status === 'update-available') {
        this.updates.set(record.id, {
          state: 'updating',
          availableVersion: result.version,
          error: null,
          checkedAt
        })
        this.browser.state.commitVolatile()
        try {
          await this.applyUpdate(record, result)
          installed += 1
          this.updates.set(record.id, {
            state: 'up-to-date',
            availableVersion: null,
            error: null,
            checkedAt
          })
        } catch (error) {
          failed += 1
          const message = (error as Error).message
          console.warn(`[zen] extensions: update of ${record.id} failed:`, message)
          this.updates.set(record.id, {
            state: 'error',
            availableVersion: result.version,
            error: message,
            checkedAt
          })
        }
      } else if (result.status === 'up-to-date') {
        this.updates.set(record.id, {
          state: 'up-to-date',
          availableVersion: null,
          error: null,
          checkedAt
        })
      } else {
        this.updates.set(record.id, {
          state: 'error',
          availableVersion: null,
          error: result.reason,
          checkedAt
        })
      }
    }
    console.log(
      `[zen] extensions: checked ${records.length} extension(s) for updates in ${elapsed(started)}: ${installed} updated, ${failed} failed`
    )
    this.persist()
    this.browser.state.commitVolatile()
    if (interactive) {
      const summary =
        installed > 0
          ? `Updated ${installed} extension${installed === 1 ? '' : 's'}.`
          : failed > 0
            ? 'An extension update failed.'
            : 'All extensions are up to date.'
      this.browser.toast(summary, failed > 0 && installed === 0 ? 'error' : 'info', win)
    }
  }

  /**
   * Downloads and installs an update. Like Chrome, an update that asks for more than the user
   * approved is installed but left disabled until the new permissions are accepted.
   */
  private async applyUpdate(
    record: ExtensionRecord,
    update: Extract<UpdateCheckResult, { status: 'update-available' }>
  ): Promise<void> {
    const started = Date.now()
    const bytes = await downloadUpdate(electronStoreFetch, update)
    const pkg = await installFromCrx(bytes, {
      expectedId: record.id,
      locale: app.getLocale(),
      chromiumVersion: process.versions.chrome
    })
    console.log(
      `[zen] extensions: downloaded update ${record.id} ${record.version} -> ${pkg.version} (${bytes.length} bytes, sha256 ${update.sha256 ? 'verified' : 'not announced'}) in ${elapsed(started)}`
    )
    const before = permissionWarnings(readManifest(record.path) ?? {}, warningPlatform())
    const after = permissionWarnings(pkg.manifest, warningPlatform())
    const added = newWarnings(before, after).map((w) => w.message)
    const outcome = await this.installPackage(
      pkg,
      { source: record.source, publisher: pkg.publisher, updateUrl: record.updateUrl },
      { confirm: false }
    )
    if (outcome.status !== 'installed') throw new Error(`Update ${outcome.status}`)
    if (added.length > 0) {
      console.log(
        `[zen] extensions: ${record.id} ${pkg.version} asks for new permissions; disabled until approved`
      )
      outcome.record.pendingWarnings = added
      outcome.record.enabled = false
      // The switch's clock (ID-44): this disable is a write of this device's, at its time.
      outcome.record.enabledAt = Date.now()
      this.unload(outcome.record)
      this.persist()
      this.emit({ type: 'disabled', id: record.id })
    }
  }

  // ---------------------------------------------------------------------------
  // The store pages (chrome.webstorePrivate)
  // ---------------------------------------------------------------------------

  /**
   * `beginInstallWithManifest3`: prompt with the manifest the page attached and remember the
   * approval, together with the store whose page asked; the page follows up with
   * `completeInstall`, which downloads from that store first.
   */
  async webstoreBeginInstall(
    details: BeginInstallDetails,
    store: StoreId,
    win?: ZenWindow
  ): Promise<WebstoreBeginInstallOutcome> {
    if (this.record(details.id))
      return { result: 'already_installed', message: 'This item is already installed.' }
    if (this.busy.has(details.id))
      return { result: 'install_in_progress', message: 'This item is already being installed.' }
    const manifest = details.manifest ?? {}
    const warnings = permissionWarningLines(manifest, warningPlatform())
    const name =
      details.localizedName ??
      (typeof manifest.name === 'string' ? manifest.name : null) ??
      details.id
    const ok = await this.confirmInstall(
      {
        kind: 'install',
        name,
        icon: await fetchIconDataUrl(details.iconUrl),
        warnings,
        source: store
      },
      win
    )
    if (!ok) return { result: 'user_cancelled', message: USER_CANCELLED_ERROR }
    this.approvals.set(details.id, {
      warnings,
      expires: Date.now() + WEBSTORE_APPROVAL_TTL_MS,
      store
    })
    return { result: '' }
  }

  /** `completeInstall`: download (from the approving page's store first), verify and load. */
  async webstoreCompleteInstall(id: string, win?: ZenWindow): Promise<{ error?: string }> {
    const approval = this.approvals.get(id)
    this.approvals.delete(id)
    if (!approval || approval.expires < Date.now())
      return { error: `${id}${NO_PREVIOUS_BEGIN_INSTALL_ERROR}` }
    if (this.record(id)) return { error: 'This item is already installed.' }
    try {
      const { pkg, store } = await this.downloadPackage(id, approval.store)
      // The page's manifest is what the user approved; a package that asks for more is shown again.
      const actual = permissionWarningLines(pkg.manifest, warningPlatform())
      const increased = actual.some((w) => !approval.warnings.includes(w))
      const outcome = await this.installPackage(
        pkg,
        { source: store, publisher: pkg.publisher, updateUrl: STORE_UPDATE_URLS[store] },
        { confirm: increased, win }
      )
      if (outcome.status === 'cancelled') return { error: USER_CANCELLED_ERROR }
      if (outcome.status === 'in-progress')
        return { error: 'This item is already being installed.' }
      const loadError = this.errors.get(id)
      if (loadError) return { error: loadError }
      if (outcome.status === 'installed') this.announceInstalled(outcome.record, win)
      return {}
    } catch (error) {
      const message = (error as Error).message
      console.warn(`[zen] extensions: store page install of ${id} failed:`, message)
      return { error: message }
    }
  }

  webstoreInstallStatus(id: string): WebstoreInstallStatus {
    return installStatusFor(this.record(id))
  }

  // ---------------------------------------------------------------------------
  // Install prompt
  // ---------------------------------------------------------------------------

  respondPrompt(requestId: string, accept: boolean): void {
    this.prompts.respond(requestId, accept)
  }

  /**
   * A running extension's `permissions.request` (the API layer already found the new permissions
   * warrant a prompt): Chrome's "wants additional permissions" question through the chrome's
   * dialog, the same way as the install prompts. A worker has no window of its own, so the
   * question goes to the window the user is in, as Chrome anchors it to the active browser
   * window; the native box only when no window is open at all.
   */
  confirmPermissionRequest(id: string, warnings: string[], win?: ZenWindow): Promise<boolean> {
    const record = this.record(id)
    const request: PromptRequest = {
      kind: 'request',
      name: record?.name || id,
      icon: record ? this.icon(record.path, record.version, readManifest(record.path)) : null,
      warnings
    }
    const target = win?.alive ? win : mostRecentWindow(this.browser)
    return target ? this.prompts.ask(request, target) : this.nativeConfirm(request, win)
  }

  private async nativeConfirm(request: PromptRequest, win?: ZenWindow): Promise<boolean> {
    const lines = request.warnings.map((w) => `\u2022 ${w}`)
    const message =
      request.kind === 'permissions'
        ? `"${request.name}" needs new permissions`
        : request.kind === 'request'
          ? `"${request.name}" wants additional permissions`
          : request.kind === 'update'
            ? `Update "${request.name}"?`
            : `Add "${request.name}"?`
    const detail =
      lines.length > 0 ? `It can:\n${lines.join('\n')}` : 'It needs no special permissions.'
    const buttons =
      request.kind === 'permissions' || request.kind === 'request'
        ? ['Allow', 'Cancel']
        : request.kind === 'update'
          ? ['Update extension', 'Cancel']
          : ['Add extension', 'Cancel']
    const options: Electron.MessageBoxOptions = {
      type: 'question',
      title: 'Zenium',
      message,
      detail,
      buttons,
      defaultId: 0,
      cancelId: 1,
      noLink: true,
      icon: request.icon ? nativeImage.createFromDataURL(request.icon) : undefined
    }
    const bw = browserWindowOf(win)
    const result = bw
      ? await dialog.showMessageBox(bw, options)
      : await dialog.showMessageBox(options)
    return result.response === 0
  }

  // ---------------------------------------------------------------------------
  // Browser-action popups
  // ---------------------------------------------------------------------------

  openPopup(id: string, anchor: Rect, win: ZenWindow, frame?: PopupFrame): void {
    this.closePopup()
    const record = this.record(id) ?? this.registry.extensions.find((r) => r.path === id)
    const ext = record ? this.loadedById.get(record.id) : undefined
    if (!record || !ext) return
    // `chrome.action.setPopup` overrides the manifest; an empty popup fires `action.onClicked`.
    const popupPath = this.api ? this.api.popupForClick(ext.id, win) : record.popup
    if (!popupPath) return
    const ses = this.sessions.persistent()[0]?.[1]
    if (!ses) return
    const view = new WebContentsView({
      webPreferences: {
        session: ses,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        // The API layer's preload must reach iframes the popup embeds.
        nodeIntegrationInSubFrames: true,
        // Chrome sizes a popup to its document; Chromium reports that as the preferred size.
        enablePreferredSizeMode: true
      }
    })
    view.setBackgroundColor('#00000000')
    const bw = (win.host as ElectronWindow).win
    const contentBounds = bw.getContentBounds()
    if (frame) {
      view.setBorderRadius(frame.radius)
      view.setBounds(roundRect(frame.bounds))
      // The renderer shows the view once its frame has popped in (extension.resizePopup).
      view.setVisible(false)
    } else {
      // No renderer frame (`action.openPopup()`, the `_execute_action` shortcut, the phone
      // sheet): under the anchor, sized by the document once it reports (`framelessPopupBounds`).
      view.setBorderRadius(12)
      view.setBounds(framelessPopupBounds(anchor, POPUP_INITIAL, contentBounds))
    }
    bw.contentView.addChildView(view)
    const wc = view.webContents
    this.popup = { id: record.id, view, wc, win, shown: !frame }
    const report = (width: number, height: number): void => {
      if (this.popup?.view !== view) return
      const size = {
        width: Math.round(Math.max(POPUP_MIN.width, Math.min(POPUP_MAX.width, width))),
        height: Math.round(Math.max(POPUP_MIN.height, Math.min(POPUP_MAX.height, height)))
      }
      if (frame) this.browser.emit('extension.popupSize', { id: record.id, ...size }, win)
      else view.setBounds(framelessPopupBounds(anchor, size, contentBounds))
    }
    // Chromium's preferred size is what Chrome sizes its popups by (the document's minimum width
    // and its height); a document that never reports one is measured once instead, a moment
    // after it is ready. The measurement must not overwrite a real report: `scrollWidth` is
    // only ever the view's own width.
    let preferredSeen = false
    wc.on('preferred-size-changed', (_event, size) => {
      preferredSeen = true
      report(size.width, size.height)
    })
    wc.on('dom-ready', () => {
      wc.focus()
      setTimeout(() => {
        if (preferredSeen || this.popup?.view !== view || wc.isDestroyed()) return
        void wc
          .executeJavaScript(
            '[document.body ? document.body.scrollWidth : 0, Math.min(document.documentElement.scrollHeight, (document.body && document.body.scrollHeight) || 1e9)]',
            true
          )
          .then((size) => {
            if (preferredSeen) return
            const [w, h] = size as [number, number]
            if (Number.isFinite(h) && h > 0) report(Number(w) || POPUP_INITIAL.width, Number(h))
          })
          .catch(() => undefined)
      }, 400)
    })
    // A blur closes a popup the user can see and has clicked away from. While the framed view is
    // still hidden the chrome takes focus on purpose (the layout that hides the page behind the
    // frame's capture focuses it), and the renderer handles clicks outside the frame itself;
    // `resizePopup` hands focus back when it shows the view. A popup focused again by the time
    // the timer fires stays as well.
    wc.on('blur', () =>
      setTimeout(() => {
        const popup = this.popup
        if (!popup || popup.view !== view || !popup.shown) return
        if (wc.isDestroyed() || wc.isFocused()) return
        this.closePopup()
      }, 120)
    )
    // Escape closes the popup; every other key goes through the window's key table as a key of
    // the chrome (`extensionPopupKeys.ts`) – Zenium's shortcuts, extension commands, and the
    // quit chord's hold, which a popup's ⌘Q would otherwise bypass on its way to the menu bar.
    wc.on('before-input-event', (event, input) => {
      const consumed = popupKey(input, {
        close: () => this.closePopup('escape'),
        handle: (key) => win.alive && this.browser.keys.handle(key, null, win)
      })
      if (consumed) event.preventDefault()
    })
    // Chrome gives the popup's `window.open` a real page, so the call's return value is a
    // live window (Secure Shell opens an empty one and sets its location to its connection
    // dialog): the page Chromium made for the call is adopted into a tab of this window, or
    // into a toolbar-only window for a sized open, the way a tab's own `window.open` is
    // (`ElectronTabView`); the popup then closes, as Chrome's does when the new page takes
    // the focus. Without the tab path (no view for the active tab), or for a URL no page may
    // open, the popup's links to sites and extension pages still open as tabs.
    const views = this.browser.platform.views
    wc.setWindowOpenHandler(
      extensionPageOpenHandler({
        views: views instanceof ElectronTabViewHost ? views : undefined,
        windowFor: () => win,
        browser: this.browser,
        opened: () => {
          if (this.popup?.view === view) this.closePopup()
        },
        fellBack: () => this.closePopup()
      })
    )
    // The document closed itself (`window.close()`, as Chrome's popups may): the popup is over
    // for the chrome and for `action.openPopup`, which Chrome refuses while one shows.
    wc.on('destroyed', () => {
      if (this.popup?.view === view) this.closePopup()
    })
    void wc
      .loadURL(`chrome-extension://${ext.id}/${popupPath.replace(/^\/+/, '')}`)
      .catch(() => undefined)
  }

  popupOpen(): boolean {
    return this.popup !== null && liveWebContents(this.popup.wc) !== null
  }

  resizePopup(bounds: Rect, visible: boolean): void {
    const popup = this.popup
    const wc = popup ? liveWebContents(popup.wc) : null
    if (!popup || !wc) return
    popup.view.setBounds(roundRect(bounds))
    popup.view.setVisible(visible)
    popup.shown = visible
    if (visible) wc.focus()
  }

  /** `reason` is `'escape'` for the key the document trapped: the renderer returns focus to the anchor. */
  closePopup(reason?: 'escape'): void {
    if (!this.popup) return
    const { id, view, wc, win } = this.popup
    this.popup = null
    if (win.alive) {
      ;(win.host as ElectronWindow).win.contentView.removeChildView(view)
      this.browser.emit('extension.popupClosed', reason ? { id, reason } : { id }, win)
    }
    liveWebContents(wc)?.close()
  }

  // ---------------------------------------------------------------------------
  // Side panels (hosted by the chrome.* layer; nothing without it)
  // ---------------------------------------------------------------------------

  sidePanel(win: ZenWindow): SidePanelInfo | null {
    return this.api ? this.api.sidePanelInfo(win) : null
  }

  toggleSidePanel(id: string, win: ZenWindow): void {
    const record = this.record(id)
    if (!record || !this.loadedById.has(record.id) || !this.api) return
    this.api.toggleSidePanel(record.id, win)
  }

  closeSidePanel(win: ZenWindow): void {
    this.api?.closeSidePanel(win)
  }

  placeSidePanel(win: ZenWindow, rect: Rect | null): void {
    this.api?.placeSidePanel(win, rect)
  }

  // ---------------------------------------------------------------------------
  // Omnibox keywords (the chrome.* layer's)
  // ---------------------------------------------------------------------------

  async omniboxSuggest(input: string, win: ZenWindow): Promise<Suggestion[] | null> {
    return this.api ? this.api.omniboxSuggest(input, win) : null
  }

  omniboxSubmit(input: string, newTab: boolean, background: boolean, win: ZenWindow): boolean {
    return this.api ? this.api.omniboxSubmit(input, newTab, background, win) : false
  }

  omniboxCancel(win: ZenWindow): void {
    this.api?.omniboxCancel(win)
  }

  omniboxDeleteSuggestion(input: string): void {
    this.api?.omniboxDeleteSuggestion(input)
  }

  // ---------------------------------------------------------------------------
  // Persistence
  // ---------------------------------------------------------------------------

  private emit(event: RegistryEvent): void {
    for (const listener of this.changeListeners) listener(event)
  }

  private persist(): void {
    this.store.write(this.registry)
  }

  flushSync(): void {
    if (this.updateTimer) clearInterval(this.updateTimer)
    this.updateTimer = null
    this.store.flushSync()
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * The ids with an install or update in flight, and a wait for one to finish: the synced
 * records (ID-44) take every path – install, switch, tombstone – only once the id is idle, so a
 * tombstone that arrives during an update lands after it instead of being undone by the
 * update's `replace`.
 */
class BusyIds {
  private readonly ids = new Set<string>()
  private readonly waiters = new Map<string, Array<() => void>>()

  has(id: string): boolean {
    return this.ids.has(id)
  }

  add(id: string): void {
    this.ids.add(id)
  }

  delete(id: string): void {
    this.ids.delete(id)
    const waiting = this.waiters.get(id)
    if (!waiting) return
    this.waiters.delete(id)
    for (const wake of waiting) wake()
  }

  /** Resolves once `id` is not busy – at once when it is not; after the work in flight when it is. */
  async whenIdle(id: string): Promise<void> {
    while (this.ids.has(id)) {
      await new Promise<void>((resolve) => {
        const waiting = this.waiters.get(id)
        if (waiting) waiting.push(resolve)
        else this.waiters.set(id, [resolve])
      })
    }
  }
}

/** The switches' clocks as `ExtensionInfo` carries them (ID-44): each only when the record has one. */
function syncClocks(
  record: Pick<ExtensionRecord, 'enabledAt' | 'toolbarPinnedAt'>
): Pick<ExtensionInfo, 'enabledAt' | 'toolbarPinnedAt'> {
  return {
    ...(record.enabledAt !== undefined ? { enabledAt: record.enabledAt } : {}),
    ...(record.toolbarPinnedAt !== undefined ? { toolbarPinnedAt: record.toolbarPinnedAt } : {})
  }
}

function storeOf(source: ExtensionSource): StoreId | null {
  return source === 'chrome-web-store' || source === 'edge-add-ons' ? source : null
}

function describe(result: UpdateCheckResult): string {
  if (result.status === 'update-available')
    return `${result.version} available (${result.size ?? '?'} bytes, sha256 ${result.sha256 ?? 'none'}) at ${result.codebase}`
  if (result.status === 'up-to-date') return 'up to date'
  return `error (${result.reason})`
}

function elapsed(from: number, to = Date.now()): string {
  return `${to - from} ms`
}

function roundRect(r: Rect): Rect {
  return {
    x: Math.round(r.x),
    y: Math.round(r.y),
    width: Math.round(r.width),
    height: Math.round(r.height)
  }
}

/** The window's content area keeps this much clear around a frameless popup. */
const POPUP_MARGIN = 8
/** How far below its anchor a frameless popup hangs. */
const POPUP_ANCHOR_GAP = 6

/**
 * Where a frameless action popup (no renderer frame: `chrome.action.openPopup()`, the
 * `_execute_action` shortcut, the phone sheet) sits and how large, from the size its document
 * asked for: the width and the height both follow the document, as Chrome sizes a popup to its
 * page, between Chrome's limits (`POPUP_MIN` / `POPUP_MAX`) and inside the window's content
 * area with `POPUP_MARGIN` clear. It hangs `POPUP_ANCHOR_GAP` below the anchor with its right
 * edge on the anchor's, as Chrome hangs a popup off its toolbar button, and moves left as it
 * widens so it stays on screen, never past the left margin. The height is cut at the content
 * area's bottom, as before.
 */
export function framelessPopupBounds(
  anchor: Rect,
  size: { width: number; height: number },
  content: { width: number; height: number }
): Rect {
  const width = Math.round(
    Math.max(
      POPUP_MIN.width,
      Math.min(size.width, POPUP_MAX.width, content.width - 2 * POPUP_MARGIN)
    )
  )
  const y = Math.round(anchor.y + anchor.height + POPUP_ANCHOR_GAP)
  const height = Math.round(
    Math.max(
      POPUP_MIN.height,
      Math.min(size.height, POPUP_MAX.height, content.height - y - POPUP_MARGIN)
    )
  )
  const x = Math.round(
    Math.max(
      POPUP_MARGIN,
      Math.min(anchor.x + anchor.width - width, content.width - width - POPUP_MARGIN)
    )
  )
  return { x, y, width, height }
}

export function warningPlatform(): WarningPlatform {
  switch (process.platform) {
    case 'win32':
      return 'win'
    case 'darwin':
      return 'mac'
    case 'linux':
      return 'linux'
    default:
      return 'other'
  }
}

/**
 * The focused browser window, else the one focused last; undefined when none is open (no window
 * is created). A page window (the task manager) is not one: its chrome draws the page alone, and
 * extensions never see it.
 */
function mostRecentWindow(browser: Browser): ZenWindow | undefined {
  const alive = browser.allWindows().filter(visibleToExtensions)
  return (
    alive.find((w) => w.host.isFocused()) ??
    [...alive].sort((a, b) => b.lastFocusedAt - a.lastFocusedAt)[0]
  )
}

function browserWindowOf(win: ZenWindow | undefined): Electron.BrowserWindow | undefined {
  const host = win?.host as ElectronWindow | undefined
  return host?.alive ? host.win : undefined
}

/**
 * The manifest as declared (`declaredManifestPath`: not the engine's rewritten copy) with its
 * `__MSG_` strings resolved from `_locales` (so a disabled extension still has its name),
 * comments stripped like Chrome does.
 */
export function readManifest(path: string): Manifest | null {
  try {
    const raw = JSON.parse(
      stripJsonComments(readFileSync(declaredManifestPath(path), 'utf8'))
    ) as Manifest & Record<string, unknown>
    if (!raw.default_locale) return raw
    const bundles = localeFallbackChain(null, raw.default_locale).map((locale) => {
      try {
        return JSON.parse(
          readFileSync(join(path, '_locales', locale, 'messages.json'), 'utf8')
        ) as LocaleMessages
      } catch {
        return null
      }
    })
    return localizeManifest(raw, buildMessageCatalog(bundles)).manifest as Manifest
  } catch {
    return null
  }
}

function asRecord(manifest: Manifest): Record<string, unknown> {
  return manifest as unknown as Record<string, unknown>
}

/**
 * The engine's record as the service publishes it (`loaded`, `onLoaded`): the manifest as
 * declared where the engine's copy carries the runtime host grants folded in
 * (`withoutGrantedHosts`), so the API layer's required set and the chrome's permission lines
 * read what the extension asked for. Electron's record itself when nothing was folded.
 */
function publishedExtension(ext: Extension, folded: readonly string[]): Extension {
  if (folded.length === 0) return ext
  const manifest: unknown = ext.manifest
  if (!manifest || typeof manifest !== 'object') return ext
  const declared = withoutGrantedHosts(manifest as Record<string, unknown>, folded)
  return declared === manifest ? ext : { ...ext, manifest: declared }
}

function sameStrings(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((value, i) => value === b[i])
}

function sameStartupPages(a: string[] | null, b: string[] | null): boolean {
  return a === null || b === null ? a === b : sameStrings(a, b)
}

/**
 * The open pages of an extension to bring back after its reload (`applyHostGrants`): the tabs
 * showing one of its own documents – the options page, a page it opened in a tab – each at the
 * URL it shows, in tab order. A discarded tab has no document to lose (it loads its URL when
 * the user comes back to it), and a page of another extension is none of this one's.
 */
export function extensionPagesToReopen(
  tabs: ReadonlyArray<Pick<Tab, 'id' | 'url' | 'discarded'>>,
  extensionId: string
): Array<{ tabId: string; url: string }> {
  const prefix = `chrome-extension://${extensionId}/`
  return tabs
    .filter((tab) => !tab.discarded && tab.url.startsWith(prefix))
    .map((tab) => ({ tabId: tab.id, url: tab.url }))
}

const IMAGE_MIME: Record<string, string> = {
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp'
}

/** The manifest's icon candidates, largest first: the action icon, then the extension icons. */
function iconCandidates(manifest: Manifest): string[] {
  const action = manifest.action ?? manifest.browser_action
  const candidates: Record<string, string> = {}
  if (typeof action?.default_icon === 'string') candidates['0'] = action.default_icon
  else if (action?.default_icon) Object.assign(candidates, action.default_icon)
  if (Object.keys(candidates).length === 0 && manifest.icons)
    Object.assign(candidates, manifest.icons)
  const sizes = Object.keys(candidates)
    .map(Number)
    .filter((n) => Number.isFinite(n))
    .sort((a, b) => a - b)
  const pick = sizes.find((s) => s >= 32) ?? sizes[sizes.length - 1]
  const rel = pick === undefined ? Object.values(candidates)[0] : candidates[String(pick)]
  return rel ? [rel.replace(/^\/+/, '')] : []
}

function iconDataUrl(path: string, manifest: Manifest | null): string | null {
  if (!manifest) return null
  for (const rel of iconCandidates(manifest)) {
    try {
      const file = join(path, rel)
      const mime = IMAGE_MIME[extname(file).toLowerCase()] ?? 'image/png'
      return `data:${mime};base64,${readFileSync(file).toString('base64')}`
    } catch {
      /* try the next candidate */
    }
  }
  return null
}

/** The icon of a package that is not on disk yet, read from its files. */
async function packageIcon(pkg: ExtensionPackage): Promise<string | null> {
  for (const rel of iconCandidates(pkg.manifest as Manifest)) {
    const file = pkg.files.find((f) => f.path === rel)
    if (!file) continue
    try {
      const mime = IMAGE_MIME[extname(rel).toLowerCase()] ?? 'image/png'
      return `data:${mime};base64,${Buffer.from(await file.bytes()).toString('base64')}`
    } catch {
      /* try the next candidate */
    }
  }
  return null
}

/** The store page's icon URL for the prompt; failures just leave the prompt without an icon. */
async function fetchIconDataUrl(url: string | null): Promise<string | null> {
  if (!url || !/^https:/.test(url)) return null
  try {
    const response = await net.fetch(url, { signal: AbortSignal.timeout(ICON_FETCH_TIMEOUT_MS) })
    if (!response.ok) return null
    const mime = response.headers.get('content-type')?.split(';')[0] ?? 'image/png'
    if (!mime.startsWith('image/')) return null
    return `data:${mime};base64,${Buffer.from(await response.arrayBuffer()).toString('base64')}`
  } catch {
    return null
  }
}
