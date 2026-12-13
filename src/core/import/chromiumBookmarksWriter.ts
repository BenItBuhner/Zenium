import { Md5 } from '../../shared/md5'
import { sha256 } from '../../shared/sha256'
import { epochMsToWebkit } from './time'
import type { LinkEntry, LinkSlot } from './browserLink'

/**
 * Adds bookmarks to a Chrome or Edge `Bookmarks` file (the push half of "Keep in sync",
 * `linkedBrowsers.ts`). Only ever adds: nothing the other browser holds is renamed, moved or
 * removed. Written only while that browser is closed, since a running one keeps its tree in
 * memory and would write over the file.
 *
 * The file's `checksum` (and `checksum_sha256` when present) is recomputed the way
 * `components/bookmarks/browser/bookmark_codec.cc` does: depth first from the bar, other and
 * mobile roots (then any root Edge adds, in file order), each folder hashing its id, its title (UTF-16LE) and "folder", each URL its id,
 * title, "url" and the URL.
 */

const ROOT_KEY: Record<LinkSlot, string> = {
  bar: 'bookmark_bar',
  other: 'other',
  mobile: 'synced'
}

interface ChromiumNode {
  id?: string
  name?: string
  type?: string
  url?: string
  guid?: string
  children?: ChromiumNode[]
  [key: string]: unknown
}

export interface ChromiumWriteResult {
  text: string
  added: number
}

/** Add `entries` (URLs not yet in the file) under their folders, creating folders by title. */
export function addToChromiumBookmarks(
  text: string,
  entries: readonly LinkEntry[],
  now: number = Date.now(),
  uuid: () => string = () => crypto.randomUUID()
): ChromiumWriteResult {
  const data = JSON.parse(text) as { roots?: Record<string, ChromiumNode>; [k: string]: unknown }
  const roots = data.roots
  if (!roots || typeof roots !== 'object') throw new Error('The Bookmarks file has no roots.')
  let nextId = maxId(roots) + 1
  const stamp = epochMsToWebkit(now)
  const seen = new Set<string>()
  walk(roots, (node) => {
    if (node.type === 'url' && typeof node.url === 'string') seen.add(node.url)
  })
  let added = 0
  for (const entry of entries) {
    if (!entry.url || seen.has(entry.url)) continue
    const [slot, ...folders] = entry.path
    const root = roots[ROOT_KEY[slot as LinkSlot]]
    if (!root || !Array.isArray(root.children)) continue
    let parent = root
    for (const title of folders) {
      const children = parent.children!
      let child = children.find((c) => c.type === 'folder' && c.name === title)
      if (!child) {
        child = {
          children: [],
          date_added: stamp,
          date_last_used: '0',
          date_modified: stamp,
          guid: uuid(),
          id: String(nextId++),
          name: title,
          type: 'folder'
        }
        children.push(child)
      }
      parent = child
    }
    parent.children!.push({
      date_added: stamp,
      date_last_used: '0',
      guid: uuid(),
      id: String(nextId++),
      name: entry.title || entry.url,
      type: 'url',
      url: entry.url
    })
    parent.date_modified = stamp
    seen.add(entry.url)
    added += 1
  }
  if (added === 0) return { text, added: 0 }
  const { md5, sha } = chromiumChecksums(roots)
  data.checksum = md5
  if (typeof data.checksum_sha256 === 'string') data.checksum_sha256 = sha
  return { text: JSON.stringify(data, null, 3), added }
}

/** A profile that never saved a bookmark has no file: the three roots as Chrome first writes them. */
export function emptyChromiumBookmarks(): string {
  const root = (id: string, name: string, guid: string): ChromiumNode => ({
    children: [],
    date_added: '0',
    date_last_used: '0',
    date_modified: '0',
    guid,
    id,
    name,
    type: 'folder'
  })
  return JSON.stringify({
    checksum: '',
    roots: {
      // Chromium's fixed permanent-node GUIDs (`bookmarks::kBookmarkBarNodeUuid`…).
      bookmark_bar: root('1', 'Bookmarks bar', '0bc5d13f-2cba-5d74-951f-3f233fe6c908'),
      other: root('2', 'Other bookmarks', '82b081ec-3dd3-529c-8475-ab6c344590dd'),
      synced: root('3', 'Mobile bookmarks', '4cf2e351-0e85-532b-bb37-df045d8f8d0f')
    },
    version: 1
  })
}

/** The file's checksums over its roots, as Chrome writes them (MD5 hex, SHA-256 hex). */
export function chromiumChecksums(roots: Record<string, ChromiumNode>): {
  md5: string
  sha: string
} {
  const chunks: Uint8Array[] = []
  const utf8 = (s: string): void => {
    chunks.push(new TextEncoder().encode(s))
  }
  const utf16 = (s: string): void => {
    const bytes = new Uint8Array(s.length * 2)
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i)
      bytes[i * 2] = c & 0xff
      bytes[i * 2 + 1] = c >> 8
    }
    chunks.push(bytes)
  }
  const visit = (node: ChromiumNode): void => {
    utf8(String(node.id ?? ''))
    utf16(String(node.name ?? ''))
    if (node.type === 'url') {
      utf8('url')
      utf8(String(node.url ?? ''))
      return
    }
    utf8('folder')
    for (const child of node.children ?? []) visit(child)
  }
  const standard = ['bookmark_bar', 'other', 'synced']
  for (const key of standard) if (roots[key]) visit(roots[key])
  // Edge keeps more roots (`workspaces_v2`) and hashes them after these, in the file's order.
  for (const [key, root] of Object.entries(roots))
    if (!standard.includes(key) && root && typeof root === 'object') visit(root)
  const md5 = new Md5()
  let total = 0
  for (const c of chunks) {
    md5.update(c)
    total += c.length
  }
  const all = new Uint8Array(total)
  let at = 0
  for (const c of chunks) {
    all.set(c, at)
    at += c.length
  }
  const sha = [...sha256(all)].map((b) => b.toString(16).padStart(2, '0')).join('')
  return { md5: md5.hex(), sha }
}

function walk(roots: Record<string, ChromiumNode>, fn: (node: ChromiumNode) => void): void {
  const visit = (node: ChromiumNode): void => {
    fn(node)
    for (const child of node.children ?? []) visit(child)
  }
  for (const root of Object.values(roots)) if (root && typeof root === 'object') visit(root)
}

function maxId(roots: Record<string, ChromiumNode>): number {
  let max = 0
  walk(roots, (node) => {
    const n = Number(node.id)
    if (Number.isFinite(n) && n > max) max = n
  })
  return max
}
