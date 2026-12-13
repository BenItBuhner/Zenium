import type { BookmarkNode } from '../../shared/types'
import { BOOKMARKS_BAR_ID, MOBILE_BOOKMARKS_ID, OTHER_BOOKMARKS_ID } from '../../shared/bookmarks'
import type { ImportedBookmarkItem } from './types'

/**
 * The bookmark half of "Keep in sync" with another browser on this computer
 * (`linkedBrowsers.ts`), as pure planning so it can be tested without a disk.
 *
 * Both trees are flattened to entries placed by a path: the root slot (the bar, Other
 * bookmarks, Mobile bookmarks) and the folder titles under it. A three-way comparison against
 * what the other browser held at the last sync (`base`) says what changed THERE since:
 *
 * - added there: added to Zenium at the same path, unless Zenium already has that URL anywhere;
 * - removed there: removed from Zenium where it still sits at the same path;
 * - renamed there: renamed in Zenium where Zenium still has the old title.
 *
 * Going the other way (`planPush`) only adds: a URL saved in Zenium since the last sync that the
 * other browser does not hold. Nothing in the other browser is ever removed or renamed by Zenium,
 * and a URL Zenium deleted is not brought back while the other browser keeps it unchanged.
 */

export type LinkSlot = 'bar' | 'other' | 'mobile'

export interface LinkEntry {
  /** `[slot, ...folder titles]`. */
  path: string[]
  /** Empty for a folder. */
  url: string
  title: string
}

/** What the other browser held at the last sync: entry key → title. */
export type LinkBase = Record<string, string>

const SEP = '\u001f'

export function entryKey(entry: Pick<LinkEntry, 'path' | 'url'>): string {
  return `${entry.path.join(SEP)}\u001e${entry.url}`
}

const MOBILE_TITLE = /^mobile bookmarks$/i

/** The importers' tree (`parseChromiumBookmarks`, Firefox's, Safari's) as entries. */
export function flattenImported(items: readonly ImportedBookmarkItem[]): LinkEntry[] {
  const out: LinkEntry[] = []
  const walk = (list: readonly ImportedBookmarkItem[], path: string[]): void => {
    for (const item of list) {
      if (item.type === 'url') {
        out.push({ path, url: item.url, title: item.title })
        continue
      }
      const next = [...path, item.title]
      out.push({ path: next, url: '', title: item.title })
      walk(item.children, next)
    }
  }
  for (const item of items) {
    if (item.type === 'url') {
      out.push({ path: ['other'], url: item.url, title: item.title })
      continue
    }
    if (item.toolbar) walk(item.children, ['bar'])
    else if (item.unfiled) walk(item.children, ['other'])
    else if (MOBILE_TITLE.test(item.title)) walk(item.children, ['mobile'])
    else {
      out.push({ path: ['other', item.title], url: '', title: item.title })
      walk(item.children, ['other', item.title])
    }
  }
  return out
}

const SLOT_OF_ROOT: Record<string, LinkSlot> = {
  [BOOKMARKS_BAR_ID]: 'bar',
  [OTHER_BOOKMARKS_ID]: 'other',
  [MOBILE_BOOKMARKS_ID]: 'mobile'
}

export const ROOT_OF_SLOT: Record<LinkSlot, string> = {
  bar: BOOKMARKS_BAR_ID,
  other: OTHER_BOOKMARKS_ID,
  mobile: MOBILE_BOOKMARKS_ID
}

export interface ZeniumEntry extends LinkEntry {
  id: string
}

/** Zenium's own tree as entries, each with its node id. */
export function flattenZenium(nodes: readonly BookmarkNode[]): ZeniumEntry[] {
  const children = new Map<string, BookmarkNode[]>()
  for (const n of nodes) {
    if (!n.parentId) continue
    const list = children.get(n.parentId) ?? []
    list.push(n)
    children.set(n.parentId, list)
  }
  const out: ZeniumEntry[] = []
  const walk = (parentId: string, path: string[]): void => {
    const list = (children.get(parentId) ?? []).slice().sort((a, b) => a.index - b.index)
    for (const n of list) {
      if (n.type === 'url') {
        out.push({ id: n.id, path, url: n.url ?? '', title: n.title })
        continue
      }
      const next = [...path, n.title]
      out.push({ id: n.id, path: next, url: '', title: n.title })
      walk(n.id, next)
    }
  }
  for (const [rootId, slot] of Object.entries(SLOT_OF_ROOT)) walk(rootId, [slot])
  return out
}

export type PullOp =
  | { type: 'add'; entry: LinkEntry }
  | { type: 'move'; id: string; entry: LinkEntry }
  | { type: 'remove'; id: string }
  | { type: 'rename'; id: string; title: string }

/**
 * What to do in Zenium for what changed in the other browser since `base`. With no base (the
 * first sync) everything the other browser holds is new, so its bookmarks come in, minus the
 * URLs Zenium already has. A bookmark that left one path there and arrived at another (a move,
 * or its folder renamed) moves in Zenium rather than being removed.
 */
export function planPull(
  source: readonly LinkEntry[],
  base: LinkBase | null,
  zenium: readonly ZeniumEntry[]
): PullOp[] {
  const zByKey = new Map<string, ZeniumEntry>()
  const zByUrl = new Map<string, ZeniumEntry[]>()
  for (const z of zenium) {
    const key = entryKey(z)
    if (!zByKey.has(key)) zByKey.set(key, z)
    if (z.url) zByUrl.set(z.url, [...(zByUrl.get(z.url) ?? []), z])
  }
  const now = new Map<string, LinkEntry>()
  for (const s of source) if (!now.has(entryKey(s))) now.set(entryKey(s), s)
  const before = base ?? {}

  // Removed there (bookmarks; folders are settled at the end).
  const removing = new Set<string>()
  const removedFolders: ZeniumEntry[] = []
  for (const key of Object.keys(before)) {
    if (now.has(key)) continue
    const z = zByKey.get(key)
    if (!z) continue
    if (z.url) removing.add(z.id)
    else removedFolders.push(z)
  }

  const ops: PullOp[] = []
  const placed = new Set<string>()
  for (const [key, s] of now) {
    if (key in before) {
      const old = before[key]
      if (old !== s.title && s.url) {
        const z = zByKey.get(key)
        if (z && z.title === old) ops.push({ type: 'rename', id: z.id, title: s.title })
      }
      continue
    }
    if (!s.url || placed.has(s.url)) continue
    placed.add(s.url)
    const held = zByUrl.get(s.url) ?? []
    if (held.length === 0) {
      ops.push({ type: 'add', entry: s })
      continue
    }
    // Zenium has it only where it is leaving: it moved there.
    if (held.every((z) => removing.has(z.id))) {
      const [first, ...rest] = held
      removing.delete(first.id)
      ops.push({ type: 'move', id: first.id, entry: s })
      for (const z of rest) removing.delete(z.id)
      for (const z of rest) ops.push({ type: 'remove', id: z.id })
    }
  }
  for (const id of removing) ops.push({ type: 'remove', id })

  if (removedFolders.length) {
    const gone = new Set(ops.filter((o) => o.type === 'remove').map((o) => o.id))
    const moved = new Set(ops.filter((o) => o.type === 'move').map((o) => o.id))
    removedFolders.sort((a, b) => b.path.length - a.path.length)
    for (const folder of removedFolders) {
      const inside = zenium.filter(
        (z) =>
          z.id !== folder.id &&
          z.path.length >= folder.path.length &&
          folder.path.every((p, i) => z.path[i] === p) &&
          !gone.has(z.id) &&
          !moved.has(z.id)
      )
      if (inside.length === 0) {
        ops.push({ type: 'remove', id: folder.id })
        gone.add(folder.id)
      }
    }
  }
  return ops
}

/**
 * The bookmarks to add to the other browser: URLs Zenium holds that it did not hold at the last
 * sync (`known`) and that the other browser does not hold anywhere.
 */
export function planPush(
  zenium: readonly ZeniumEntry[],
  known: ReadonlySet<string>,
  source: readonly LinkEntry[]
): LinkEntry[] {
  const there = new Set(source.filter((s) => s.url).map((s) => s.url))
  const out: LinkEntry[] = []
  for (const z of zenium) {
    if (!z.url || known.has(z.url) || there.has(z.url)) continue
    there.add(z.url)
    out.push({ path: z.path, url: z.url, title: z.title })
  }
  return out
}

/** The base to keep after a sync: what the other browser holds now. */
export function baseOf(source: readonly LinkEntry[]): LinkBase {
  const out: LinkBase = {}
  for (const s of source) out[entryKey(s)] = s.title
  return out
}
