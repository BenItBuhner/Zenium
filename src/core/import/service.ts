import type {
  ImportKind,
  ImportKindOutcome,
  ImportProgress,
  ImportSource
} from '../../shared/types'
import { parseNetscapeHtml, type NetscapeDocument } from '../../shared/netscape'
import { DEFAULT_CONTAINER_ID } from '../../shared/types'
import type { Browser } from '../browser'
import type { ImportDatabase, ImportHost } from '../platform'
import type { ZenWindow } from '../window'
import { parseImport } from '../credentials/csv'
import { chromiumAddresses, dedupeAddresses } from './chromiumAddresses'
import { parseChromiumBookmarks } from './chromiumBookmarks'
import {
  chromiumKeys,
  chromiumLogins,
  windowsChromiumKey,
  type ChromiumKeys
} from './chromiumLogins'
import {
  chromiumCookies,
  chromiumExtensions,
  chromiumSearchEngines,
  firefoxCookies,
  firefoxSearchEngines,
  type ImportedCookies,
  type ImportedSearchEngines
} from './extras'
import { writeSession } from './sessionSink'
import {
  SNSS_ENCRYPTED_VERSION,
  SessionFormatError,
  arcSession,
  chromiumSession,
  decodeSessionJson,
  newestFirefoxStore,
  firefoxSession,
  readEncryptedSnssCommands,
  snssVersion,
  type ImportedSession
} from './sessions'
import { FirefoxLoginsError, deriveFirefoxKey, firefoxLogins } from './firefoxLogins'
import {
  decodeFirefoxBackup,
  firefoxBookmarksFromBackup,
  firefoxBookmarksFromPlaces,
  newestFirefoxBackup
} from './firefoxBookmarks'
import {
  chromiumHistoryVisits,
  dedupeVisits,
  firefoxHistoryVisits,
  safariHistoryVisits
} from './history'
import { historyImportSink } from './historySink'
import {
  CHROMIUM_FILES,
  FIREFOX_FILES,
  IMPORTED_FOLDER_TITLES,
  SAFARI_FILES,
  SHORT_NAMES,
  arcSidebarPath,
  dirName,
  isChromium,
  joinPath,
  sqliteCompanions
} from './locations'
import { parseSafariBookmarks } from './safariBookmarks'
import { FILE_SOURCE_IDS, discoverSources } from './sources'
import {
  dedupeByUrl,
  type ImportedBookmarks,
  type ImportedLogins,
  type ImportedVisits
} from './types'

/** A bookmarks HTML with its favicons inline runs to tens of megabytes; Chrome reads it whole. */
export const MAX_IMPORT_FILE_BYTES = 64 * 1024 * 1024

export const KIND_ORDER: ImportKind[] = [
  'bookmarks',
  'history',
  'passwords',
  'tabs',
  'cookies',
  'searchEngines',
  'extensions',
  'addresses'
]

/** Chrome's importer lock dialog, Zenium's wording: the browser named, the way out stated. */
export function lockedMessage(browserName: string): string {
  return `${browserName} is open. Close ${browserName} and try again.`
}

export function fullDiskAccessMessage(): string {
  return "Zenium needs Full Disk Access to read Safari's data. Allow it in System Settings, Privacy & Security, Full Disk Access, then try again."
}

export const VAULT_LOCKED_MESSAGE =
  'The password vault is locked. Unlock it in Settings, Passwords, then try again.'

/** No vault yet, and no system keyring to protect one: it needs a passphrase first. */
export const VAULT_SETUP_MESSAGE =
  'Passwords need a vault first. Set a vault passphrase in Settings, Passwords, then try again.'

/** A failure the user can act on; `refusal` marks the running-browser lock. */
export class ImportError extends Error {
  constructor(
    message: string,
    readonly refusal = false
  ) {
    super(message)
    this.name = 'ImportError'
  }
}

/** Error codes a file read gets when another process holds the file (or the OS denies the read). */
const LOCK_CODES = new Set([
  'EBUSY',
  'EPERM',
  'EACCES',
  'ELOCK',
  'ETXTBSY',
  'SQLITE_BUSY',
  'SQLITE_LOCKED'
])

function errorCode(error: unknown): string {
  const e = error as { code?: unknown } | null
  return e && typeof e.code === 'string' ? e.code : ''
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function emptyOutcome(): ImportKindOutcome {
  return { imported: 0, duplicates: 0, unreadable: 0, invalid: 0, error: null }
}

/**
 * A Firefox key-store or login-store failure (a wrong primary password, a missing key, a store
 * not in NSS's shape) reads as itself, not as a generic "could not read key4.db"; the copy and
 * lock failures stay for `readFailure`.
 */
function firefoxFailure(error: unknown): unknown {
  return error instanceof FirefoxLoginsError ? new ImportError(error.message) : error
}

/**
 * Chrome's "Import bookmarks and settings" (ID-23): the sources on the machine, one import at
 * a time from a browser profile or a picked file, its progress and result as `UIState.import`.
 * Browser databases are read from a temp copy (the host's `copyToTemp`), never in place; a
 * source browser that refuses the copy or holds its profile lock is reported by name.
 */
export class ImportService {
  private progress: ImportProgress | null = null
  private abort: AbortController | null = null

  constructor(
    private readonly browser: Browser,
    private readonly now: () => number = () => Date.now()
  ) {}

  uiState(): ImportProgress | null {
    return this.progress
  }

  private get host(): ImportHost | undefined {
    return this.browser.platform.importHost
  }

  /** The sources as they are right now (a browser closed since the last call shows closed). */
  sources(): Promise<ImportSource[]> {
    return discoverSources(this.host, {
      os: this.browser.platform.info.os,
      historyWritable: historyImportSink(this.browser.history) !== null,
      passwordsAvailable: this.browser.platform.capabilities.passwords,
      tabsWritable: true,
      extensionsInstallable: typeof this.browser.extensions?.installImported === 'function'
    })
  }

  /** Whether an import is in flight. */
  get running(): boolean {
    return this.progress?.status === 'running'
  }

  /**
   * `options.primaryPassword` is Firefox's primary password when the user typed one ('' is the
   * default no-password). It is handed down the call chain for this run only and never kept on
   * the service, which lives as long as the browser does.
   */
  async run(
    sourceId: string,
    kinds: ImportKind[],
    win?: ZenWindow,
    options: { primaryPassword?: string } = {}
  ): Promise<ImportProgress | null> {
    if (this.running) return this.progress
    const source = (await this.sources()).find((s) => s.id === sourceId)
    if (!source) return null
    const wanted = KIND_ORDER.filter((k) => kinds.includes(k) && source.kinds.includes(k))
    if (wanted.length === 0) return null
    const progress: ImportProgress = {
      source,
      kinds: wanted,
      status: 'running',
      current: null,
      results: {},
      error: null,
      folderId: null,
      startedAt: this.now(),
      finishedAt: null
    }
    this.progress = progress
    const abort = new AbortController()
    this.abort = abort
    this.publish()
    try {
      if (source.browser === 'file') await this.runFile(progress, win)
      else await this.runBrowser(progress, abort.signal, options.primaryPassword ?? '', win)
      progress.status = abort.signal.aborted ? 'cancelled' : progress.error ? 'failed' : 'done'
    } catch (error) {
      progress.status = 'failed'
      progress.error = messageOf(error)
    }
    progress.current = null
    progress.finishedAt = this.now()
    this.abort = null
    this.publish()
    return progress
  }

  /** Stop after the kind in flight; the kinds not reached get no result. */
  cancel(): boolean {
    if (!this.abort || !this.running || this.abort.signal.aborted) return false
    this.abort.abort()
    return true
  }

  dismiss(): void {
    if (this.running) return
    this.progress = null
    this.publish()
  }

  private publish(): void {
    this.browser.state.commitVolatile()
  }

  // ---------------------------------------------------------------------------
  // Keep in sync (`linkedBrowsers.ts`): the same readers, run quietly in the background
  // ---------------------------------------------------------------------------

  /** The source's bookmark tree, read the way an import reads it. */
  async readSourceBookmarks(source: ImportSource): Promise<ImportedBookmarks> {
    return (await this.readBookmarks(source)).result
  }

  /**
   * Bring in the visits newer than `since`; resolves with the newest visit time read (or
   * `since` when none was newer), the cursor for the next run.
   */
  async pullHistory(source: ImportSource, since: number): Promise<number> {
    const outcome = emptyOutcome()
    let newest = since
    await this.importHistory(
      source,
      outcome,
      (visits) => {
        const fresh = visits.filter((v) => v.at > since)
        for (const v of fresh) if (v.at > newest) newest = v.at
        return fresh
      },
      since
    )
    return newest
  }

  /** Bring in new passwords, only while the vault is open (never asks for its passphrase). */
  async pullPasswords(source: ImportSource): Promise<boolean> {
    if (!source.kinds.includes('passwords')) return false
    if (!this.browser.passwords.store.unlocked()) return false
    await this.importPasswords(source, emptyOutcome(), '')
    return true
  }

  /** Whether the source's own data can be read and written by this host (desktop only). */
  get canLink(): boolean {
    return this.host !== undefined
  }

  // ---------------------------------------------------------------------------
  // Browser profiles
  // ---------------------------------------------------------------------------

  private async runBrowser(
    progress: ImportProgress,
    signal: AbortSignal,
    primaryPassword: string,
    win?: ZenWindow
  ): Promise<void> {
    const { source } = progress
    for (const kind of progress.kinds) {
      if (signal.aborted) return
      progress.current = kind
      this.publish()
      const outcome = emptyOutcome()
      progress.results[kind] = outcome
      try {
        if (kind === 'bookmarks') await this.importBookmarks(source, outcome, progress)
        else if (kind === 'history') await this.importHistory(source, outcome)
        else if (kind === 'addresses') await this.importAddresses(source, outcome)
        else if (kind === 'tabs') await this.importTabs(source, outcome, win)
        else if (kind === 'cookies') await this.importCookies(source, outcome)
        else if (kind === 'searchEngines') await this.importSearchEngines(source, outcome, win)
        else if (kind === 'extensions') await this.importExtensions(source, outcome)
        else await this.importPasswords(source, outcome, primaryPassword)
      } catch (error) {
        outcome.error = messageOf(error)
        // A lock refusal stops the run: every other kind would hit the same lock.
        if (error instanceof ImportError && error.refusal) {
          progress.error = error.message
          return
        }
      }
      this.publish()
    }
  }

  private async importBookmarks(
    source: ImportSource,
    outcome: ImportKindOutcome,
    progress: ImportProgress
  ): Promise<void> {
    const read = await this.readBookmarks(source)
    if (read.note) outcome.note = read.note
    outcome.invalid += read.result.skipped
    this.writeBookmarks(read.result, IMPORTED_FOLDER_TITLES[source.browser], outcome, progress)
  }

  private writeBookmarks(
    read: ImportedBookmarks,
    folderTitle: string,
    outcome: ImportKindOutcome,
    progress: ImportProgress
  ): void {
    const deduped = dedupeByUrl(read.items)
    outcome.duplicates += deduped.duplicates
    if (deduped.bookmarks === 0) return
    const doc: NetscapeDocument = { title: folderTitle, items: deduped.items }
    const result = this.browser.bookmarks.importDocument(doc, folderTitle)
    if (!result) return
    outcome.imported += result.bookmarks
    progress.folderId = result.folderId
  }

  private async readBookmarks(
    source: ImportSource
  ): Promise<{ result: ImportedBookmarks; note?: string }> {
    const host = this.requireHost()
    switch (source.family) {
      case 'chromium': {
        const text = await this.readText(source, joinPath(source.path, CHROMIUM_FILES.bookmarks))
        return { result: parseChromiumBookmarks(text, this.now()) }
      }
      case 'firefox': {
        this.refuseIfRunning(source)
        const places = joinPath(source.path, FIREFOX_FILES.places)
        if ((await host.stat(places)) === 'file') {
          try {
            return {
              result: await this.withDatabase(source, places, (db) =>
                firefoxBookmarksFromPlaces(db, this.now())
              )
            }
          } catch (error) {
            if (error instanceof ImportError && error.refusal) throw error
            // Fall through to the backup Firefox writes on its own.
          }
        }
        const dir = joinPath(source.path, FIREFOX_FILES.backups)
        const newest = newestFirefoxBackup(await host.list(dir))
        if (!newest)
          throw new ImportError('Firefox has no readable bookmarks or backups in this profile.')
        const bytes = await host.readBytes(joinPath(dir, newest))
        return {
          result: firefoxBookmarksFromBackup(decodeFirefoxBackup(bytes), this.now()),
          note: `Read from Firefox's bookmark backup ${newest}.`
        }
      }
      case 'safari': {
        const bytes = await this.readBytes(source, joinPath(source.path, SAFARI_FILES.bookmarks))
        return { result: parseSafariBookmarks(bytes) }
      }
      default:
        throw new ImportError('This source has no bookmarks.')
    }
  }

  private async importHistory(
    source: ImportSource,
    outcome: ImportKindOutcome,
    filter?: (visits: ImportedVisits['visits']) => ImportedVisits['visits'],
    since = 0
  ): Promise<void> {
    const sink = historyImportSink(this.browser.history)
    if (!sink)
      throw new ImportError('Browsing history cannot be imported on this version of Zenium.')
    let read: ImportedVisits
    switch (source.family) {
      case 'chromium':
        read = await this.withDatabase(
          source,
          joinPath(source.path, CHROMIUM_FILES.history),
          (db) => chromiumHistoryVisits(db, this.now(), since)
        )
        break
      case 'firefox':
        this.refuseIfRunning(source)
        read = await this.withDatabase(source, joinPath(source.path, FIREFOX_FILES.places), (db) =>
          firefoxHistoryVisits(db, this.now(), since)
        )
        break
      case 'safari':
        read = await this.withDatabase(source, joinPath(source.path, SAFARI_FILES.history), (db) =>
          safariHistoryVisits(db, this.now())
        )
        break
      default:
        throw new ImportError('This source has no browsing history.')
    }
    outcome.invalid += read.skipped
    if (filter) read = { ...read, visits: filter(read.visits) }
    const deduped = dedupeVisits(read.visits)
    outcome.duplicates += deduped.duplicates
    if (deduped.visits.length === 0) return
    const written = await sink.importVisits(deduped.visits, { source: source.browser })
    outcome.imported += written.imported
    outcome.duplicates += written.skipped
  }

  private async importPasswords(
    source: ImportSource,
    outcome: ImportKindOutcome,
    primaryPassword: string
  ): Promise<void> {
    if (source.family === 'firefox') {
      await this.importFirefoxPasswords(source, outcome, primaryPassword)
      return
    }
    const host = this.requireHost()
    if (!isChromium(source.browser))
      throw new ImportError(source.limits.passwords ?? 'This source has no passwords to import.')
    const os = this.browser.platform.info.os
    if (os !== 'linux' && os !== 'darwin' && !(os === 'win32' && host.unprotectData))
      throw new ImportError(source.limits.passwords ?? 'Passwords cannot be read on this system.')
    const { keys, secret } = await this.chromiumKeysFor(source)
    const read: ImportedLogins = { logins: [], unreadable: 0, invalid: 0 }
    let found = false
    for (const file of CHROMIUM_FILES.logins) {
      const path = joinPath(source.path, file)
      if ((await host.stat(path)) !== 'file') continue
      found = true
      const part = await this.withDatabase(source, path, (db) =>
        chromiumLogins(db, keys, this.now())
      )
      read.logins.push(...part.logins)
      read.unreadable += part.unreadable
      read.invalid += part.invalid
    }
    if (!found)
      throw new ImportError(`${source.browserName} has no saved passwords in this profile.`)
    outcome.unreadable += read.unreadable
    outcome.invalid += read.invalid
    if (read.unreadable > 0 && os === 'win32')
      outcome.note = appBoundNote(read.unreadable, 'password', source.browserName)
    else if (read.unreadable > 0 && !secret)
      outcome.note =
        os === 'darwin'
          ? `${read.unreadable} ${plural(read.unreadable, 'password')} could not be opened: the Keychain did not give up ${source.browserName}'s Safe Storage key.`
          : `${read.unreadable} ${plural(read.unreadable, 'password')} could not be opened: they are protected by the system keyring, which could not be read.`
    if (read.logins.length === 0) return
    await this.ensureVaultUnlocked()
    const result = this.browser.passwords.store.importRows(
      read.logins,
      'skip',
      source.browser,
      this.now()
    )
    outcome.imported += result.added + result.replaced
    outcome.duplicates += result.skipped
    outcome.invalid += result.invalid
  }

  /**
   * Firefox's own logins (ID-42): `logins.json` opened with the master key from `key4.db`, which
   * the primary password unwraps (empty by default; the one the user typed, passed down for this
   * run, when the profile has one set). `key4.db` is read from a temp copy like every other
   * profile database; a wrong primary password fails this kind with a message and leaves the rest
   * of the run alone.
   */
  private async importFirefoxPasswords(
    source: ImportSource,
    outcome: ImportKindOutcome,
    primaryPassword: string
  ): Promise<void> {
    // One rule for every Firefox kind: a running Firefox is refused up front. Its key store could
    // be copied out from under it on Linux and macOS, but the copy fails on Windows anyway and a
    // profile mid-write is not one to read.
    this.refuseIfRunning(source)
    const host = this.requireHost()
    const loginsPath = joinPath(source.path, FIREFOX_FILES.logins)
    const keyPath = joinPath(source.path, FIREFOX_FILES.key)
    if ((await host.stat(loginsPath)) !== 'file' || (await host.stat(keyPath)) !== 'file')
      throw new ImportError(`${source.browserName} has no saved passwords in this profile.`)
    const master = await this.withDatabase(source, keyPath, (db) => {
      try {
        return deriveFirefoxKey(db, primaryPassword)
      } catch (error) {
        throw firefoxFailure(error)
      }
    })
    const loginsText = await this.readText(source, loginsPath)
    let read: ImportedLogins
    try {
      read = firefoxLogins(loginsText, master, this.now())
    } catch (error) {
      throw firefoxFailure(error)
    }
    outcome.unreadable += read.unreadable
    outcome.invalid += read.invalid
    if (read.logins.length === 0) return
    await this.ensureVaultUnlocked()
    const result = this.browser.passwords.store.importRows(
      read.logins,
      'skip',
      source.browser,
      this.now()
    )
    outcome.imported += result.added + result.replaced
    outcome.duplicates += result.skipped
    outcome.invalid += result.invalid
  }

  /**
   * The saved addresses of a Chromium profile's `Web Data` (ID-57), into the vault the way the
   * passwords go: the database is read from a temp copy, the vault must be unlocked, each row
   * becomes one `addAddress` (with its clipping), and a row already in the vault or seen earlier
   * in the run is counted as a duplicate, not written. `Web Data` needs no key – addresses are
   * stored in the clear on every OS – so nothing here is per-OS. Only Chromium sources offer the
   * kind (`sources.ts`); a `Web Data` gone since discovery, or one whose tables the reader does
   * not know, fails the kind through `readFailure`'s wording.
   */
  private async importAddresses(source: ImportSource, outcome: ImportKindOutcome): Promise<void> {
    const read = await this.withDatabase(
      source,
      joinPath(source.path, CHROMIUM_FILES.addresses),
      (db) => chromiumAddresses(db)
    )
    outcome.invalid += read.invalid
    if (read.addresses.length === 0) return
    await this.ensureVaultUnlocked()
    const store = this.browser.passwords.store
    const deduped = dedupeAddresses(store.listAddresses(), read.addresses)
    outcome.duplicates += deduped.duplicates
    for (const address of deduped.addresses) store.addAddress(address, this.now())
    outcome.imported += deduped.addresses.length
  }

  /**
   * The keys a Chromium profile's sealed values open with on this OS: the keyring secret on
   * Linux and macOS, `Local State`'s DPAPI-sealed AES key on Windows (beside the profile, or the
   * profile's own for Opera, whose data directory is its one profile).
   */
  private async chromiumKeysFor(
    source: ImportSource
  ): Promise<{ keys: ChromiumKeys; secret: string | null }> {
    const host = this.requireHost()
    const os = this.browser.platform.info.os
    if (!isChromium(source.browser)) return { keys: { v10: null, v11: null }, secret: null }
    if (os === 'win32') {
      const unprotect = host.unprotectData?.bind(host) ?? null
      let localState: string | null = null
      for (const dir of [dirName(source.path), source.path]) {
        localState = await host.readText(joinPath(dir, 'Local State')).catch(() => null)
        if (localState) break
      }
      const gcm = await windowsChromiumKey(localState, unprotect)
      return { keys: { v10: null, v11: null, gcm, dpapi: unprotect }, secret: null }
    }
    const secret = await host.safeStorageSecret(source.browser).catch(() => null)
    return { keys: await chromiumKeys(os, secret), secret }
  }

  /**
   * Open tabs (and Zen's and Arc's spaces, pinned tabs, folders, essentials) as Zenium spaces,
   * every tab asleep until opened. Read from the browser's own session files, never written.
   */
  private async importTabs(
    source: ImportSource,
    outcome: ImportKindOutcome,
    win?: ZenWindow
  ): Promise<void> {
    const session = await this.readSession(source)
    outcome.invalid += session.skipped
    if (session.spaces.length === 0 && session.essentials.length === 0)
      throw new ImportError(`${source.browserName} has no open tabs to bring over.`)
    const written = writeSession(this.browser, session, win)
    outcome.imported += written.imported
    outcome.duplicates += written.duplicates
  }

  private async readSession(source: ImportSource): Promise<ImportedSession> {
    const host = this.requireHost()
    const name = SHORT_NAMES[source.browser]
    try {
      if (source.browser === 'arc') {
        const text = await this.readText(source, arcSidebarPath(dirName(source.path)))
        return arcSession(JSON.parse(text))
      }
      if (source.family === 'chromium') {
        // The newest log of either directory; a sealed one needs the profile's keys, and the
        // plain one is the way round when they will not open it.
        const logs: Array<{ path: string; stamp: string; sealed: boolean }> = []
        for (const [dirName_, sealed] of [
          [CHROMIUM_FILES.encryptedSessions, true],
          [CHROMIUM_FILES.sessions, false]
        ] as const) {
          const dir = joinPath(source.path, dirName_)
          for (const name of await host.list(dir))
            if (/^Session_\d+$/.test(name))
              logs.push({
                path: joinPath(dir, name),
                stamp: name.slice(8).padStart(20, '0'),
                sealed
              })
        }
        logs.sort((a, b) =>
          a.stamp === b.stamp ? Number(a.sealed) - Number(b.sealed) : a.stamp < b.stamp ? 1 : -1
        )
        for (const name of CHROMIUM_FILES.legacySessions)
          logs.push({ path: joinPath(source.path, name), stamp: '', sealed: false })
        let lastError: unknown = null
        for (const log of logs) {
          if ((await host.stat(log.path)) !== 'file') continue
          const bytes = await this.readBytes(source, log.path)
          try {
            if (snssVersion(bytes) === SNSS_ENCRYPTED_VERSION) {
              const { keys } = await this.chromiumKeysFor(source)
              return chromiumSession(await readEncryptedSnssCommands(bytes, keys), name)
            }
            return chromiumSession(bytes, name)
          } catch (error) {
            if (!(error instanceof SessionFormatError)) throw error
            lastError = error
          }
        }
        if (lastError) throw lastError
        throw new ImportError(`${source.browserName} has no saved session in this profile.`)
      }
      if (source.family === 'firefox') {
        let zen: unknown
        for (const file of FIREFOX_FILES.zenSessions) {
          const path = joinPath(source.path, file)
          if ((await host.stat(path)) !== 'file') continue
          zen = decodeSessionJson(await this.readBytes(source, path))
          break
        }
        // The clean-exit file is stale while the browser runs or after it crashed or was killed;
        // the recovery copies are then the live ones, so the newest written wins.
        const stores: unknown[] = []
        let unreadable: unknown = null
        for (const file of FIREFOX_FILES.sessions) {
          const path = joinPath(source.path, file)
          if ((await host.stat(path)) !== 'file') continue
          try {
            stores.push(decodeSessionJson(await this.readBytes(source, path)))
          } catch (error) {
            unreadable = error
          }
        }
        if (stores.length === 0 && unreadable) throw unreadable
        const store = newestFirefoxStore(stores)
        if (store === null && zen === undefined)
          throw new ImportError(`${source.browserName} has no saved session in this profile.`)
        return firefoxSession(store, name, zen)
      }
    } catch (error) {
      if (error instanceof SessionFormatError || error instanceof SyntaxError)
        throw new ImportError(
          `${source.browserName}'s open tabs could not be read: ${error.message}`
        )
      throw error
    }
    throw new ImportError('This source has no open tabs.')
  }

  /** The profile's cookies into the default container's jar, so its sites stay signed in. */
  private async importCookies(source: ImportSource, outcome: ImportKindOutcome): Promise<void> {
    const host = this.requireHost()
    if (!host.setCookies) throw new ImportError('Cookies cannot be imported on this device.')
    let read: ImportedCookies
    if (source.family === 'firefox') {
      read = await this.withDatabase(source, joinPath(source.path, FIREFOX_FILES.cookies), (db) =>
        firefoxCookies(db, this.now())
      )
    } else {
      const { keys } = await this.chromiumKeysFor(source)
      let path: string | null = null
      for (const file of CHROMIUM_FILES.cookies) {
        const candidate = joinPath(source.path, file)
        if ((await host.stat(candidate)) === 'file') {
          path = candidate
          break
        }
      }
      if (!path) throw new ImportError(`${source.browserName} has no cookies in this profile.`)
      read = await this.withDatabase(source, path, (db) => chromiumCookies(db, keys, this.now()))
    }
    outcome.unreadable += read.unreadable
    outcome.invalid += read.invalid
    if (read.unreadable > 0 && this.browser.platform.info.os === 'win32')
      outcome.note = appBoundNote(read.unreadable, 'cookie', source.browserName)
    if (read.cookies.length === 0) return
    const written = await host.setCookies(DEFAULT_CONTAINER_ID, read.cookies)
    outcome.imported += written
    outcome.invalid += read.cookies.length - written
  }

  /** The search engines the user added there, as Zenium's own engines (already-known ones skipped). */
  private async importSearchEngines(
    source: ImportSource,
    outcome: ImportKindOutcome,
    win?: ZenWindow
  ): Promise<void> {
    let read: ImportedSearchEngines
    if (source.family === 'firefox') {
      const bytes = await this.readBytes(source, joinPath(source.path, FIREFOX_FILES.search))
      try {
        read = firefoxSearchEngines(bytes)
      } catch (error) {
        throw new ImportError(
          `${source.browserName}'s search engines could not be read: ${messageOf(error)}`
        )
      }
    } else {
      read = await this.withDatabase(
        source,
        joinPath(source.path, CHROMIUM_FILES.searchEngines),
        (db) => chromiumSearchEngines(db)
      )
    }
    outcome.invalid += read.skipped
    const target = win ?? this.browser.focusedWindow()
    const known = (): { urls: Set<string>; names: Set<string> } => ({
      urls: new Set(this.browser.state.searchEngines.map((e) => e.searchUrl.toLowerCase())),
      names: new Set(this.browser.state.searchEngines.map((e) => e.name.toLowerCase()))
    })
    for (const engine of read.engines) {
      const { urls, names } = known()
      if (urls.has(engine.url.toLowerCase()) || names.has(engine.name.toLowerCase())) {
        outcome.duplicates += 1
        continue
      }
      try {
        this.browser.searchEngines.add(engine.name, engine.url, target, engine.keyword)
        outcome.imported += 1
      } catch {
        // The shortcut is another engine's here: keep the engine, with a shortcut of its own.
        try {
          this.browser.searchEngines.add(engine.name, engine.url, target)
          outcome.imported += 1
        } catch {
          outcome.invalid += 1
        }
      }
    }
  }

  /** The profile's store extensions, installed again from their store, one after another. */
  private async importExtensions(source: ImportSource, outcome: ImportKindOutcome): Promise<void> {
    const install = this.browser.extensions?.installImported?.bind(this.browser.extensions)
    if (!install) throw new ImportError('Extensions cannot be installed on this device.')
    const host = this.requireHost()
    const texts = await Promise.all(
      CHROMIUM_FILES.preferences.map((f) =>
        host.readText(joinPath(source.path, f)).catch(() => null)
      )
    )
    const read = chromiumExtensions(...texts)
    outcome.invalid += read.skipped
    const failed: string[] = []
    for (const extension of read.extensions) {
      const result = await install(extension.id, extension.store)
      if (result === 'installed') outcome.imported += 1
      else if (result === 'present') outcome.duplicates += 1
      else {
        outcome.unreadable += 1
        failed.push(extension.name)
      }
    }
    if (failed.length)
      outcome.note = `Could not install ${failed.slice(0, 3).join(', ')}${failed.length > 3 ? ` and ${failed.length - 3} more` : ''}. They may have left the store; try them from Settings, Extensions.`
  }

  private async ensureVaultUnlocked(): Promise<void> {
    const passwords = this.browser.passwords
    if (passwords.store.unlocked()) return
    const gate = await passwords.unlock()
    if (gate.status === 'setup-passphrase') throw new ImportError(VAULT_SETUP_MESSAGE)
    if (gate.status !== 'ok' || !passwords.store.unlocked())
      throw new ImportError(VAULT_LOCKED_MESSAGE)
  }

  // ---------------------------------------------------------------------------
  // Reading a profile: the lock, the copy, the failures
  // ---------------------------------------------------------------------------

  private requireHost(): ImportHost {
    const host = this.host
    if (!host) throw new ImportError('This device cannot read other browsers’ profiles.')
    return host
  }

  /** Firefox's databases are held exclusively while Firefox runs: refuse up front, as Chrome does. */
  private refuseIfRunning(source: ImportSource): void {
    if (source.family === 'firefox' && source.running)
      throw new ImportError(lockedMessage(source.browserName), true)
  }

  private async readText(source: ImportSource, path: string): Promise<string> {
    try {
      return await this.requireHost().readText(path)
    } catch (error) {
      throw this.readFailure(source, path, error)
    }
  }

  private async readBytes(source: ImportSource, path: string): Promise<Uint8Array> {
    try {
      return await this.requireHost().readBytes(path)
    } catch (error) {
      throw this.readFailure(source, path, error)
    }
  }

  /**
   * Copy the database with its `-wal` / `-shm` / `-journal` companions into a temp dir, open the
   * copy read-only, run `read`, and clean up whatever happened. A copy the source browser refuses
   * (Windows' exclusive share) becomes the lock refusal.
   */
  private async withDatabase<T>(
    source: ImportSource,
    path: string,
    read: (db: ImportDatabase) => T | Promise<T>
  ): Promise<T> {
    const host = this.requireHost()
    let dir: string | null = null
    try {
      const copy = await host.copyToTemp(sqliteCompanions(path))
      dir = copy.dir
      const main = copy.copies[0]
      if (!main)
        throw new ImportError(`${source.browserName} has no ${fileLabel(path)} in this profile.`)
      const db = await host.openSqlite(main)
      try {
        return await read(db)
      } finally {
        db.close()
      }
    } catch (error) {
      throw this.readFailure(source, path, error)
    } finally {
      if (dir) await host.removeTemp(dir).catch(() => undefined)
    }
  }

  private readFailure(source: ImportSource, path: string, error: unknown): ImportError {
    if (error instanceof ImportError) return error
    const code = errorCode(error)
    if (source.browser === 'safari' && (code === 'EPERM' || code === 'EACCES'))
      return new ImportError(fullDiskAccessMessage())
    if (source.running || LOCK_CODES.has(code) || /locked|busy/i.test(messageOf(error)))
      return new ImportError(lockedMessage(source.browserName), true)
    return new ImportError(
      `Could not read ${source.browserName}'s ${fileLabel(path)}: ${messageOf(error)}`
    )
  }

  // ---------------------------------------------------------------------------
  // Files (every host)
  // ---------------------------------------------------------------------------

  private async runFile(progress: ImportProgress, win?: ZenWindow): Promise<void> {
    const { source } = progress
    const kind = progress.kinds[0]
    progress.current = kind
    this.publish()
    const outcome = emptyOutcome()
    const isBookmarks = source.id === FILE_SOURCE_IDS.bookmarks
    const files = await this.browser.platform.dialogs.pickTextFiles(
      isBookmarks
        ? {
            title: 'Import bookmarks',
            extensions: ['html', 'htm'],
            maxBytes: MAX_IMPORT_FILE_BYTES
          }
        : {
            title: 'Import passwords from CSV',
            extensions: ['csv', 'txt'],
            maxBytes: MAX_IMPORT_FILE_BYTES
          },
      win
    )
    // The picker took the chrome's focus; see `Browser.importBookmarks`.
    win?.focusChrome()
    if (files.length === 0) {
      this.abort?.abort()
      return
    }
    progress.results[kind] = outcome
    try {
      if (isBookmarks) {
        let any = false
        for (const file of files) {
          const doc = parseNetscapeHtml(file.text)
          if (doc.items.length === 0) continue
          any = true
          this.writeBookmarks(
            { items: doc.items, skipped: 0 },
            IMPORTED_FOLDER_TITLES.file,
            outcome,
            progress
          )
        }
        if (!any) throw new ImportError('No bookmarks were found in that file.')
      } else {
        let recognised = false
        const rows: ReturnType<typeof parseImport>['rows'] = []
        let format: string | null = null
        for (const file of files) {
          const parsed = parseImport(file.text)
          if (parsed.format === null) {
            outcome.invalid += Math.max(1, parsed.invalid)
            continue
          }
          recognised = true
          format ??= parsed.format
          outcome.invalid += parsed.invalid
          rows.push(...parsed.rows)
        }
        if (!recognised) throw new ImportError('That file does not look like a password export.')
        if (rows.length) {
          await this.ensureVaultUnlocked()
          const result = this.browser.passwords.store.importRows(rows, 'skip', format, this.now())
          outcome.imported += result.added + result.replaced
          outcome.duplicates += result.skipped
          outcome.invalid += result.invalid
        }
      }
    } catch (error) {
      outcome.error = messageOf(error)
    }
  }
}

function fileLabel(path: string): string {
  return path.split(/[\\/]/).pop() ?? path
}

/**
 * Chrome 127+ on Windows seals new passwords and cookies "app-bound" (`v20`), through a service
 * only Chrome itself may call. Those stay behind; the way round is the browser's own export.
 */
function appBoundNote(n: number, word: string, browserName: string): string {
  const things = `${n} ${plural(n, word)}`
  return word === 'password'
    ? `${things} could not be opened: ${browserName} locks newer passwords to itself. Export them from ${browserName} (Passwords, then Export passwords) and import the CSV file here.`
    : `${things} could not be opened: ${browserName} locks newer cookies to itself. Sign in to those sites again in Zenium.`
}

function plural(n: number, word: string): string {
  return n === 1 ? word : `${word}s`
}
