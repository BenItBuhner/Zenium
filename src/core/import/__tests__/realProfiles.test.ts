// The report goes to a file CI uploads: the core itself never touches Node's file APIs.
// eslint-disable-next-line no-restricted-imports
import { writeFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { Browser } from '../../browser'
import type { ImportedCookie } from '../../platform'
import { ElectronImportHost } from '../../../main/platform/importHost'
import { ImportService, KIND_ORDER } from '../service'

/*
 * The import engine against real browser profiles on the machine running the tests, with the
 * desktop's own host (real files, `node:sqlite`, the real keyring / DPAPI). Off unless
 * `ZENIUM_REAL_PROFILES` is set: CI sets it on runners where it first made the profiles with
 * the real browsers (Chromium on Linux, Edge and Chrome on Windows). Writes go to stand-ins and
 * the report is printed, so a run shows exactly what a user's import would bring.
 *
 * `ZENIUM_REAL_EXPECT` is a JSON list of `{ browser, kind, min, includes? }` the run must meet.
 */

interface Expectation {
  browser: string
  kind: string
  min: number
  includes?: string
}

function standIn(os: NodeJS.Platform): {
  browser: Browser
  written: Record<string, string[]>
  host: ElectronImportHost
} {
  const written: Record<string, string[]> = {}
  const note = (kind: string, item: string): void => {
    ;(written[kind] ??= []).push(item)
  }
  const host = new ElectronImportHost()
  host.connectCookies(async (_container, cookies: readonly ImportedCookie[]) => {
    for (const c of cookies) note('cookies', `${c.url} ${c.name}=${c.value.slice(0, 24)}`)
    return cookies.length
  })
  const model = {
    tabs: {} as Record<string, { url: string; title: string; pinnedUrl: null }>,
    essentialTabIds: [] as string[],
    spaces: [] as Array<{ id: string; name: string; tabIds: string[] }>,
    folders: {} as Record<string, { id: string; spaceId: string; name: string; collapsed: boolean }>
  }
  let n = 0
  const engines: Array<{ name: string; searchUrl: string }> = []
  const browser = {
    platform: {
      info: { os: os === 'win32' ? 'win32' : os === 'darwin' ? 'darwin' : 'linux', version: '0' },
      capabilities: { passwords: true },
      importHost: host,
      dialogs: { pickTextFiles: async () => [] }
    },
    state: {
      model,
      commit: () => undefined,
      commitVolatile: () => undefined,
      get searchEngines() {
        return engines
      }
    },
    focusedWindow: () => ({}),
    tabs: {
      createTab: (opts: {
        url: string
        spaceId?: string
        essential?: boolean
        pinned?: boolean
      }) => {
        const id = `t${++n}`
        const tab = { url: opts.url, title: '', pinnedUrl: null }
        model.tabs[id] = tab
        if (opts.essential) model.essentialTabIds.push(id)
        else model.spaces.find((s) => s.id === opts.spaceId)?.tabIds.push(id)
        const space = model.spaces.find((s) => s.id === opts.spaceId)?.name ?? 'Essentials'
        note('tabs', `${space}${opts.pinned ? ' (pinned)' : ''}: ${opts.url}`)
        return tab
      }
    },
    createFolder: (spaceId: string, name: string) => {
      const folder = { id: `f${++n}`, spaceId, name, collapsed: false }
      model.folders[folder.id] = folder
      return folder
    },
    history: {
      visit: () => undefined,
      importVisits: async (visits: Array<{ url: string }>) => {
        for (const v of visits) note('history', v.url)
        return { imported: visits.length, skipped: 0 }
      }
    },
    bookmarks: {
      importDocument: (doc: { items: unknown[] }) => {
        const count = JSON.stringify(doc.items).split('"url"').length - 1
        note('bookmarks', `${count} bookmarks`)
        return { bookmarks: count, folders: 0, folderId: 'f' }
      }
    },
    passwords: {
      store: {
        unlocked: () => true,
        importRows: (rows: Array<{ url: string; username: string }>) => {
          for (const r of rows) note('passwords', `${r.url} ${r.username}`)
          return { added: rows.length, replaced: 0, skipped: 0, invalid: 0 }
        },
        listAddresses: () => [],
        addAddress: () => undefined
      },
      unlock: async () => ({ status: 'ok' })
    },
    searchEngines: {
      add: (name: string, url: string) => {
        engines.push({ name, searchUrl: url })
        note('searchEngines', `${name} ${url}`)
        return name
      }
    },
    extensions: {
      installImported: async (id: string) => {
        note('extensions', id)
        return 'installed' as const
      }
    }
  }
  return { browser: browser as unknown as Browser, written, host }
}

describe.runIf(process.env.ZENIUM_REAL_PROFILES)('real browser profiles on this machine', () => {
  it('finds them and imports every kind they hold', async () => {
    const { browser, written } = standIn(process.platform)
    const service = new ImportService(browser)
    const sources = (await service.sources()).filter((s) => s.family !== 'file')
    const report: Record<string, unknown> = {}
    for (const source of sources) {
      const kinds = KIND_ORDER.filter((k) => source.kinds.includes(k))
      const result = await service.run(source.id, kinds)
      report[`${source.browser}:${source.profileId}`] = {
        running: source.running,
        kinds,
        limits: source.limits,
        status: result?.status,
        error: result?.error,
        results: result?.results
      }
      service.dismiss()
    }
    const text = JSON.stringify({ report, written }, null, 2)
    if (process.env.ZENIUM_REAL_REPORT) writeFileSync(process.env.ZENIUM_REAL_REPORT, text)
    else console.log('IMPORT REPORT', text)
    const expectations = JSON.parse(process.env.ZENIUM_REAL_EXPECT ?? '[]') as Expectation[]
    for (const e of expectations) {
      const entry = Object.entries(report).find(([key]) => key.startsWith(`${e.browser}:`))
      expect(entry, `${e.browser} found`).toBeDefined()
      const results = (entry![1] as { results?: Record<string, { imported: number }> }).results
      expect(results?.[e.kind]?.imported ?? 0, `${e.browser} ${e.kind}`).toBeGreaterThanOrEqual(
        e.min
      )
      if (e.includes)
        expect((written[e.kind] ?? []).join('\n'), `${e.browser} ${e.kind}`).toContain(e.includes)
    }
  }, 300_000)
})
