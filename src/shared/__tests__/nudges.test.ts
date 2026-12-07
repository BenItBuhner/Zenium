import { describe, expect, it } from 'vitest'
import { UNPROMPTED_NUDGES } from '../nudges'

describe('unprompted nudges', () => {
  it('are off: no default-browser ask, install offer, reader offer, tip card or hint bubble', () => {
    expect(UNPROMPTED_NUDGES).toBe(false)
  })
})
