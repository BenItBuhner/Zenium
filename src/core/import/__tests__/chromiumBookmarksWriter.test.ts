// Test fixtures and oracle: Node's file reads and MD5.
// eslint-disable-next-line no-restricted-imports
import { createHash } from 'node:crypto'
// eslint-disable-next-line no-restricted-imports
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { addToChromiumBookmarks, chromiumChecksums } from '../chromiumBookmarksWriter'
import { parseChromiumBookmarks } from '../chromiumBookmarks'

const fixture = readFileSync(new URL('./fixtures/chrome-bookmarks.json', import.meta.url), 'utf8')

/** Chrome's checksum written out longhand (bookmark_codec.cc), independent of the writer's. */
function oracle(roots: Record<string, unknown>): string {
  const hash = createHash('md5')
  const visit = (n: Record<string, unknown>): void => {
    hash.update(String(n.id), 'utf8')
    hash.update(Buffer.from(String(n.name), 'utf16le'))
    if (n.type === 'url') {
      hash.update('url', 'utf8')
      hash.update(String(n.url), 'utf8')
      return
    }
    hash.update('folder', 'utf8')
    for (const c of (n.children as Record<string, unknown>[]) ?? []) visit(c)
  }
  const standard = ['bookmark_bar', 'other', 'synced']
  for (const k of standard) if (roots[k]) visit(roots[k] as Record<string, unknown>)
  for (const k of Object.keys(roots))
    if (!standard.includes(k)) visit(roots[k] as Record<string, unknown>)
  return hash.digest('hex')
}

describe('addToChromiumBookmarks', () => {
  it('adds bookmarks and folders, keeps everything else, and stamps Chrome’s checksum', () => {
    let n = 0
    const result = addToChromiumBookmarks(
      fixture,
      [
        { path: ['bar'], url: 'https://new.test/', title: 'New' },
        { path: ['bar', 'Zenium', 'Reading'], url: 'https://read.test/', title: 'Read' },
        { path: ['bar'], url: 'https://zenium.app/', title: 'Already there' }
      ],
      Date.UTC(2026, 11, 13),
      () => `00000000-0000-4000-8000-00000000000${++n}`
    )
    expect(result.added).toBe(2)
    const data = JSON.parse(result.text)
    expect(data.checksum).toBe(oracle(data.roots))
    expect(data.checksum).toBe(chromiumChecksums(data.roots).md5)
    const bar = data.roots.bookmark_bar.children
    const added = bar.find((c: { url?: string }) => c.url === 'https://new.test/')
    expect(added).toMatchObject({ type: 'url', name: 'New', date_added: '13441593600000000' })
    const folder = bar.find(
      (c: { name: string; type: string }) => c.type === 'folder' && c.name === 'Zenium'
    )
    expect(folder.children[0]).toMatchObject({ type: 'folder', name: 'Reading' })
    // Ids stay unique.
    const ids: string[] = []
    const walk = (x: { id: string; children?: unknown[] }): void => {
      ids.push(x.id)
      for (const c of (x.children ?? []) as { id: string }[]) walk(c)
    }
    for (const r of Object.values(data.roots) as { id: string }[]) walk(r)
    expect(new Set(ids).size).toBe(ids.length)
    // The importer reads it back.
    const urls = JSON.stringify(parseChromiumBookmarks(result.text).items)
    expect(urls).toContain('https://read.test/')
    // Original entries are untouched.
    expect(JSON.stringify(JSON.parse(fixture).roots.other)).toBe(JSON.stringify(data.roots.other))
  })

  it('hashes Edge’s extra roots after the standard three, and leaves Workspaces out of the bookmarks', () => {
    const edge = JSON.parse(fixture)
    edge.roots.workspaces_v2 = {
      children: [{ id: '90', name: 'Trip plánning', type: 'url', url: 'https://ws.test/' }],
      id: '89',
      name: 'Workspaces',
      type: 'folder'
    }
    const result = addToChromiumBookmarks(JSON.stringify(edge), [
      { path: ['other'], url: 'https://edge-new.test/', title: 'Nové' }
    ])
    const data = JSON.parse(result.text)
    expect(data.checksum).toBe(oracle(data.roots))
    expect(JSON.stringify(parseChromiumBookmarks(result.text).items)).not.toContain('ws.test')
  })

  it('writes nothing when there is nothing new', () => {
    const result = addToChromiumBookmarks(fixture, [
      { path: ['bar'], url: 'https://zenium.app/', title: 'x' }
    ])
    expect(result).toEqual({ text: fixture, added: 0 })
  })
})
