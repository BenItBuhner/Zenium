// Test fixtures: the core itself never touches Node's file or database APIs.
// eslint-disable-next-line no-restricted-imports
import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import type {
  AddressEntry,
  AddressInput,
  HostCapabilities,
  ImportProgress
} from '../../../shared/types'
import { BOOKMARKS_BAR_ID } from '../../../shared/bookmarks'
import type { Browser } from '../../browser'
import type { PickedTextFile, StoreIO } from '../../platform'
import { BookmarkService } from '../../bookmarks'
import type { ImportRow } from '../../credentials/store'
import { BrowserState } from '../../state'
import { LINUX_ITERATIONS, V10_SECRET } from '../chromiumLogins'
import { PRIMARY_PASSWORD_NEEDED } from '../firefoxLogins'
import type { HistoryImportSink } from '../historySink'
import {
  ImportService,
  fullDiskAccessMessage,
  lockedMessage,
  VAULT_LOCKED_MESSAGE,
  VAULT_SETUP_MESSAGE
} from '../service'
import { FILE_SOURCE_IDS } from '../sources'
import type { ImportedVisit } from '../types'
import { firefoxLoginsJson, firefoxVault, type FirefoxVault } from './firefoxFixtures'
import {
  FakeImportHost,
  chromiumHistorySchema,
  chromiumLoginsSchema,
  chromiumWebDataSchema,
  firefoxPlacesSchema,
  insertChromiumAddresses,
  mozlz4Encode,
  sealChromiumPassword,
  type ChromiumAddressShape
} from './helpers'

const fixture = (name: string): Buffer =>
  readFileSync(new URL(`./fixtures/${name}`, import.meta.url))

const NOW = Date.UTC(2026, 8, 20)
const WEBKIT_OFFSET_US = 11_644_473_600_000_000
const webkit = (ms: number): number => ms * 1000 + WEBKIT_OFFSET_US
const T0 = Date.UTC(2024, 0, 17, 21, 20)
const CHROME = '/home/b/.config/google-chrome'
const CHROME_DEFAULT = `${CHROME}/Default`
const FIREFOX_ROOT = '/home/b/.mozilla/firefox'
const FIREFOX_PROFILE = `${FIREFOX_ROOT}/abcd.default-release`

interface Harness {
  service: ImportService
  host: FakeImportHost
  bookmarks: BookmarkService
  commits: ReturnType<typeof vi.fn>
  history: { sink: HistoryImportSink | null; written: ImportedVisit[] }
  vault: {
    unlocked: boolean
    rows: ImportRow[]
    addresses: AddressEntry[]
    unlockAnswer: 'ok' | 'denied' | 'setup-passphrase'
  }
  files: PickedTextFile[]
  pickOptions: unknown[]
}

function harness(
  options: { os?: 'linux' | 'darwin' | 'win32'; host?: boolean; historyApi?: boolean } = {}
): Harness {
  const io: StoreIO = {
    readSync: () => null,
    write: async () => undefined,
    writeSync: () => undefined
  }
  const state = new BrowserState(io, options.os ?? 'linux', {} as HostCapabilities, '0.0')
  state.load()
  const commits = vi.fn()
  state.commitVolatile = commits
  const bookmarks = new BookmarkService(state)
  const host = new FakeImportHost('/home/b')
  const history: Harness['history'] = { sink: null, written: [] }
  if (options.historyApi !== false) {
    history.sink = {
      importVisits: (visits) => {
        history.written.push(...visits)
        return { imported: visits.length - 1, skipped: 1 }
      }
    }
  }
  const vault: Harness['vault'] = { unlocked: true, rows: [], addresses: [], unlockAnswer: 'ok' }
  const files: PickedTextFile[] = []
  const pickOptions: unknown[] = []
  const browser = {
    platform: {
      info: { os: options.os ?? 'linux', version: '0' },
      capabilities: { passwords: true },
      importHost: options.host === false ? undefined : host,
      dialogs: {
        pickTextFiles: async (opts: unknown) => {
          pickOptions.push(opts)
          return files
        }
      }
    },
    state,
    history: history.sink ?? { visit: () => undefined },
    bookmarks,
    passwords: {
      store: {
        unlocked: () => vault.unlocked,
        importRows: (rows: ImportRow[]) => {
          vault.rows.push(...rows)
          return {
            format: 'chrome',
            total: rows.length,
            added: rows.length,
            replaced: 0,
            skipped: 0,
            invalid: 0
          }
        },
        listAddresses: () => [...vault.addresses],
        addAddress: (input: AddressInput, now: number) => {
          const entry: AddressEntry = {
            id: `address-${vault.addresses.length + 1}`,
            ...input,
            createdAt: now,
            updatedAt: now,
            lastUsedAt: null
          }
          vault.addresses.push(entry)
          return entry
        }
      },
      unlock: async () => {
        if (vault.unlockAnswer === 'ok') vault.unlocked = true
        return { status: vault.unlockAnswer }
      }
    }
  }
  const service = new ImportService(browser as unknown as Browser, () => NOW)
  return { service, host, bookmarks, commits, history, vault, files, pickOptions }
}

/** The two addresses `seedChrome` gives Chrome's `Web Data`, as the vault takes them. */
const CHROME_ADDRESSES: AddressInput[] = [
  {
    country: 'US',
    name: 'Bennett Buhner',
    organization: 'Zenium',
    streetAddress: '1 Infinite Loop',
    locality: 'Cupertino',
    region: 'CA',
    postalCode: '95014',
    sortingCode: '',
    phone: '+1 408-555-0100',
    email: 'bennett@example.com'
  },
  {
    country: 'GB',
    name: 'Ada Lovelace',
    organization: '',
    streetAddress: '12 St James’s Square',
    locality: 'London',
    region: '',
    postalCode: 'SW1Y 4LB',
    sortingCode: '',
    phone: '',
    email: ''
  }
]

async function seedChrome(
  host: FakeImportHost,
  options: { running?: boolean; addresses?: ChromiumAddressShape | 'unknown' | false } = {}
): Promise<void> {
  host.file(
    `${CHROME}/Local State`,
    JSON.stringify({ profile: { info_cache: { Default: { name: 'Person 1' } } } })
  )
  host.file(`${CHROME_DEFAULT}/Bookmarks`, fixture('chrome-bookmarks.json').toString())
  host.sqlite(`${CHROME_DEFAULT}/History`, (db) => {
    chromiumHistorySchema(db)
    db.prepare('INSERT INTO urls(id, url, title, last_visit_time) VALUES (?, ?, ?, ?)').run(
      1,
      'https://zenium.app/',
      'Zenium',
      webkit(T0)
    )
    db.prepare('INSERT INTO urls(id, url, title, last_visit_time) VALUES (?, ?, ?, ?)').run(
      2,
      'https://example.org/',
      'Example',
      webkit(T0)
    )
    const visit = db.prepare(
      'INSERT INTO visits(id, url, visit_time, transition) VALUES (?, ?, ?, ?)'
    )
    visit.run(1, 1, webkit(T0), 0x30000001)
    visit.run(2, 2, webkit(T0 + 1000), 0)
    visit.run(3, 2, webkit(T0 + 1000), 0)
  })
  host.file(`${CHROME_DEFAULT}/History-journal`, 'journal')
  const v10 = await sealChromiumPassword('v10', V10_SECRET, LINUX_ITERATIONS, 'peanut-butter')
  const v11 = await sealChromiumPassword('v11', 'keyring-secret', LINUX_ITERATIONS, 'kept')
  host.sqlite(`${CHROME_DEFAULT}/Login Data`, (db) => {
    chromiumLoginsSchema(db)
    const insert = db.prepare(
      'INSERT INTO logins(origin_url, username_value, password_value, signon_realm, date_created, blacklisted_by_user, scheme) VALUES (?, ?, ?, ?, ?, ?, ?)'
    )
    insert.run(
      'https://accounts.example.com/',
      'bennett',
      v10,
      'https://accounts.example.com/',
      webkit(T0),
      0,
      0
    )
    insert.run('https://mail.example.org/', 'b', v11, 'https://mail.example.org/', webkit(T0), 0, 0)
  })
  const addresses = options.addresses ?? 'unified'
  if (addresses !== false)
    host.sqlite(`${CHROME_DEFAULT}/Web Data`, (db) => {
      if (addresses === 'unknown') {
        db.exec(
          'CREATE TABLE autofill(name VARCHAR, value VARCHAR); CREATE TABLE addresses_v2(guid VARCHAR)'
        )
        return
      }
      chromiumWebDataSchema(db, addresses)
      insertChromiumAddresses(db, addresses, [
        {
          guid: '0b1c2d3e-0000-4000-8000-000000000001',
          recordType: 0,
          fields: {
            NAME_FULL: 'Bennett Buhner',
            COMPANY_NAME: 'Zenium',
            ADDRESS_HOME_STREET_ADDRESS: '1 Infinite Loop',
            ADDRESS_HOME_CITY: 'Cupertino',
            ADDRESS_HOME_STATE: 'CA',
            ADDRESS_HOME_ZIP: '95014',
            ADDRESS_HOME_COUNTRY: 'US',
            PHONE_HOME_WHOLE_NUMBER: '+1 408-555-0100',
            EMAIL_ADDRESS: 'bennett@example.com'
          }
        },
        // The same place again, as a second record with a company added: one address.
        {
          guid: '0b1c2d3e-0000-4000-8000-000000000002',
          recordType: 0,
          fields: {
            NAME_FULL: 'bennett buhner',
            COMPANY_NAME: 'Zenium Ltd',
            ADDRESS_HOME_STREET_ADDRESS: '1 Infinite Loop',
            ADDRESS_HOME_CITY: 'Cupertino',
            ADDRESS_HOME_ZIP: '95014',
            ADDRESS_HOME_COUNTRY: 'US'
          }
        },
        // The account's (kAccount): kept apart from the profile's own in the split shapes.
        {
          guid: '0b1c2d3e-0000-4000-8000-000000000003',
          recordType: 1,
          fields: {
            NAME_FIRST: 'Ada',
            NAME_LAST: 'Lovelace',
            ADDRESS_HOME_STREET_ADDRESS: '12 St James’s Square',
            ADDRESS_HOME_CITY: 'London',
            ADDRESS_HOME_ZIP: 'SW1Y 4LB',
            ADDRESS_HOME_COUNTRY: 'GB'
          }
        }
      ])
    })
  host.file(`${CHROME_DEFAULT}/Web Data-journal`, 'journal')
  if (options.running) host.symlink(`${CHROME}/SingletonLock`)
}

function seedFirefox(
  host: FakeImportHost,
  options: { running?: boolean; places?: boolean } = {}
): void {
  host.file(
    `${FIREFOX_ROOT}/profiles.ini`,
    `[Profile0]\nName=default-release\nIsRelative=1\nPath=abcd.default-release\nDefault=1\n`
  )
  if (options.places !== false)
    host.sqlite(`${FIREFOX_PROFILE}/places.sqlite`, (db) => {
      firefoxPlacesSchema(db)
      db.prepare('INSERT INTO moz_places(id, url, title, guid) VALUES (?, ?, ?, ?)').run(
        1,
        'https://www.mozilla.org/',
        'Mozilla',
        'p1'
      )
      const bm = db.prepare(
        'INSERT INTO moz_bookmarks(id, type, fk, parent, position, title, guid) VALUES (?, ?, ?, ?, ?, ?, ?)'
      )
      bm.run(1, 2, null, 0, 0, '', 'root________')
      bm.run(2, 2, null, 1, 0, 'toolbar', 'toolbar_____')
      bm.run(3, 1, 1, 2, 0, 'Mozilla', 'b3')
      db.prepare(
        'INSERT INTO moz_historyvisits(id, place_id, visit_date, visit_type) VALUES (?, ?, ?, ?)'
      ).run(1, 1, T0 * 1000, 2)
    })
  host.file(
    `${FIREFOX_PROFILE}/bookmarkbackups/bookmarks-2024-06-01_3_x.jsonlz4`,
    mozlz4Encode(
      JSON.stringify({
        typeCode: 2,
        root: 'placesRoot',
        children: [
          {
            typeCode: 2,
            root: 'toolbarFolder',
            title: 'toolbar',
            children: [{ typeCode: 1, title: 'Backup page', uri: 'https://backup.example/' }]
          }
        ]
      })
    )
  )
  if (options.running) host.symlink(`${FIREFOX_PROFILE}/lock`)
}

/** Give the seeded Firefox profile a login store: key4.db plus one sealed login in logins.json. */
function seedFirefoxLogins(host: FakeImportHost, primaryPassword = ''): FirefoxVault {
  const vault = firefoxVault({ password: primaryPassword })
  host.sqlite(`${FIREFOX_PROFILE}/key4.db`, vault.key4)
  host.file(
    `${FIREFOX_PROFILE}/logins.json`,
    firefoxLoginsJson([
      {
        hostname: 'https://accounts.mozilla.org',
        formSubmitURL: 'https://accounts.mozilla.org',
        encryptedUsername: vault.seal('bennett'),
        encryptedPassword: vault.seal('correct horse'),
        timeCreated: T0,
        timeLastUsed: T0 + 5000
      }
    ])
  )
  return vault
}

/**
 * Whether `needle` is held as a string anywhere on `root`'s own object graph – every own
 * property, walked through plain objects, arrays, maps and sets. The service's `browser` is the
 * browser's graph, not the service's, and is skipped.
 */
function holdsString(root: object, needle: string): boolean {
  const seen = new Set<object>()
  const walk = (value: unknown, depth: number): boolean => {
    if (typeof value === 'string') return value === needle
    if (!value || typeof value !== 'object' || depth > 12 || seen.has(value)) return false
    seen.add(value)
    if (value instanceof Map)
      return [...value.entries()].some(([k, v]) => walk(k, depth + 1) || walk(v, depth + 1))
    if (value instanceof Set) return [...value].some((v) => walk(v, depth + 1))
    if (ArrayBuffer.isView(value)) return false
    return Object.entries(value).some(
      ([key, v]) => !(depth === 0 && key === 'browser') && walk(v, depth + 1)
    )
  }
  return walk(root, 0)
}

describe('ImportService: browser profiles', () => {
  it('imports bookmarks, history and passwords from a Chrome profile, reading databases from a temp copy', async () => {
    const h = harness()
    await seedChrome(h.host)
    const sources = await h.service.sources()
    expect(sources[0]).toMatchObject({
      browser: 'chrome',
      kinds: ['bookmarks', 'history', 'passwords', 'searchEngines', 'addresses'],
      running: false
    })

    const statuses: string[] = []
    h.commits.mockImplementation(() =>
      statuses.push(`${h.service.uiState()?.status}:${h.service.uiState()?.current}`)
    )
    const result = (await h.service.run(sources[0].id, ['bookmarks', 'history', 'passwords']))!
    expect(result.status).toBe('done')
    expect(result.error).toBeNull()
    expect(result.results.bookmarks).toEqual({
      imported: 5,
      duplicates: 1,
      unreadable: 0,
      invalid: 1,
      error: null
    })
    expect(result.results.history).toEqual({
      imported: 1,
      duplicates: 2,
      unreadable: 0,
      invalid: 0,
      error: null
    })
    expect(result.results.passwords).toMatchObject({
      imported: 1,
      duplicates: 0,
      unreadable: 1,
      invalid: 0,
      error: null
    })
    expect(result.results.passwords?.note).toContain('system keyring')
    expect(result.folderId).toBe(BOOKMARKS_BAR_ID)
    expect(result.startedAt).toBe(NOW)
    expect(result.finishedAt).toBe(NOW)
    expect(statuses[0]).toBe('running:null')
    expect(statuses).toContain('running:bookmarks')
    expect(statuses).toContain('running:passwords')
    expect(statuses[statuses.length - 1]).toBe('done:null')
    // The UI state carries the finished import until dismissed.
    expect(h.service.uiState()).toBe(result)
    h.service.dismiss()
    expect(h.service.uiState()).toBeNull()

    // Bookmarks landed like Chrome's: the bar's items on our (empty) bar, dated as Chrome dated them.
    expect(h.bookmarks.tree.children(BOOKMARKS_BAR_ID).map((n) => n.title)).toEqual([
      'Zenium',
      'Work'
    ])
    expect(h.history.written.map((v) => [v.url, v.at, v.transition])).toEqual([
      ['https://zenium.app/', T0, 'typed'],
      ['https://example.org/', T0 + 1000, 'link']
    ])
    expect(h.vault.rows).toEqual([
      {
        url: 'https://accounts.example.com/',
        username: 'bennett',
        password: 'peanut-butter',
        notes: '',
        createdAt: T0
      }
    ])
    expect(h.host.secretRequests).toEqual(['chrome'])

    // Copy before read: each database with its companions, opened from the copy, the copy removed.
    expect(h.host.copyRequests).toEqual([
      [
        `${CHROME_DEFAULT}/History`,
        `${CHROME_DEFAULT}/History-wal`,
        `${CHROME_DEFAULT}/History-shm`,
        `${CHROME_DEFAULT}/History-journal`
      ],
      [
        `${CHROME_DEFAULT}/Login Data`,
        `${CHROME_DEFAULT}/Login Data-wal`,
        `${CHROME_DEFAULT}/Login Data-shm`,
        `${CHROME_DEFAULT}/Login Data-journal`
      ]
    ])
    expect(h.host.opened.every((p) => p.startsWith('/tmp/zenium-import-'))).toBe(true)
    expect(h.host.removedDirs).toEqual(h.host.tempDirs)
    expect(await h.host.list(h.host.tempDirs[0])).toEqual([])
  })

  it('still imports from a running Chrome (the copy works) and reports it running', async () => {
    const h = harness()
    await seedChrome(h.host, { running: true })
    const [source] = await h.service.sources()
    expect(source.running).toBe(true)
    const result = (await h.service.run(source.id, ['bookmarks', 'history']))!
    expect(result.status).toBe('done')
    expect(result.results.bookmarks?.imported).toBe(5)
    expect(result.results.history?.imported).toBe(1)
  })

  it('refuses by name when a running Chrome holds its database against the copy', async () => {
    const h = harness()
    await seedChrome(h.host, { running: true })
    h.host.locked(`${CHROME_DEFAULT}/History`, 'EBUSY')
    const [source] = await h.service.sources()
    const result = (await h.service.run(source.id, ['bookmarks', 'history', 'passwords']))!
    expect(result.status).toBe('failed')
    expect(result.error).toBe('Google Chrome is open. Close Google Chrome and try again.')
    expect(result.error).toBe(lockedMessage('Google Chrome'))
    // Bookmarks (a plain file) came through before the lock stopped the run; passwords were not reached.
    expect(result.results.bookmarks?.imported).toBe(5)
    expect(result.results.history?.error).toBe(result.error)
    expect(result.results.passwords).toBeUndefined()
    // The temp dir of the failed copy is still cleaned up.
    expect(h.host.removedDirs).toEqual(h.host.tempDirs)
  })

  it('treats a permission error on a closed browser as an ordinary read failure, not a lock', async () => {
    const h = harness()
    await seedChrome(h.host)
    h.host.locked(`${CHROME_DEFAULT}/History`, 'EACCES')
    const [source] = await h.service.sources()
    const result = (await h.service.run(source.id, ['history']))!
    // EACCES is in the lock family: the browser is named either way, as Chrome's importer does.
    expect(result.status).toBe('failed')
    expect(result.error).toBe(lockedMessage('Google Chrome'))
  })

  it('refuses Firefox up front while it runs, without touching its database', async () => {
    const h = harness()
    seedFirefox(h.host, { running: true })
    const [source] = await h.service.sources()
    expect(source).toMatchObject({
      browser: 'firefox',
      running: true,
      kinds: ['bookmarks', 'history']
    })
    const result = (await h.service.run(source.id, ['bookmarks', 'history']))!
    expect(result.status).toBe('failed')
    expect(result.error).toBe('Firefox is open. Close Firefox and try again.')
    expect(h.host.copyRequests).toEqual([])
    expect(result.results.bookmarks?.imported).toBe(0)
  })

  it('imports Firefox bookmarks and history from places.sqlite when Firefox is closed', async () => {
    const h = harness()
    seedFirefox(h.host)
    const [source] = await h.service.sources()
    const result = (await h.service.run(source.id, ['bookmarks', 'history']))!
    expect(result.status).toBe('done')
    expect(result.results.bookmarks).toMatchObject({ imported: 1, error: null })
    expect(result.results.bookmarks?.note).toBeUndefined()
    expect(result.results.history).toMatchObject({ imported: 0, duplicates: 1 })
    expect(h.history.written).toEqual([
      { url: 'https://www.mozilla.org/', title: 'Mozilla', at: T0, transition: 'typed' }
    ])
    expect(h.bookmarks.tree.children(BOOKMARKS_BAR_ID).map((n) => n.title)).toEqual(['Mozilla'])
  })

  it('imports Firefox passwords from logins.json with key4.db read from a temp copy', async () => {
    const h = harness()
    seedFirefox(h.host)
    seedFirefoxLogins(h.host)
    const [source] = await h.service.sources()
    expect(source).toMatchObject({
      browser: 'firefox',
      kinds: ['bookmarks', 'history', 'passwords']
    })
    expect(source.limits.passwords).toBeUndefined()
    const result = (await h.service.run(source.id, ['passwords']))!
    expect(result.status).toBe('done')
    expect(result.results.passwords).toEqual({
      imported: 1,
      duplicates: 0,
      unreadable: 0,
      invalid: 0,
      error: null
    })
    // Firefox's `hostname` is the login's origin as Firefox wrote it; the store normalizes the URL.
    expect(h.vault.rows).toEqual([
      {
        url: 'https://accounts.mozilla.org',
        username: 'bennett',
        password: 'correct horse',
        notes: '',
        createdAt: T0,
        lastUsedAt: T0 + 5000
      }
    ])
    // The key store is copied with its companions and opened from the copy, like every database.
    expect(h.host.copyRequests).toEqual([
      [
        `${FIREFOX_PROFILE}/key4.db`,
        `${FIREFOX_PROFILE}/key4.db-wal`,
        `${FIREFOX_PROFILE}/key4.db-shm`,
        `${FIREFOX_PROFILE}/key4.db-journal`
      ]
    ])
    expect(h.host.opened.every((p) => p.startsWith('/tmp/zenium-import-'))).toBe(true)
    expect(h.host.removedDirs).toEqual(h.host.tempDirs)
    // No keyring was asked: the primary password (empty by default) is the only secret.
    expect(h.host.secretRequests).toEqual([])
  })

  it("reports a wrong Firefox primary password as that kind's error and takes the right one on a rerun", async () => {
    const h = harness()
    seedFirefox(h.host)
    seedFirefoxLogins(h.host, 'hunter2')
    const [source] = await h.service.sources()
    const result = (await h.service.run(source.id, ['bookmarks', 'passwords']))!
    // The wrong (empty) password fails only the passwords kind; bookmarks still land.
    expect(result.status).toBe('done')
    expect(result.error).toBeNull()
    expect(result.results.bookmarks).toMatchObject({ imported: 1, error: null })
    expect(result.results.passwords).toEqual({
      imported: 0,
      duplicates: 0,
      unreadable: 0,
      invalid: 0,
      error: PRIMARY_PASSWORD_NEEDED
    })
    expect(h.vault.rows).toEqual([])
    h.service.dismiss()
    const wrong = (await h.service.run(source.id, ['passwords'], undefined, {
      primaryPassword: 'hunter3'
    }))!
    expect(wrong.results.passwords?.error).toBe('The primary password is wrong.')
    h.service.dismiss()
    const again = (await h.service.run(source.id, ['passwords'], undefined, {
      primaryPassword: 'hunter2'
    }))!
    expect(again.results.passwords).toMatchObject({ imported: 1, error: null })
    expect(h.vault.rows.map((r) => [r.username, r.password])).toEqual([
      ['bennett', 'correct horse']
    ])
  })

  it('refuses Firefox passwords up front while Firefox runs, like its other kinds', async () => {
    const h = harness()
    seedFirefox(h.host, { running: true })
    seedFirefoxLogins(h.host)
    const [source] = await h.service.sources()
    expect(source.kinds).toEqual(['bookmarks', 'history', 'passwords'])
    const result = (await h.service.run(source.id, ['passwords']))!
    expect(result.status).toBe('failed')
    expect(result.error).toBe('Firefox is open. Close Firefox and try again.')
    // Nothing was copied out from under the running browser, and the vault was not touched.
    expect(h.host.copyRequests).toEqual([])
    expect(h.vault.rows).toEqual([])
  })

  it('keeps the primary password nowhere once the run has ended', async () => {
    const h = harness()
    seedFirefox(h.host)
    seedFirefoxLogins(h.host, 'hunter2')
    const [source] = await h.service.sources()
    for (const primaryPassword of ['hunter3', 'hunter2']) {
      h.service.dismiss()
      const result = (await h.service.run(source.id, ['passwords'], undefined, {
        primaryPassword
      }))!
      expect(result.status).toBe('done')
      // The service outlives every run (it is the browser's); the password it was handed travels
      // down the call chain as a parameter and is on no field, in no progress, afterwards.
      expect(holdsString(h.service, primaryPassword)).toBe(false)
      expect(JSON.stringify(h.service.uiState())).not.toContain(primaryPassword)
    }
  })

  it('offers no Firefox passwords when the profile has no login store', async () => {
    const h = harness()
    seedFirefox(h.host)
    // logins.json without key4.db cannot be decrypted: the kind is not offered.
    h.host.file(`${FIREFOX_PROFILE}/logins.json`, firefoxLoginsJson([]))
    const [source] = await h.service.sources()
    expect(source.kinds).toEqual(['bookmarks', 'history'])
    expect(source.limits.passwords).toBeDefined()
  })

  it('falls back to the newest bookmark backup when places.sqlite is unreadable', async () => {
    const h = harness()
    seedFirefox(h.host)
    h.host.file(`${FIREFOX_PROFILE}/places.sqlite`, 'not a database')
    const [source] = await h.service.sources()
    const result = (await h.service.run(source.id, ['bookmarks']))!
    expect(result.status).toBe('done')
    expect(result.results.bookmarks).toMatchObject({ imported: 1, error: null })
    expect(result.results.bookmarks?.note).toBe(
      "Read from Firefox's bookmark backup bookmarks-2024-06-01_3_x.jsonlz4."
    )
    expect(h.bookmarks.tree.children(BOOKMARKS_BAR_ID).map((n) => n.title)).toEqual(['Backup page'])
  })

  it("explains Full Disk Access when macOS denies Safari's files", async () => {
    const h = harness({ os: 'darwin' })
    h.host.dir('/Users/b/Library/Safari')
    h.host.locked('/Users/b/Library/Safari/Bookmarks.plist', 'EPERM')
    const hostWithHome = h.host as { homeDir: string }
    hostWithHome.homeDir = '/Users/b'
    const [source] = await h.service.sources()
    expect(source.browser).toBe('safari')
    const result = (await h.service.run(source.id, ['bookmarks']))!
    expect(result.results.bookmarks?.error).toBe(fullDiskAccessMessage())
    expect(result.results.bookmarks?.error).toContain('Full Disk Access')
  })

  it('imports Safari bookmarks from Bookmarks.plist', async () => {
    const h = harness({ os: 'darwin' })
    ;(h.host as { homeDir: string }).homeDir = '/Users/b'
    h.host.file(
      '/Users/b/Library/Safari/Bookmarks.plist',
      new Uint8Array(fixture('safari-bookmarks.plist'))
    )
    const [source] = await h.service.sources()
    const result = (await h.service.run(source.id, ['bookmarks']))!
    expect(result.status).toBe('done')
    expect(result.results.bookmarks).toEqual({
      imported: 3,
      duplicates: 1,
      unreadable: 0,
      invalid: 3,
      error: null
    })
    expect(h.bookmarks.tree.children(BOOKMARKS_BAR_ID).map((n) => n.title)).toEqual([
      'Apple',
      'News'
    ])
  })

  it('leaves history out until the history model takes imported visits', async () => {
    const h = harness({ historyApi: false })
    await seedChrome(h.host)
    const [source] = await h.service.sources()
    expect(source.kinds).toEqual(['bookmarks', 'passwords', 'searchEngines', 'addresses'])
    const result = (await h.service.run(source.id, ['bookmarks', 'history']))!
    expect(result.kinds).toEqual(['bookmarks'])
    expect(result.results.history).toBeUndefined()
    expect(h.host.copyRequests).toEqual([])
  })

  it('says a vault that does not exist yet needs a passphrase', async () => {
    const h = harness()
    await seedChrome(h.host)
    h.vault.unlocked = false
    h.vault.unlockAnswer = 'setup-passphrase'
    const [source] = await h.service.sources()
    const result = (await h.service.run(source.id, ['passwords']))!
    expect(result.results.passwords?.error).toBe(VAULT_SETUP_MESSAGE)
  })

  it('unlocks the vault before writing passwords and reports a vault that stays locked', async () => {
    const h = harness()
    await seedChrome(h.host)
    h.vault.unlocked = false
    h.vault.unlockAnswer = 'denied'
    const [source] = await h.service.sources()
    const result = (await h.service.run(source.id, ['passwords']))!
    expect(result.status).toBe('done')
    expect(result.results.passwords?.error).toBe(VAULT_LOCKED_MESSAGE)
    expect(h.vault.rows).toEqual([])
    h.vault.unlockAnswer = 'ok'
    h.service.dismiss()
    const again = (await h.service.run(source.id, ['passwords']))!
    expect(again.results.passwords?.imported).toBe(1)
    expect(h.vault.unlocked).toBe(true)
  })

  it.each<ChromiumAddressShape>(['unified', 'split', 'transitional', 'legacy'])(
    'imports Chrome’s saved addresses (%s Web Data) into the vault from a temp copy, one per place, the vault’s own left alone (ID-57)',
    async (shape) => {
      const h = harness()
      await seedChrome(h.host, { addresses: shape })
      // Ada is in the vault already, typed with other casing and spacing: not imported twice.
      h.vault.addresses.push({
        ...CHROME_ADDRESSES[1],
        name: 'ADA  LOVELACE',
        id: 'address-ada',
        createdAt: 1,
        updatedAt: 1,
        lastUsedAt: null
      })
      const [source] = await h.service.sources()
      expect(source.kinds).toContain('addresses')
      const result = (await h.service.run(source.id, ['addresses']))!
      expect(result.status).toBe('done')
      expect(result.results.addresses).toEqual({
        imported: 1,
        duplicates: 2,
        unreadable: 0,
        invalid: 0,
        error: null
      })
      expect(h.vault.addresses.slice(1)).toEqual([
        {
          ...CHROME_ADDRESSES[0],
          id: 'address-2',
          createdAt: NOW,
          updatedAt: NOW,
          lastUsedAt: null
        }
      ])
      // No key is asked for: addresses are stored in the clear.
      expect(h.host.secretRequests).toEqual([])
      expect(h.host.copyRequests).toEqual([
        [
          `${CHROME_DEFAULT}/Web Data`,
          `${CHROME_DEFAULT}/Web Data-wal`,
          `${CHROME_DEFAULT}/Web Data-shm`,
          `${CHROME_DEFAULT}/Web Data-journal`
        ]
      ])
      expect(h.host.opened.every((p) => p.startsWith('/tmp/zenium-import-'))).toBe(true)
      expect(h.host.removedDirs).toEqual(h.host.tempDirs)
    }
  )

  it('addresses take the passwords’ vault gate: a vault that stays locked fails the kind with the same line, an unlocked one takes them', async () => {
    const h = harness()
    await seedChrome(h.host)
    h.vault.unlocked = false
    h.vault.unlockAnswer = 'denied'
    const [source] = await h.service.sources()
    const result = (await h.service.run(source.id, ['addresses']))!
    expect(result.status).toBe('done')
    expect(result.results.addresses?.error).toBe(VAULT_LOCKED_MESSAGE)
    expect(h.vault.addresses).toEqual([])
    h.vault.unlockAnswer = 'ok'
    h.service.dismiss()
    const again = (await h.service.run(source.id, ['addresses']))!
    expect(again.results.addresses).toMatchObject({ imported: 2, duplicates: 1, error: null })
    expect(h.vault.unlocked).toBe(true)
  })

  it('a Web Data gone since discovery, or in a shape the reader does not know, fails the addresses alone; the other kinds still run', async () => {
    const h = harness()
    await seedChrome(h.host, { addresses: 'unknown' })
    const [source] = await h.service.sources()
    const result = (await h.service.run(source.id, ['bookmarks', 'addresses']))!
    expect(result.status).toBe('done')
    expect(result.error).toBeNull()
    expect(result.results.bookmarks?.imported).toBe(5)
    expect(result.results.addresses).toMatchObject({
      imported: 0,
      error:
        "Could not read Google Chrome's Web Data: the addresses are kept in a form this version of Zenium does not know."
    })
    expect(h.vault.addresses).toEqual([])
    expect(h.host.removedDirs).toEqual(h.host.tempDirs)

    // Gone between the run's own discovery and the copy: `withDatabase`'s missing-file line.
    h.service.dismiss()
    const copyToTemp = h.host.copyToTemp.bind(h.host)
    h.host.copyToTemp = async (paths) => {
      h.host.remove(`${CHROME_DEFAULT}/Web Data`)
      return copyToTemp(paths)
    }
    const gone = (await h.service.run(source.id, ['addresses']))!
    expect(gone.results.addresses?.error).toBe('Google Chrome has no Web Data in this profile.')
    // Gone before discovery: the kind is not offered, so there is nothing to run.
    h.service.dismiss()
    expect((await h.service.sources())[0].kinds).toEqual(['bookmarks', 'history', 'passwords'])
    expect(await h.service.run(source.id, ['addresses'])).toBeNull()
  })

  it('offers no addresses from a profile without a Web Data', async () => {
    const h = harness()
    await seedChrome(h.host, { addresses: false })
    h.host.remove(`${CHROME_DEFAULT}/Web Data-journal`)
    const [source] = await h.service.sources()
    expect(source.kinds).toEqual(['bookmarks', 'history', 'passwords'])
  })

  it('runs one import at a time and can be cancelled between kinds', async () => {
    const h = harness()
    await seedChrome(h.host)
    let release: () => void = () => undefined
    let started: () => void = () => undefined
    const reached = new Promise<void>((r) => {
      started = r
    })
    h.history.sink = {
      importVisits: async (visits) => {
        started()
        await new Promise<void>((r) => {
          release = r
        })
        h.history.written.push(...visits)
        return { imported: visits.length, skipped: 0 }
      }
    }
    ;(h.service as unknown as { browser: { history: unknown } }).browser.history = h.history.sink
    const [source] = await h.service.sources()
    const running = h.service.run(source.id, ['bookmarks', 'history', 'passwords'])
    await reached
    expect(h.service.running).toBe(true)
    expect(h.service.uiState()?.current).toBe('history')
    expect(await h.service.run(source.id, ['bookmarks'])).toBe(h.service.uiState())
    expect(h.service.cancel()).toBe(true)
    expect(h.service.cancel()).toBe(false)
    release()
    const result = (await running)!
    expect(result.status).toBe('cancelled')
    expect(result.results.history?.imported).toBe(2)
    expect(result.results.passwords).toBeUndefined()
    expect(h.service.running).toBe(false)
  })

  it('returns null for an unknown source or nothing to import', async () => {
    const h = harness()
    await seedChrome(h.host)
    expect(await h.service.run('chrome:/nowhere', ['bookmarks'])).toBeNull()
    const [source] = await h.service.sources()
    expect(await h.service.run(source.id, [])).toBeNull()
    expect(h.service.uiState()).toBeNull()
  })
})

describe('ImportService: files', () => {
  it('imports a Netscape bookmarks file picked through the host, lifting the size cap', async () => {
    const h = harness({ host: false })
    h.files.push({
      name: 'bookmarks.html',
      text: `<!DOCTYPE NETSCAPE-Bookmark-file-1><DL><p>
<DT><H3 PERSONAL_TOOLBAR_FOLDER="true">Bookmarks bar</H3>
<DL><p><DT><A HREF="https://zenium.app/" ADD_DATE="1705526400">Zenium</A>
<DT><A HREF="https://zenium.app/">Zenium twice</A></DL><p>
<DT><A HREF="https://example.org/">Example</A></DL><p>`
    })
    const sources = await h.service.sources()
    expect(sources.map((s) => s.id)).toEqual([FILE_SOURCE_IDS.bookmarks, FILE_SOURCE_IDS.passwords])
    const result = (await h.service.run(FILE_SOURCE_IDS.bookmarks, ['bookmarks']))!
    expect(result.status).toBe('done')
    expect(result.results.bookmarks).toEqual({
      imported: 2,
      duplicates: 1,
      unreadable: 0,
      invalid: 0,
      error: null
    })
    expect(h.pickOptions[0]).toMatchObject({
      extensions: ['html', 'htm'],
      maxBytes: 64 * 1024 * 1024
    })
    expect(h.bookmarks.tree.children(BOOKMARKS_BAR_ID).map((n) => n.title)).toEqual(['Zenium'])
  })

  it('imports a Chrome-format passwords CSV', async () => {
    const h = harness({ host: false })
    h.files.push({
      name: 'Chrome Passwords.csv',
      text: 'name,url,username,password,note\nexample,https://example.org/login,b,secret,\nbad,not a url,b,x,\n'
    })
    const result = (await h.service.run(FILE_SOURCE_IDS.passwords, ['passwords']))!
    expect(result.status).toBe('done')
    expect(result.results.passwords).toMatchObject({ imported: 2, error: null })
    expect(h.vault.rows).toHaveLength(2)
    expect(h.vault.rows[0]).toMatchObject({
      url: 'https://example.org/login',
      username: 'b',
      password: 'secret'
    })
    expect(h.pickOptions[0]).toMatchObject({ extensions: ['csv', 'txt'] })
  })

  it('cancels when the picker is dismissed and fails a file that is not an export', async () => {
    const h = harness({ host: false })
    const cancelled = (await h.service.run(FILE_SOURCE_IDS.bookmarks, ['bookmarks']))!
    expect(cancelled.status).toBe('cancelled')
    expect(cancelled.results.bookmarks).toBeUndefined()
    h.service.dismiss()
    h.files.push({ name: 'notes.csv', text: 'just,some,columns\n1,2,3\n' })
    const failed = (await h.service.run(FILE_SOURCE_IDS.passwords, ['passwords']))!
    expect(failed.status).toBe('done')
    expect(failed.results.passwords?.error).toBe('That file does not look like a password export.')
    h.service.dismiss()
    h.files.length = 0
    h.files.push({ name: 'empty.html', text: '<p>nothing</p>' })
    const empty = (await h.service.run(FILE_SOURCE_IDS.bookmarks, ['bookmarks']))!
    expect(empty.results.bookmarks?.error).toBe('No bookmarks were found in that file.')
  })

  it('keeps the finished import as UIState.import until dismissed', async () => {
    const h = harness({ host: false })
    h.files.push({ name: 'b.html', text: '<DL><DT><A HREF="https://a.example/">A</A></DL>' })
    await h.service.run(FILE_SOURCE_IDS.bookmarks, ['bookmarks'])
    const shown = h.service.uiState() as ImportProgress
    expect(shown.status).toBe('done')
    expect(shown.source.id).toBe(FILE_SOURCE_IDS.bookmarks)
    expect(h.commits).toHaveBeenCalled()
    h.service.dismiss()
    expect(h.service.uiState()).toBeNull()
  })
})

describe('ImportService: Windows profiles (DPAPI)', () => {
  const HEADER = [0x01, 0x00, 0x00, 0x00, 0xd0, 0x8c, 0x9d, 0xdf]
  const RAW_KEY = new Uint8Array(32).map((_, i) => 255 - i)
  const LOCAL = 'C:/Users/b/AppData/Local'
  const EDGE = `${LOCAL}/Microsoft/Edge/User Data`

  async function seal(plain: string): Promise<Uint8Array> {
    const key = await crypto.subtle.importKey('raw', RAW_KEY, 'AES-GCM', false, ['encrypt'])
    const nonce = new Uint8Array(12).fill(7)
    const body = new Uint8Array(
      await crypto.subtle.encrypt(
        { name: 'AES-GCM', iv: nonce },
        key,
        new TextEncoder().encode(plain)
      )
    )
    return new Uint8Array([...new TextEncoder().encode('v10'), ...nonce, ...body])
  }

  it('opens Edge passwords with the Windows account key and writes cookies', async () => {
    const h = harness({ os: 'win32' })
    const host = new FakeImportHost('C:/Users/b', { LOCALAPPDATA: LOCAL })
    ;(
      h.service as unknown as { browser: { platform: { importHost: FakeImportHost } } }
    ).browser.platform.importHost = host
    const unprotect = vi.fn(async (blob: Uint8Array) =>
      HEADER.every((b, i) => blob[i] === b) ? blob.subarray(HEADER.length) : null
    )
    const written: unknown[] = []
    Object.assign(host, {
      unprotectData: unprotect,
      setCookies: async (_c: string, cookies: unknown[]) => {
        written.push(...cookies)
        return cookies.length
      }
    })
    const wrapped = new Uint8Array([...new TextEncoder().encode('DPAPI'), ...HEADER, ...RAW_KEY])
    host.file(
      `${EDGE}/Local State`,
      JSON.stringify({
        os_crypt: { encrypted_key: btoa(String.fromCharCode(...wrapped)) },
        profile: { info_cache: { Default: { name: 'Profile 1' } } }
      })
    )
    const sealed = await seal('edge-secret')
    host.sqlite(`${EDGE}/Default/Login Data`, (db) => {
      chromiumLoginsSchema(db)
      db.prepare(
        'INSERT INTO logins(origin_url, username_value, password_value, signon_realm, date_created, blacklisted_by_user, scheme) VALUES (?, ?, ?, ?, ?, ?, ?)'
      ).run(
        'https://login.example.com/',
        'ben',
        sealed,
        'https://login.example.com/',
        webkit(T0),
        0,
        0
      )
      db.prepare(
        'INSERT INTO logins(origin_url, username_value, password_value, signon_realm, date_created, blacklisted_by_user, scheme) VALUES (?, ?, ?, ?, ?, ?, ?)'
      ).run(
        'https://bound.example.com/',
        'ben',
        new TextEncoder().encode(`v20${'x'.repeat(40)}`),
        'https://bound.example.com/',
        webkit(T0),
        0,
        0
      )
    })
    const cookie = await seal('token')
    host.sqlite(`${EDGE}/Default/Network/Cookies`, (db) => {
      db.exec(`CREATE TABLE cookies(host_key TEXT, name TEXT, value TEXT, encrypted_value BLOB, path TEXT,
        expires_utc INTEGER, is_secure INTEGER, is_httponly INTEGER, samesite INTEGER, is_persistent INTEGER)`)
      db.prepare('INSERT INTO cookies VALUES (?,?,?,?,?,?,?,?,?,?)').run(
        '.example.com',
        'sid',
        '',
        cookie,
        '/',
        webkit(NOW + 86_400_000),
        1,
        1,
        1,
        1
      )
    })
    const [edge] = await h.service.sources()
    expect(edge).toMatchObject({ browser: 'edge', family: 'chromium' })
    expect(edge.kinds).toEqual(['passwords', 'cookies'])
    const result = (await h.service.run(edge.id, ['passwords', 'cookies']))!
    expect(result.results.passwords).toMatchObject({ imported: 1, unreadable: 1 })
    expect(result.results.passwords?.note).toMatch(/Export them from Microsoft Edge/)
    expect(h.vault.rows.map((r) => r.password)).toEqual(['edge-secret'])
    expect(result.results.cookies).toMatchObject({ imported: 1 })
    expect(written).toMatchObject([{ name: 'sid', value: 'token', domain: '.example.com' }])
  })
})
