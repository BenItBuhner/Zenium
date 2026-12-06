import { DEFAULT_CONTAINER_ID } from '../../shared/types'
import type { Browser } from '../browser'
import { createSpace, foldersOf } from '../model'
import type { ZenWindow } from '../window'
import type { ImportedSession, ImportedSidebarItem, ImportedTab } from './sessions'

/**
 * Another browser's open tabs written into Zenium: each source space becomes a Zenium space of
 * the same name (the one already there when a space has that name, so importing twice adds
 * nothing twice), pinned tabs pinned, folders as folders, essentials as essentials. Every tab
 * comes in asleep: it shows its title and loads when it is opened, so a hundred imported tabs
 * cost nothing until used.
 */
export interface SessionWriteResult {
  imported: number
  duplicates: number
  /** The first space made or filled, for the result's "Show" target. */
  spaceId: string | null
}

export function writeSession(
  browser: Browser,
  session: ImportedSession,
  win: ZenWindow = browser.focusedWindow()
): SessionWriteResult {
  const model = browser.state.model
  const result: SessionWriteResult = { imported: 0, duplicates: 0, spaceId: null }
  const urlOf = (id: string): string | undefined => {
    const tab = model.tabs[id]
    return tab ? (tab.pinnedUrl ?? tab.url) : undefined
  }
  const open = (
    entry: ImportedTab,
    opts: { spaceId?: string; pinned?: boolean; essential?: boolean; folderId?: string | null }
  ): void => {
    const tab = browser.tabs.createTab({ url: entry.url, active: false, load: false, ...opts }, win)
    if (entry.title) tab.title = entry.title
    result.imported += 1
  }

  const essentials = new Set(model.essentialTabIds.map(urlOf))
  for (const entry of session.essentials) {
    if (essentials.has(entry.url)) {
      result.duplicates += 1
      continue
    }
    essentials.add(entry.url)
    open(entry, { essential: true })
  }

  for (const source of session.spaces) {
    let space = model.spaces.find((s) => !s.windowId && s.name === source.name)
    if (!space) {
      space = createSpace(source.name, source.icon ?? '', DEFAULT_CONTAINER_ID)
      model.spaces.push(space)
    }
    result.spaceId ??= space.id
    const spaceId = space.id
    const present = new Set(space.tabIds.map(urlOf))
    const place = (items: ImportedSidebarItem[], pinned: boolean): void => {
      for (const item of items) {
        if (item.type === 'tab') {
          if (present.has(item.url)) {
            result.duplicates += 1
            continue
          }
          present.add(item.url)
          open(item, { spaceId, pinned })
          continue
        }
        const fresh = item.tabs.filter((t) => !present.has(t.url))
        result.duplicates += item.tabs.length - fresh.length
        if (fresh.length === 0) continue
        const folder =
          foldersOf(model, spaceId).find((f) => f.name === item.name) ??
          browser.createFolder(spaceId, item.name, '📁', win, { rename: false })
        if (item.collapsed) folder.collapsed = true
        for (const t of fresh) {
          present.add(t.url)
          // Zenium folders sit among the regular tabs, whatever section they came from.
          open(t, { spaceId, pinned: false, folderId: folder.id })
        }
      }
    }
    place(source.pinned, true)
    place(source.tabs, false)
    // A new space opens on its first imported tab, not on an essential from elsewhere.
    if (!space.activeTabId) space.activeTabId = space.tabIds[0] ?? null
  }
  browser.state.commit()
  return result
}
