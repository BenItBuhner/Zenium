import { describe, expect, it } from 'vitest'
import {
  HUB_USERNAME,
  LINK_CODE_PREFIX,
  decodeLinkCode,
  encodeLinkCode,
  hubUrls,
  isLinkCodeText,
  linkCandidates,
  newHubToken,
  type LinkCode
} from '../syncLink'

const KEY = btoa(String.fromCharCode(...new Uint8Array(32).fill(7)))
const SALT = btoa('0123456789abcdef')

const hub: LinkCode = {
  name: 'Desk (Windows PC)',
  key: KEY,
  salt: SALT,
  via: { kind: 'hub', urls: ['http://192.168.1.20:47615/'], token: newHubToken() }
}

describe('link codes', () => {
  it('round-trips a hub code and a WebDAV code', () => {
    const text = encodeLinkCode(hub)
    expect(text.startsWith(`${LINK_CODE_PREFIX}1:`)).toBe(true)
    expect(isLinkCodeText(text)).toBe(true)
    expect(decodeLinkCode(text)).toEqual({ ok: true, code: hub })
    const dav: LinkCode = {
      ...hub,
      via: {
        kind: 'webdav',
        url: 'https://cloud.test/dav/',
        username: 'ada',
        folder: 'Zenium',
        password: 'app'
      }
    }
    expect(decodeLinkCode(encodeLinkCode(dav))).toEqual({ ok: true, code: dav })
  })

  it('survives line breaks and spaces from a paste', () => {
    const text = encodeLinkCode(hub)
    const broken = `  ${text.slice(0, 30)}\n${text.slice(30, 60)} ${text.slice(60)}  `
    expect(decodeLinkCode(broken)).toEqual({ ok: true, code: hub })
  })

  it('names what is wrong with text that is not a usable code', () => {
    expect(decodeLinkCode('https://example.com')).toEqual({ ok: false, problem: 'not-a-code' })
    expect(decodeLinkCode(`${LINK_CODE_PREFIX}9:abc`)).toEqual({
      ok: false,
      problem: 'newer-version'
    })
    expect(decodeLinkCode(`${LINK_CODE_PREFIX}1:!!!`)).toEqual({ ok: false, problem: 'damaged' })
    const short = encodeLinkCode({ ...hub, key: btoa('short') })
    expect(decodeLinkCode(short)).toEqual({ ok: false, problem: 'damaged' })
    const noToken = encodeLinkCode({
      ...hub,
      via: { kind: 'hub', urls: hub.via.kind === 'hub' ? hub.via.urls : [], token: 'x' }
    })
    expect(decodeLinkCode(noToken)).toEqual({ ok: false, problem: 'damaged' })
  })

  it('turns a code into the WebDAV sign-ins to try, one per address', () => {
    const code: LinkCode = {
      ...hub,
      via: {
        kind: 'hub',
        urls: ['http://192.168.1.20:47615/', 'http://10.0.0.4:47615/'],
        token: 'tok'.repeat(8)
      }
    }
    expect(linkCandidates(code.via)).toEqual([
      {
        url: 'http://192.168.1.20:47615/',
        username: HUB_USERNAME,
        folder: '',
        password: 'tok'.repeat(8)
      },
      {
        url: 'http://10.0.0.4:47615/',
        username: HUB_USERNAME,
        folder: '',
        password: 'tok'.repeat(8)
      }
    ])
  })

  it('lists home-network addresses first and leaves out ones a phone cannot reach', () => {
    expect(
      hubUrls(
        ['172.20.0.5', '10.1.2.3', '127.0.0.1', '169.254.1.1', '192.168.0.9', 'fe80::1'],
        47615
      )
    ).toEqual(['http://192.168.0.9:47615/', 'http://10.1.2.3:47615/', 'http://172.20.0.5:47615/'])
  })
})
