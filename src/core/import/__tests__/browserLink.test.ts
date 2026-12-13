import { describe, expect, it } from 'vitest'
import type { BookmarkNode } from '../../../shared/types'
import {
  baseOf,
  flattenImported,
  flattenZenium,
  planPull,
  planPush,
  type LinkEntry
} from '../browserLink'
import { bookmark, folder } from '../types'

const node = (
  id: string,
  parentId: string | null,
  index: number,
  title: string,
  url?: string
): BookmarkNode => ({
  id,
  parentId,
  index,
  type: url ? 'url' : 'folder',
  title,
  ...(url ? { url } : {}),
  dateAdded: 0
})

const roots = [
  node('0', null, 0, 'root'),
  node('1', '0', 0, 'Bookmarks bar'),
  node('2', '0', 1, 'Other bookmarks'),
  node('3', '0', 2, 'Mobile bookmarks')
]

const edge = (bar: LinkEntry[] = []): LinkEntry[] => bar

describe('flatten', () => {
  it('places the importers’ roots on the bar, Other and Mobile slots', () => {
    const entries = flattenImported([
      folder(
        'Favorites bar',
        [bookmark('A', 'https://a.test/'), folder('Work', [bookmark('B', 'https://b.test/')])],
        { toolbar: true }
      ),
      folder('Other favorites', [bookmark('C', 'https://c.test/')], { unfiled: true }),
      folder('Mobile bookmarks', [bookmark('D', 'https://d.test/')])
    ])
    expect(entries.map((e) => [e.path.join('/'), e.url])).toEqual([
      ['bar', 'https://a.test/'],
      ['bar/Work', ''],
      ['bar/Work', 'https://b.test/'],
      ['other', 'https://c.test/'],
      ['mobile', 'https://d.test/']
    ])
  })

  it('reads Zenium’s tree from its three roots', () => {
    const z = flattenZenium([
      ...roots,
      node('f', '1', 1, 'Work'),
      node('a', '1', 0, 'A', 'https://a.test/'),
      node('b', 'f', 0, 'B', 'https://b.test/')
    ])
    expect(z.map((e) => [e.id, e.path.join('/'), e.url])).toEqual([
      ['a', 'bar', 'https://a.test/'],
      ['f', 'bar/Work', ''],
      ['b', 'bar/Work', 'https://b.test/']
    ])
  })
})

describe('planPull', () => {
  const A = { path: ['bar'], url: 'https://a.test/', title: 'A' }
  const B = { path: ['bar', 'Work'], url: 'https://b.test/', title: 'B' }
  const WORK = { path: ['bar', 'Work'], url: '', title: 'Work' }

  it('first sync brings everything in except URLs Zenium already has', () => {
    const z = flattenZenium([...roots, node('x', '2', 0, 'Mine', 'https://a.test/')])
    const ops = planPull(edge([A, WORK, B]), null, z)
    expect(ops).toEqual([{ type: 'add', entry: B }])
  })

  it('adds what was added there, removes what was removed there, renames what was renamed', () => {
    const base = baseOf([A, WORK, B])
    const z = flattenZenium([
      ...roots,
      node('a', '1', 0, 'A', 'https://a.test/'),
      node('f', '1', 1, 'Work'),
      node('b', 'f', 0, 'B', 'https://b.test/')
    ])
    const C = { path: ['other'], url: 'https://c.test/', title: 'C' }
    const ops = planPull(edge([{ ...A, title: 'A renamed' }, C]), base, z)
    expect(ops).toEqual([
      { type: 'rename', id: 'a', title: 'A renamed' },
      { type: 'add', entry: C },
      { type: 'remove', id: 'b' },
      { type: 'remove', id: 'f' }
    ])
  })

  it('moves rather than removes when a folder was renamed there', () => {
    const base = baseOf([WORK, B])
    const z = flattenZenium([
      ...roots,
      node('f', '1', 0, 'Work'),
      node('b', 'f', 0, 'B', 'https://b.test/')
    ])
    const moved = { path: ['bar', 'Jobs'], url: 'https://b.test/', title: 'B' }
    const ops = planPull(edge([{ path: ['bar', 'Jobs'], url: '', title: 'Jobs' }, moved]), base, z)
    expect(ops).toEqual([
      { type: 'move', id: 'b', entry: moved },
      { type: 'remove', id: 'f' }
    ])
  })

  it('leaves alone what Zenium changed itself (moved or renamed here)', () => {
    const base = baseOf([A])
    const z = flattenZenium([...roots, node('a', '2', 0, 'Mine now', 'https://a.test/')])
    expect(planPull(edge([]), base, z)).toEqual([])
    expect(
      planPull(
        edge([{ ...A, title: 'Theirs' }]),
        base,
        flattenZenium([...roots, node('a', '1', 0, 'Mine', 'https://a.test/')])
      )
    ).toEqual([])
  })

  it('does nothing when nothing changed there', () => {
    const z = flattenZenium([...roots, node('a', '1', 0, 'A', 'https://a.test/')])
    expect(planPull([A], baseOf([A]), z)).toEqual([])
  })
})

describe('planPush', () => {
  it('sends only URLs new in Zenium that the other browser lacks', () => {
    const z = flattenZenium([
      ...roots,
      node('a', '1', 0, 'A', 'https://a.test/'),
      node('n', '1', 1, 'New', 'https://new.test/'),
      node('k', '1', 2, 'Known', 'https://known.test/')
    ])
    const out = planPush(z, new Set(['https://known.test/']), [
      { path: ['other'], url: 'https://a.test/', title: 'A' }
    ])
    expect(out).toEqual([{ path: ['bar'], url: 'https://new.test/', title: 'New' }])
  })
})
