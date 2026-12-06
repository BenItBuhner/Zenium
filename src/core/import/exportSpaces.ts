import type { NetscapeExtraFolder } from '../../shared/netscape'
import type { Tab } from '../../shared/types'
import { foldersOf, type Model } from '../model'

/**
 * Zenium's sidebar as bookmark folders, for the export a move to another browser takes: a
 * "Zenium spaces" folder holding the essentials and one folder per space – its pinned tabs,
 * its folders as sub-folders, then its other tabs. Private and window-only spaces stay out;
 * browser pages (`zen://`, blank tabs) have no address another browser could open.
 */
export function spacesExportFolder(model: Model): NetscapeExtraFolder {
  const link = (tab: Tab | undefined): { title: string; url: string } | null => {
    if (!tab) return null
    const url = tab.pinnedUrl ?? tab.url
    if (!/^(https?|ftp|file):/i.test(url)) return null
    return { title: tab.customTitle || tab.title || url, url }
  }
  const children: NetscapeExtraFolder['children'] = []
  const essentials = model.essentialTabIds.flatMap((id) => link(model.tabs[id]) ?? [])
  if (essentials.length) children.push({ title: 'Essentials', children: essentials })
  for (const space of model.spaces) {
    if (space.windowId) continue
    const folders = new Map(
      foldersOf(model, space.id).map((f) => [
        f.id,
        { title: f.name, children: [] as NetscapeExtraFolder['children'] }
      ])
    )
    const items: NetscapeExtraFolder['children'] = []
    const placed = new Set<string>()
    for (const id of space.tabIds) {
      const tab = model.tabs[id]
      const entry = link(tab)
      if (!tab || !entry) continue
      const folder = tab.folderId ? folders.get(tab.folderId) : undefined
      if (folder) {
        if (!placed.has(tab.folderId!)) {
          placed.add(tab.folderId!)
          items.push(folder)
        }
        folder.children.push(entry)
      } else items.push(entry)
    }
    if (items.length) children.push({ title: space.name || 'Space', children: items })
  }
  return { title: 'Zenium Spaces', children }
}
