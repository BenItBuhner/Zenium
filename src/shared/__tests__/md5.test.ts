// Test oracle: Node's own MD5.
// eslint-disable-next-line no-restricted-imports
import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { Md5, md5Hex } from '../md5'

describe('md5', () => {
  it('matches the RFC 1321 vectors and Node across block boundaries', () => {
    expect(md5Hex(new Uint8Array())).toBe('d41d8cd98f00b204e9800998ecf8427e')
    expect(md5Hex(new TextEncoder().encode('abc'))).toBe('900150983cd24fb0d6963f7d28e17f72')
    for (const n of [1, 55, 56, 57, 63, 64, 65, 119, 120, 1000]) {
      const bytes = Uint8Array.from({ length: n }, (_, i) => (i * 31 + 7) & 0xff)
      expect(md5Hex(bytes)).toBe(createHash('md5').update(bytes).digest('hex'))
    }
  })

  it('hashes fed in pieces the same as whole', () => {
    const bytes = Uint8Array.from({ length: 300 }, (_, i) => i & 0xff)
    const md5 = new Md5()
    for (let i = 0; i < 300; i += 17) md5.update(bytes.subarray(i, i + 17))
    expect(md5.hex()).toBe(createHash('md5').update(bytes).digest('hex'))
  })
})
