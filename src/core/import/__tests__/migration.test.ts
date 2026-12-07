import { describe, expect, it, vi } from 'vitest'
import type { ImportedCookie } from '../../platform'
import {
  decryptChromiumPassword,
  decryptOsCrypt,
  windowsChromiumKey,
  type ChromiumKeys
} from '../chromiumLogins'
import {
  chromiumCookies,
  chromiumExtensions,
  chromiumSearchEngines,
  chromiumTemplate,
  firefoxCookies,
  firefoxSearchEngines
} from '../extras'
import { chromiumInstalls, familyOf, firefoxRoots, IMPORTED_FOLDER_TITLES } from '../locations'
import { writeSession } from '../sessionSink'
import {
  arcSession,
  chromiumSession,
  countSessionTabs,
  emojiIcon,
  firefoxSession,
  newestFirefoxStore,
  newestChromiumSessionFile,
  readSnssCommands,
  SessionFormatError
} from '../sessions'
import { discoverSources } from '../sources'
import { spacesExportFolder } from '../exportSpaces'
import { BookmarkTree } from '../../../shared/bookmarks'
import { parseNetscapeHtml, serializeNetscapeHtml } from '../../../shared/netscape'
import { FakeImportHost, memoryDatabase, mozlz4Encode } from './helpers'

/*
 * Moving to Zenium from any browser: the extra browsers' locations, the open-tabs readers
 * (Chromium's SNSS log, Firefox's and Zen's sessionstore, Arc's sidebar), search engines,
 * extensions and cookies, and Windows' DPAPI-sealed key.
 */

const NOW = Date.UTC(2026, 11, 6)
const WEBKIT_OFFSET_US = 11_644_473_600_000_000n
const webkit = (ms: number): bigint => BigInt(ms) * 1000n + WEBKIT_OFFSET_US

// ---------------------------------------------------------------------------
// SNSS fixtures: Chromium's command log, written the way `SessionService` writes it
// ---------------------------------------------------------------------------

class Pickle {
  private parts: number[] = []
  private align(): void {
    while (this.parts.length % 4) this.parts.push(0)
  }
  int(n: number): this {
    const b = new Uint8Array(4)
    new DataView(b.buffer).setInt32(0, n, true)
    this.parts.push(...b)
    return this
  }
  uint64(n: bigint): this {
    const b = new Uint8Array(8)
    new DataView(b.buffer).setBigUint64(0, n, true)
    this.parts.push(...b)
    return this
  }
  string(s: string): this {
    const b = new TextEncoder().encode(s)
    this.int(b.length)
    this.parts.push(...b)
    this.align()
    return this
  }
  string16(s: string): this {
    this.int(s.length)
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i)
      this.parts.push(c & 0xff, c >> 8)
    }
    this.align()
    return this
  }
  bytes(): Uint8Array {
    const body = new Uint8Array(this.parts)
    const out = new Uint8Array(4 + body.length)
    new DataView(out.buffer).setUint32(0, body.length, true)
    out.set(body, 4)
    return out
  }
}

function struct(...ints: number[]): Uint8Array {
  const b = new Uint8Array(ints.length * 4)
  ints.forEach((n, i) => new DataView(b.buffer).setInt32(i * 4, n, true))
  return b
}

function snss(commands: Array<[number, Uint8Array]>, version = 3): Uint8Array {
  const chunks: number[] = []
  const head = new Uint8Array(8)
  new DataView(head.buffer).setUint32(0, 0x53534e53, true)
  new DataView(head.buffer).setInt32(4, version, true)
  chunks.push(...head)
  for (const [id, payload] of commands) {
    const size = payload.length + 1
    chunks.push(size & 0xff, size >> 8, id, ...payload)
  }
  return new Uint8Array(chunks)
}

const nav = (tab: number, index: number, url: string, title: string): [number, Uint8Array] => [
  6,
  new Pickle().int(tab).int(index).string(url).string16(title).int(0).bytes()
]

function groupPayload(tab: number, high: bigint, low: bigint, has: boolean): Uint8Array {
  const b = new Uint8Array(32)
  const v = new DataView(b.buffer)
  v.setInt32(0, tab, true)
  v.setBigUint64(8, high, true)
  v.setBigUint64(16, low, true)
  b[24] = has ? 1 : 0
  return b
}

function edgeSession(): Uint8Array {
  return snss([
    [9, struct(1, 0)], // window 1: normal
    [9, struct(2, 1)], // window 2: a popup
    [0, struct(1, 10)],
    [0, struct(1, 11)],
    [0, struct(1, 12)],
    [0, struct(1, 13)],
    [0, struct(2, 20)],
    [2, struct(10, 0)],
    [2, struct(11, 1)],
    [2, struct(12, 2)],
    [2, struct(13, 3)],
    nav(10, 0, 'https://mail.example.com/', 'Mail'),
    [12, new Uint8Array([10, 0, 0, 0, 1, 0, 0, 0])], // pinned
    nav(11, 0, 'https://news.example.com/', 'News'),
    nav(11, 1, 'https://news.example.com/story', 'A story'),
    [7, struct(11, 1)],
    nav(12, 0, 'https://docs.example.com/a', 'Doc A'),
    [25, groupPayload(12, 0xabn, 0xcdn, true)],
    [27, new Pickle().uint64(0xabn).uint64(0xcdn).string16('Work').int(3).int(1).bytes()],
    nav(13, 0, 'edge://settings/', 'Settings'),
    nav(14, 0, 'https://closed.example.com/', 'Closed'),
    [0, struct(1, 14)],
    [16, new Uint8Array(16).fill(0).map((_, i) => (i === 0 ? 14 : 0))],
    nav(20, 0, 'https://popup.example.com/', 'Popup')
  ])
}

describe('locations for every browser', () => {
  const linux = { os: 'linux' as const, homeDir: '/home/b', env: {} }
  const win = {
    os: 'win32' as const,
    homeDir: 'C:/Users/b',
    env: { LOCALAPPDATA: 'C:/Users/b/AppData/Local', APPDATA: 'C:/Users/b/AppData/Roaming' }
  }
  it('knows the Chromium family on each system', () => {
    expect(chromiumInstalls('brave', linux)[0].userData).toBe(
      '/home/b/.config/BraveSoftware/Brave-Browser'
    )
    expect(chromiumInstalls('edge', win)[0].userData).toBe(
      'C:/Users/b/AppData/Local/Microsoft/Edge/User Data'
    )
    expect(chromiumInstalls('opera', win)[0]).toEqual({
      userData: 'C:/Users/b/AppData/Roaming/Opera Software/Opera Stable',
      single: true
    })
    expect(chromiumInstalls('arc', win, ['TheBrowserCompany.Arc_ttt1ap7aakyb4'])[0].userData).toBe(
      'C:/Users/b/AppData/Local/Packages/TheBrowserCompany.Arc_ttt1ap7aakyb4/LocalCache/Local/Arc/User Data'
    )
    expect(chromiumInstalls('arc', linux)).toEqual([])
  })
  it('knows the Firefox family', () => {
    expect(firefoxRoots(linux, 'zen')[0]).toBe('/home/b/.zen')
    expect(firefoxRoots(win, 'zen')).toEqual(['C:/Users/b/AppData/Roaming/zen'])
    expect(firefoxRoots(win, 'librewolf')).toEqual(['C:/Users/b/AppData/Roaming/librewolf'])
    expect(familyOf('zen')).toBe('firefox')
    expect(familyOf('arc')).toBe('chromium')
    expect(familyOf('file')).toBe('file')
    expect(IMPORTED_FOLDER_TITLES.edge).toBe('Imported From Edge')
    expect(IMPORTED_FOLDER_TITLES.file).toBe('Imported')
  })
})

describe('Chromium sessions (SNSS)', () => {
  it('replays the log into windows, pinned tabs and groups', () => {
    const session = chromiumSession(edgeSession(), 'Edge')
    expect(session.spaces).toHaveLength(1)
    const [space] = session.spaces
    expect(space.name).toBe('Edge')
    expect(space.pinned).toEqual([{ type: 'tab', url: 'https://mail.example.com/', title: 'Mail' }])
    expect(space.tabs).toEqual([
      { type: 'tab', url: 'https://news.example.com/story', title: 'A story' },
      {
        type: 'folder',
        name: 'Work',
        collapsed: true,
        tabs: [{ url: 'https://docs.example.com/a', title: 'Doc A' }]
      }
    ])
    // The settings page is skipped; the closed tab and the popup window are gone.
    expect(session.skipped).toBe(1)
    expect(countSessionTabs(session)).toBe(3)
  })
  it('refuses what is not a session file, and encrypted ones by name', () => {
    expect(() => readSnssCommands(new TextEncoder().encode('not a session'))).toThrow(
      SessionFormatError
    )
    expect(() => readSnssCommands(snss([], 5))).toThrow(/encrypted/)
  })
  it('keeps what it read when the log is cut short', () => {
    const full = edgeSession()
    const session = chromiumSession(full.subarray(0, full.length - 5), 'Edge')
    expect(session.spaces[0].pinned).toHaveLength(1)
  })
  it('picks the newest session file', () => {
    expect(
      newestChromiumSessionFile([
        'Tabs_1',
        'Session_13300000000000000',
        'Session_13400000000000000'
      ])
    ).toBe('Session_13400000000000000')
    expect(newestChromiumSessionFile(['Tabs_1'])).toBeNull()
  })
})

describe('Firefox and Zen sessions', () => {
  it('reads Firefox windows, tab groups and pinned tabs', () => {
    const session = firefoxSession(
      {
        windows: [
          {
            groups: [{ id: 'g1', name: 'Reading', collapsed: false }],
            tabs: [
              { entries: [{ url: 'https://a.example/', title: 'A' }], index: 1, pinned: true },
              {
                entries: [
                  { url: 'https://b.example/1', title: 'B1' },
                  { url: 'https://b.example/2', title: 'B2' }
                ],
                index: 2,
                groupId: 'g1'
              },
              { entries: [{ url: 'about:newtab' }], index: 1 },
              { entries: [{ url: 'https://hidden.example/' }], index: 1, hidden: true }
            ]
          }
        ]
      },
      'Firefox'
    )
    expect(session.spaces[0]).toEqual({
      name: 'Firefox',
      pinned: [{ type: 'tab', url: 'https://a.example/', title: 'A' }],
      tabs: [
        {
          type: 'folder',
          name: 'Reading',
          collapsed: false,
          tabs: [{ url: 'https://b.example/2', title: 'B2' }]
        }
      ]
    })
    expect(session.skipped).toBe(2)
  })
  it('reads the newest session file, so a crash or a killed Firefox loses nothing', () => {
    const exit = { session: { lastUpdate: 100 }, windows: [] }
    const recovery = { session: { lastUpdate: 200 }, windows: [] }
    expect(newestFirefoxStore([exit, recovery])).toBe(recovery)
    expect(newestFirefoxStore([recovery, exit])).toBe(recovery)
    const same = { session: { lastUpdate: 100 }, windows: [] }
    expect(newestFirefoxStore([exit, same])).toBe(exit)
    expect(newestFirefoxStore([])).toBeNull()
  })
  it('maps Zen spaces, essentials and folders from zen-sessions', () => {
    const sidebar = {
      spaces: [
        { uuid: '{w2}', name: 'Personal', icon: '🏠', position: 2000 },
        {
          uuid: '{w1}',
          name: 'Work',
          icon: 'chrome://browser/skin/zen-icons/selectable/code.svg',
          position: 1000
        }
      ],
      folders: [{ id: 'f1', name: 'Projects', collapsed: true, pinned: true }],
      tabs: [
        {
          entries: [{ url: 'https://calendar.example/', title: 'Cal' }],
          index: 1,
          zenEssential: true,
          pinned: true
        },
        {
          entries: [{ url: 'https://repo.example/', title: 'Repo' }],
          index: 1,
          pinned: true,
          zenWorkspace: '{w1}',
          groupId: 'f1'
        },
        {
          entries: [{ url: 'https://chat.example/', title: 'Chat' }],
          index: 1,
          pinned: true,
          zenWorkspace: '{w1}',
          zenStaticLabel: 'Team chat'
        },
        {
          entries: [{ url: 'https://shop.example/', title: 'Shop' }],
          index: 1,
          zenWorkspace: '{w2}'
        },
        { entries: [{ url: 'about:blank' }], index: 1, zenWorkspace: '{w2}', zenIsEmpty: true }
      ]
    }
    const session = firefoxSession({ windows: [] }, 'Zen', sidebar)
    expect(session.essentials).toEqual([{ url: 'https://calendar.example/', title: 'Cal' }])
    expect(session.spaces.map((s) => s.name)).toEqual(['Work', 'Personal'])
    expect(session.spaces[0].icon).toBeUndefined()
    expect(session.spaces[1].icon).toBe('🏠')
    expect(session.spaces[0].pinned).toEqual([
      {
        type: 'folder',
        name: 'Projects',
        collapsed: true,
        tabs: [{ url: 'https://repo.example/', title: 'Repo' }]
      },
      { type: 'tab', url: 'https://chat.example/', title: 'Team chat' }
    ])
    expect(session.spaces[1].tabs).toEqual([
      { type: 'tab', url: 'https://shop.example/', title: 'Shop' }
    ])
  })
  it('reads Zen spaces from an older sessionstore window', () => {
    const session = firefoxSession(
      {
        windows: [
          {
            spaces: [{ uuid: 'a', name: 'Only', position: 0 }],
            tabs: [{ entries: [{ url: 'https://x.example/' }], index: 1, zenWorkspace: 'a' }]
          }
        ]
      },
      'Zen'
    )
    expect(session.spaces).toHaveLength(1)
    expect(session.spaces[0].name).toBe('Only')
  })
  it('only takes short emoji as space icons', () => {
    expect(emojiIcon('🚀')).toBe('🚀')
    expect(emojiIcon('chrome://x.svg')).toBeUndefined()
    expect(emojiIcon('star')).toBeUndefined()
  })
})

describe('Arc sidebar', () => {
  it('reads spaces, folders and favourites', () => {
    const sidebar = {
      sidebar: {
        containers: [
          { global: {} },
          {
            topAppsContainerIDs: [{ default: true }, 'top'],
            spaces: [
              'space-1',
              {
                id: 'space-1',
                title: 'Home',
                customInfo: { iconType: { emoji_v2: '🌿' } },
                newContainerIDs: [
                  { pinned: {} },
                  'pin-1',
                  { unpinned: { _0: { shared: {} } } },
                  'unpin-1'
                ]
              }
            ],
            items: [
              'top',
              { id: 'top', childrenIds: ['fav'] },
              'fav',
              {
                id: 'fav',
                parentID: 'top',
                childrenIds: [],
                data: { tab: { savedURL: 'https://mail.example/', savedTitle: 'Mail' } }
              },
              { id: 'pin-1', childrenIds: ['folder', 'pinned-tab'] },
              {
                id: 'folder',
                parentID: 'pin-1',
                title: 'Reading',
                childrenIds: ['nested', 'inner']
              },
              {
                id: 'inner',
                parentID: 'folder',
                childrenIds: [],
                data: { tab: { savedURL: 'https://read.example/', savedTitle: 'Read' } }
              },
              { id: 'nested', parentID: 'folder', title: 'Deeper', childrenIds: ['deep'] },
              {
                id: 'deep',
                parentID: 'nested',
                childrenIds: [],
                data: { tab: { savedURL: 'https://deep.example/', savedTitle: 'Deep' } }
              },
              {
                id: 'pinned-tab',
                parentID: 'pin-1',
                title: 'Renamed',
                childrenIds: [],
                data: { tab: { savedURL: 'https://docs.example/', savedTitle: 'Docs' } }
              },
              { id: 'unpin-1', childrenIds: ['loose'] },
              {
                id: 'loose',
                parentID: 'unpin-1',
                childrenIds: [],
                data: { tab: { savedURL: 'arc://settings', savedTitle: 'x' } }
              }
            ]
          }
        ]
      }
    }
    const session = arcSession(sidebar)
    expect(session.essentials).toEqual([{ url: 'https://mail.example/', title: 'Mail' }])
    expect(session.spaces).toEqual([
      {
        name: 'Home',
        icon: '🌿',
        pinned: [
          {
            type: 'folder',
            name: 'Reading',
            tabs: [
              { url: 'https://deep.example/', title: 'Deep' },
              { url: 'https://read.example/', title: 'Read' }
            ]
          },
          { type: 'tab', url: 'https://docs.example/', title: 'Renamed' }
        ],
        tabs: []
      }
    ])
    expect(session.skipped).toBe(1)
  })
  it('names a file without spaces as not Arc’s', () => {
    expect(() => arcSession({})).toThrow(SessionFormatError)
  })
})

describe('writing a session into Zenium', () => {
  // eslint-disable-next-line @typescript-eslint/explicit-function-return-type -- a test double's inferred shape
  function fakeBrowser() {
    const model = {
      tabs: {} as Record<
        string,
        { url: string; title: string; pinnedUrl: string | null; spaceId: string | null }
      >,
      essentialTabIds: [] as string[],
      spaces: [{ id: 'space-1', name: 'Edge', tabIds: [] as string[], windowId: undefined }],
      folders: {} as Record<
        string,
        { id: string; spaceId: string; name: string; collapsed: boolean }
      >
    }
    let n = 0
    const created: Array<Record<string, unknown>> = []
    const browser = {
      state: { model, commit: vi.fn() },
      focusedWindow: () => ({}),
      tabs: {
        createTab: (opts: Record<string, unknown>) => {
          const id = `tab-${++n}`
          const tab = {
            url: opts.url as string,
            title: '',
            pinnedUrl: null,
            spaceId: (opts.spaceId as string) ?? null
          }
          model.tabs[id] = tab
          if (opts.essential) model.essentialTabIds.push(id)
          else model.spaces.find((s) => s.id === opts.spaceId)!.tabIds.push(id)
          created.push(opts)
          return tab
        }
      },
      createFolder: (spaceId: string, name: string) => {
        const folder = { id: `folder-${++n}`, spaceId, name, collapsed: false }
        model.folders[folder.id] = folder
        return folder
      }
    }
    return { browser, model, created }
  }

  it('fills the space of the same name, asleep, and adds nothing twice', () => {
    const { browser, model, created } = fakeBrowser()
    const session = chromiumSession(edgeSession(), 'Edge')
    session.essentials.push({ url: 'https://cal.example/', title: 'Calendar' })
    const first = writeSession(browser as never, session)
    expect(first).toMatchObject({ imported: 4, duplicates: 0, spaceId: 'space-1' })
    expect(created.every((o) => o.active === false && o.load === false)).toBe(true)
    expect(created.find((o) => o.url === 'https://mail.example.com/')?.pinned).toBe(true)
    const folder = Object.values(model.folders)[0]
    expect(folder).toMatchObject({ name: 'Work', collapsed: true })
    const inFolder = created.find((o) => o.url === 'https://docs.example.com/a')
    expect(inFolder).toMatchObject({ folderId: folder.id, pinned: false })
    expect(Object.values(model.tabs).find((t) => t.url.includes('story'))?.title).toBe('A story')
    const again = writeSession(browser as never, session)
    expect(again).toMatchObject({ imported: 0, duplicates: 4 })
  })
  it('makes a new space for a name Zenium does not have', () => {
    const { browser, model } = fakeBrowser()
    writeSession(browser as never, {
      spaces: [
        {
          name: 'Research',
          icon: '🔬',
          pinned: [],
          tabs: [{ type: 'tab', url: 'https://r.example/', title: 'R' }]
        }
      ],
      essentials: [],
      skipped: 0
    })
    expect(model.spaces.map((s) => s.name)).toEqual(['Edge', 'Research'])
    expect((model.spaces[1] as { activeTabId?: string }).activeTabId).toBe(
      model.spaces[1].tabIds[0]
    )
  })
})

// ---------------------------------------------------------------------------
// Search engines, extensions
// ---------------------------------------------------------------------------

describe('search engines', () => {
  it('turns Chromium templates into Zenium’s', () => {
    expect(chromiumTemplate('https://example.com/search?q={searchTerms}&ie={inputEncoding}')).toBe(
      'https://example.com/search?q=%s&ie=UTF-8'
    )
    expect(
      chromiumTemplate('https://g.example/?{google:baseURL}q={searchTerms}&{google:RLZ}')
    ).toBe('https://g.example/?q=%s')
    expect(chromiumTemplate('javascript:alert({searchTerms})')).toBeNull()
    expect(chromiumTemplate('https://example.com/')).toBeNull()
  })
  it('keeps the engines the user made in Chromium', () => {
    const db = memoryDatabase((d) => {
      d.exec(`CREATE TABLE keywords(id INTEGER PRIMARY KEY, short_name VARCHAR, keyword VARCHAR, url VARCHAR,
        safe_for_autoreplace INTEGER, prepopulate_id INTEGER, starter_pack_id INTEGER, is_active INTEGER)`)
      const add = d.prepare(
        'INSERT INTO keywords(short_name, keyword, url, safe_for_autoreplace, prepopulate_id, starter_pack_id, is_active) VALUES (?,?,?,?,?,?,?)'
      )
      add.run('Google', 'google.com', 'https://www.google.com/search?q={searchTerms}', 0, 1, 0, 1)
      add.run('Bookmarks', '@bookmarks', 'chrome://bookmarks/?q={searchTerms}', 0, 0, 1, 1)
      add.run('MDN', 'mdn', 'https://developer.mozilla.org/search?q={searchTerms}', 0, 0, 0, 1)
      add.run('Noticed', 'noticed.example', 'https://noticed.example/?q={searchTerms}', 1, 0, 0, 0)
      add.run('Used', 'used.example', 'https://used.example/?q={searchTerms}', 1, 0, 0, 1)
      add.run('Off', 'off', 'https://off.example/?q={searchTerms}', 0, 0, 0, 2)
    })
    expect(chromiumSearchEngines(db).engines).toEqual([
      { name: 'MDN', url: 'https://developer.mozilla.org/search?q=%s', keyword: 'mdn' },
      { name: 'Used', url: 'https://used.example/?q=%s', keyword: 'used.example' }
    ])
  })
  it('keeps the engines the user added to Firefox', () => {
    const json = JSON.stringify({
      engines: [
        {
          _name: 'Google',
          _isAppProvided: true,
          _urls: [{ template: 'https://google.com/search?q={searchTerms}' }]
        },
        {
          _name: 'Kagi',
          _loadPath: '[user]',
          _metaData: { alias: '@k' },
          _urls: [
            { template: 'https://kagi.com/search', params: [{ name: 'q', value: '{searchTerms}' }] }
          ]
        }
      ]
    })
    expect(firefoxSearchEngines(mozlz4Encode(json)).engines).toEqual([
      { name: 'Kagi', url: 'https://kagi.com/search?q=%s', keyword: 'k' }
    ])
  })
})

describe('extensions', () => {
  it('lists store extensions from Secure Preferences and Preferences', () => {
    const id = (c: string): string => c.repeat(32)
    const secure = JSON.stringify({
      extensions: {
        settings: {
          [id('a')]: {
            location: 1,
            from_webstore: true,
            state: 1,
            manifest: { name: 'uBlock Origin Lite' }
          },
          [id('b')]: {
            location: 1,
            manifest: {
              name: 'Edge thing',
              update_url: 'https://edge.microsoft.com/extensionwebstorebase/v1/crx'
            }
          },
          [id('c')]: { location: 5, manifest: { name: 'Component' } },
          [id('d')]: { location: 4, manifest: { name: 'Unpacked' } },
          [id('e')]: {
            location: 1,
            from_webstore: true,
            was_installed_by_default: true,
            manifest: { name: 'Default app' }
          }
        }
      }
    })
    const prefs = JSON.stringify({
      extensions: {
        settings: {
          [id('f')]: {
            location: 1,
            from_webstore: true,
            disable_reasons: 1,
            manifest: { name: '__MSG_name__' }
          }
        }
      }
    })
    const read = chromiumExtensions(secure, prefs, null)
    expect(read.extensions).toEqual([
      { id: id('b'), name: 'Edge thing', store: 'edge-add-ons', enabled: true },
      { id: id('f'), name: id('f'), store: 'chrome-web-store', enabled: false },
      { id: id('a'), name: 'uBlock Origin Lite', store: 'chrome-web-store', enabled: true }
    ])
    expect(read.skipped).toBe(1)
  })
})

// ---------------------------------------------------------------------------
// Windows: DPAPI and AES-GCM; cookies
// ---------------------------------------------------------------------------

/** A stand-in for DPAPI: "seals" by prefixing a DPAPI header, so only this fake opens it. */
const HEADER = [0x01, 0x00, 0x00, 0x00, 0xd0, 0x8c, 0x9d, 0xdf]
const dpapiSeal = (bytes: Uint8Array): Uint8Array => new Uint8Array([...HEADER, ...bytes])
const dpapiOpen = async (blob: Uint8Array): Promise<Uint8Array | null> =>
  HEADER.every((b, i) => blob[i] === b) ? blob.subarray(HEADER.length) : null

async function gcmSeal(key: Uint8Array, plain: Uint8Array): Promise<Uint8Array> {
  const k = await crypto.subtle.importKey('raw', new Uint8Array(key), 'AES-GCM', false, ['encrypt'])
  const nonce = crypto.getRandomValues(new Uint8Array(12))
  const sealed = new Uint8Array(
    await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, k, new Uint8Array(plain))
  )
  return new Uint8Array([...new TextEncoder().encode('v10'), ...nonce, ...sealed])
}

const RAW_KEY = new Uint8Array(32).map((_, i) => i * 7)
const LOCAL_STATE = JSON.stringify({
  os_crypt: {
    encrypted_key: btoa(
      String.fromCharCode(...new TextEncoder().encode('DPAPI'), ...dpapiSeal(RAW_KEY))
    )
  }
})

describe('Windows sealed values', () => {
  it('opens Local State’s key and v10 GCM passwords', async () => {
    const gcm = await windowsChromiumKey(LOCAL_STATE, dpapiOpen)
    expect(gcm).not.toBeNull()
    const keys: ChromiumKeys = { v10: null, v11: null, gcm, dpapi: dpapiOpen }
    const sealed = await gcmSeal(RAW_KEY, new TextEncoder().encode('hunter2'))
    expect(await decryptChromiumPassword(sealed, keys)).toBe('hunter2')
    // A pre-Chrome-80 row: the DPAPI blob itself.
    expect(await decryptChromiumPassword(dpapiSeal(new TextEncoder().encode('old')), keys)).toBe(
      'old'
    )
    // App-bound rows stay closed.
    expect(
      await decryptChromiumPassword(
        new TextEncoder().encode('v20xxxxxxxxxxxxxxxxxxxxxxxxxxxxx'),
        keys
      )
    ).toBeNull()
  })
  it('gives no key without DPAPI or a sealed key', async () => {
    expect(await windowsChromiumKey(LOCAL_STATE, null)).toBeNull()
    expect(await windowsChromiumKey('{}', dpapiOpen)).toBeNull()
    expect(await windowsChromiumKey('not json', dpapiOpen)).toBeNull()
  })
  it('opens values to bytes', async () => {
    const gcm = await windowsChromiumKey(LOCAL_STATE, dpapiOpen)
    const sealed = await gcmSeal(RAW_KEY, new Uint8Array([1, 2, 3]))
    expect([...(await decryptOsCrypt(sealed, { v10: null, v11: null, gcm }))!]).toEqual([1, 2, 3])
  })
})

describe('cookies', () => {
  it('reads Chromium cookies, stripping the host digest and leaving expired ones', async () => {
    const gcm = await windowsChromiumKey(LOCAL_STATE, dpapiOpen)
    const digest = new Uint8Array(32).fill(9)
    const value = await gcmSeal(
      RAW_KEY,
      new Uint8Array([...digest, ...new TextEncoder().encode('sid-123')])
    )
    const future = webkit(NOW + 86_400_000 * 30)
    const past = webkit(NOW - 1000)
    const db = memoryDatabase((d) => {
      d.exec(`CREATE TABLE meta(key LONGVARCHAR NOT NULL UNIQUE PRIMARY KEY, value LONGVARCHAR);
        INSERT INTO meta VALUES ('version', '24');
        CREATE TABLE cookies(host_key TEXT, name TEXT, value TEXT, encrypted_value BLOB, path TEXT,
          expires_utc INTEGER, is_secure INTEGER, is_httponly INTEGER, samesite INTEGER, is_persistent INTEGER)`)
      const add = d.prepare('INSERT INTO cookies VALUES (?,?,?,?,?,?,?,?,?,?)')
      add.run('.example.com', 'sid', '', value, '/', future, 1, 1, 1, 1)
      add.run('example.com', 'plain', 'v', new Uint8Array(0), '/app', future, 0, 0, -1, 1)
      add.run('old.example.com', 'gone', 'v', new Uint8Array(0), '/', past, 0, 0, 0, 1)
      add.run(
        'v20.example.com',
        'locked',
        '',
        new TextEncoder().encode('v20' + 'x'.repeat(40)),
        '/',
        future,
        1,
        0,
        0,
        1
      )
    })
    const read = await chromiumCookies(db, { v10: null, v11: null, gcm }, NOW)
    expect(read.cookies).toEqual<ImportedCookie[]>([
      {
        url: 'https://example.com/',
        name: 'sid',
        value: 'sid-123',
        domain: '.example.com',
        path: '/',
        secure: true,
        httpOnly: true,
        sameSite: 'lax',
        expirationDate: Math.floor((NOW + 86_400_000 * 30) / 1000)
      },
      {
        url: 'http://example.com/app',
        name: 'plain',
        value: 'v',
        path: '/app',
        secure: false,
        httpOnly: false,
        sameSite: 'unspecified',
        expirationDate: Math.floor((NOW + 86_400_000 * 30) / 1000)
      }
    ])
    expect(read.unreadable).toBe(1)
    expect(read.invalid).toBe(1)
  })
  it('reads Firefox cookies, leaving container ones behind', () => {
    const db = memoryDatabase((d) => {
      d.exec(`CREATE TABLE moz_cookies(originAttributes TEXT, name TEXT, value TEXT, host TEXT, path TEXT,
        expiry INTEGER, isSecure INTEGER, isHttpOnly INTEGER, sameSite INTEGER)`)
      const add = d.prepare('INSERT INTO moz_cookies VALUES (?,?,?,?,?,?,?,?,?)')
      const exp = Math.floor(NOW / 1000) + 3600
      add.run('', 'a', '1', '.site.example', '/', exp, 1, 0, 2)
      add.run('^userContextId=2', 'b', '2', 'site.example', '/', exp, 1, 0, 0)
      add.run('', 'c', '3', 'ms.example', '/', exp * 1000, 0, 0, 0)
    })
    const read = firefoxCookies(db, NOW)
    expect(read.cookies.map((c) => [c.name, c.sameSite, c.expirationDate])).toEqual([
      ['a', 'strict', Math.floor(NOW / 1000) + 3600],
      ['c', 'no_restriction', Math.floor(NOW / 1000) + 3600]
    ])
  })
})

// ---------------------------------------------------------------------------
// Discovery
// ---------------------------------------------------------------------------

describe('discovering the new browsers', () => {
  const OPTIONS = {
    os: 'linux' as const,
    historyWritable: true,
    passwordsAvailable: true,
    tabsWritable: true,
    extensionsInstallable: true
  }
  it('finds Brave with its tabs, search engines and extensions', async () => {
    const root = '/home/b/.config/BraveSoftware/Brave-Browser'
    const host = new FakeImportHost('/home/b')
      .file(
        `${root}/Local State`,
        JSON.stringify({
          profile: { info_cache: { Default: { name: 'Me', is_using_default_name: false } } }
        })
      )
      .file(`${root}/Default/Bookmarks`, '{}')
      .file(`${root}/Default/Sessions/Session_13400000000000000`, edgeSession())
      .file(`${root}/Default/Web Data`, '')
      .file(
        `${root}/Default/Secure Preferences`,
        JSON.stringify({
          extensions: {
            settings: {
              ['a'.repeat(32)]: { location: 1, from_webstore: true, manifest: { name: 'X' } }
            }
          }
        })
      )
    Object.assign(host, { setCookies: async () => 0 })
    host.file(`${root}/Default/Network/Cookies`, '')
    const [brave] = await discoverSources(host, OPTIONS)
    expect(brave).toMatchObject({
      browser: 'brave',
      family: 'chromium',
      browserName: 'Brave',
      name: 'Me'
    })
    expect(brave.kinds).toEqual([
      'bookmarks',
      'tabs',
      'cookies',
      'searchEngines',
      'extensions',
      'addresses'
    ])
  })
  it('finds Zen with its sessions and says its add-ons stay behind', async () => {
    const root = '/home/b/.zen'
    const host = new FakeImportHost('/home/b')
      .file(
        `${root}/profiles.ini`,
        '[Profile0]\nName=Default (release)\nIsRelative=1\nPath=x.Default (release)\nDefault=1\n'
      )
      .file(`${root}/x.Default (release)/places.sqlite`, '')
      .file(`${root}/x.Default (release)/zen-sessions.jsonlz4`, mozlz4Encode('{}'))
      .file(`${root}/x.Default (release)/search.json.mozlz4`, mozlz4Encode('{}'))
      .dir(`${root}/x.Default (release)/extensions`)
    const sources = await discoverSources(host, OPTIONS)
    const zen = sources.find((s) => s.browser === 'zen')!
    expect(zen).toMatchObject({ family: 'firefox', browserName: 'Zen' })
    expect(zen.kinds).toEqual(['bookmarks', 'history', 'tabs', 'searchEngines'])
    expect(zen.limits.extensions).toMatch(/add-ons do not run in Zenium/)
  })
  it('offers Windows passwords and cookies only with DPAPI', async () => {
    const local = 'C:/Users/b/AppData/Local'
    const root = `${local}/Microsoft/Edge/User Data`
    const make = (): FakeImportHost =>
      new FakeImportHost('C:/Users/b', { LOCALAPPDATA: local })
        .file(`${root}/Default/Login Data`, '')
        .file(`${root}/Default/Bookmarks`, '{}')
    const without = await discoverSources(make(), { ...OPTIONS, os: 'win32' })
    expect(without[0].kinds).not.toContain('passwords')
    expect(without[0].limits.passwords).toMatch(/Export them from Microsoft Edge/)
    const host = make()
    ;(host as unknown as { unprotectData: typeof dpapiOpen }).unprotectData = dpapiOpen
    const withDpapi = await discoverSources(host, { ...OPTIONS, os: 'win32' })
    expect(withDpapi[0].kinds).toContain('passwords')
  })
  it('says why app-bound Windows cookies stay behind', async () => {
    const local = 'C:/Users/b/AppData/Local'
    const root = `${local}/Microsoft/Edge/User Data`
    const host = new FakeImportHost('C:/Users/b', { LOCALAPPDATA: local })
      .file(
        `${root}/Local State`,
        JSON.stringify({ os_crypt: { encrypted_key: 'x', app_bound_encrypted_key: 'y' } })
      )
      .file(`${root}/Default/Bookmarks`, '{}')
      .file(`${root}/Default/Network/Cookies`, '')
    Object.assign(host, { setCookies: async () => 0, unprotectData: dpapiOpen })
    const [edge] = await discoverSources(host, { ...OPTIONS, os: 'win32' })
    expect(edge.kinds).not.toContain('cookies')
    expect(edge.limits.cookies).toBeTruthy()
  })
  it('finds Opera’s single profile and Arc’s sidebar', async () => {
    const host = new FakeImportHost('/Users/b')
      .file('/Users/b/Library/Application Support/com.operasoftware.Opera/Bookmarks', '{}')
      .file('/Users/b/Library/Application Support/Arc/User Data/Default/Bookmarks', '{}')
      .file('/Users/b/Library/Application Support/Arc/User Data/Profile 1/Bookmarks', '{}')
      .file('/Users/b/Library/Application Support/Arc/StorableSidebar.json', '{}')
    const sources = await discoverSources(host, { ...OPTIONS, os: 'darwin' })
    const arc = sources.filter((s) => s.browser === 'arc')
    expect(arc.map((s) => s.kinds.includes('tabs'))).toEqual([true, false])
    const opera = sources.find((s) => s.browser === 'opera')!
    expect(opera).toMatchObject({
      name: 'Opera',
      path: '/Users/b/Library/Application Support/com.operasoftware.Opera'
    })
  })
})

describe('exporting Spaces for another browser', () => {
  it('writes essentials and each Space’s tabs and folders as bookmark folders', () => {
    const tab = (url: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
      url,
      title: url,
      pinnedUrl: null,
      customTitle: null,
      folderId: null,
      ...extra
    })
    const model = {
      tabs: {
        e: tab('https://mail.example/', { title: 'Mail' }),
        a: tab('https://a.example/', { title: 'A', folderId: 'f' }),
        b: tab('zen://settings'),
        c: tab('https://c.example/', { customTitle: 'Renamed' })
      },
      essentialTabIds: ['e'],
      spaces: [
        { id: 's', name: 'Work', tabIds: ['a', 'b', 'c'] },
        { id: 'w', name: 'Private', tabIds: ['c'], windowId: 'win-1' }
      ],
      folders: { f: { id: 'f', spaceId: 's', name: 'Docs' } }
    }
    const folder = spacesExportFolder(model as never)
    expect(folder).toEqual({
      title: 'Zenium Spaces',
      children: [
        { title: 'Essentials', children: [{ title: 'Mail', url: 'https://mail.example/' }] },
        {
          title: 'Work',
          children: [
            { title: 'Docs', children: [{ title: 'A', url: 'https://a.example/' }] },
            { title: 'Renamed', url: 'https://c.example/' }
          ]
        }
      ]
    })
    const html = serializeNetscapeHtml(new BookmarkTree([]), {
      product: 'Zenium',
      now: NOW,
      extra: [folder]
    })
    const parsed = parseNetscapeHtml(html)
    expect(JSON.stringify(parsed.items)).toContain('https://a.example/')
    expect(html).toContain('<H3 ADD_DATE')
    expect(html).toContain('>Zenium Spaces</H3>')
  })
})
