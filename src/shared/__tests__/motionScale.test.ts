import { describe, expect, it } from 'vitest'
import {
  MOTION_SCALE_LABELS,
  MOTION_SCALE_STEPS,
  motionScaleStep,
  sanitizeMotionScale
} from '../motionScale'

describe('animation speed', () => {
  it('reads anything but a finite number in range as the default or the nearest edge', () => {
    expect(sanitizeMotionScale(undefined)).toBe(1)
    expect(sanitizeMotionScale('fast')).toBe(1)
    expect(sanitizeMotionScale(Number.NaN)).toBe(1)
    expect(sanitizeMotionScale(-1)).toBe(0)
    expect(sanitizeMotionScale(9)).toBe(2)
    expect(sanitizeMotionScale(0.7)).toBe(0.7)
  })

  it('puts every step on its own slider position, Normal at 1 and Instant at 0', () => {
    MOTION_SCALE_STEPS.forEach((step, i) => expect(motionScaleStep(step)).toBe(i))
    expect(MOTION_SCALE_LABELS[motionScaleStep(1)]).toBe('Normal')
    expect(MOTION_SCALE_LABELS[motionScaleStep(0)]).toBe('Instant')
    expect(MOTION_SCALE_STEPS.length).toBe(MOTION_SCALE_LABELS.length)
  })
})
