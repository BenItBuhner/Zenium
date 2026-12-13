/**
 * MD5 (RFC 1321) over bytes, for the one place a file format demands it: the `checksum` Chrome
 * and Edge stamp on their `Bookmarks` file (`core/import/chromiumBookmarksWriter.ts`). Not for
 * anything that needs a secure hash. Incremental, so the checksum can be fed node by node.
 */

const S = [
  7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14,
  20, 5, 9, 14, 20, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 6, 10, 15, 21, 6,
  10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21
]

const K = Array.from(
  { length: 64 },
  (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 2 ** 32) >>> 0
)

export class Md5 {
  private a = 0x67452301
  private b = 0xefcdab89
  private c = 0x98badcfe
  private d = 0x10325476
  private readonly block = new Uint8Array(64)
  private used = 0
  private length = 0

  update(bytes: Uint8Array): this {
    for (let i = 0; i < bytes.length; i++) {
      this.block[this.used++] = bytes[i]
      if (this.used === 64) {
        this.compress()
        this.used = 0
      }
    }
    this.length += bytes.length
    return this
  }

  digest(): Uint8Array {
    const bits = this.length * 8
    const pad = new Uint8Array(((this.used < 56 ? 56 : 120) - this.used) as number)
    pad[0] = 0x80
    const len = new Uint8Array(8)
    for (let i = 0; i < 8; i++) len[i] = Math.floor(bits / 2 ** (8 * i)) & 0xff
    const total = this.length
    this.update(pad)
    this.update(len)
    this.length = total
    const out = new Uint8Array(16)
    ;[this.a, this.b, this.c, this.d].forEach((word, w) => {
      for (let i = 0; i < 4; i++) out[w * 4 + i] = (word >>> (8 * i)) & 0xff
    })
    return out
  }

  hex(): string {
    return [...this.digest()].map((b) => b.toString(16).padStart(2, '0')).join('')
  }

  private compress(): void {
    const m = new Array<number>(16)
    for (let i = 0; i < 16; i++)
      m[i] =
        (this.block[i * 4] |
          (this.block[i * 4 + 1] << 8) |
          (this.block[i * 4 + 2] << 16) |
          (this.block[i * 4 + 3] << 24)) >>>
        0
    let a = this.a
    let b = this.b
    let c = this.c
    let d = this.d
    for (let i = 0; i < 64; i++) {
      let f: number
      let g: number
      if (i < 16) {
        f = (b & c) | (~b & d)
        g = i
      } else if (i < 32) {
        f = (d & b) | (~d & c)
        g = (5 * i + 1) % 16
      } else if (i < 48) {
        f = b ^ c ^ d
        g = (3 * i + 5) % 16
      } else {
        f = c ^ (b | ~d)
        g = (7 * i) % 16
      }
      const sum = (a + f + K[i] + m[g]) >>> 0
      a = d
      d = c
      c = b
      b = (b + ((sum << S[i]) | (sum >>> (32 - S[i])))) >>> 0
    }
    this.a = (this.a + a) >>> 0
    this.b = (this.b + b) >>> 0
    this.c = (this.c + c) >>> 0
    this.d = (this.d + d) >>> 0
  }
}

export function md5Hex(bytes: Uint8Array): string {
  return new Md5().update(bytes).hex()
}
