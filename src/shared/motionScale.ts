/**
 * The "Animation speed" setting (`Settings.motionScale`): how long the chrome's animations run,
 * as a multiple of their designed length. The slider in Settings › Look and feel moves between
 * these steps, from slowest to instant; 1 is the designed speed.
 */
export const MOTION_SCALE_STEPS = [2, 1.5, 1, 0.7, 0.45, 0] as const

/** What the slider calls each step, in `MOTION_SCALE_STEPS` order. */
export const MOTION_SCALE_LABELS = [
  'Slow',
  'Relaxed',
  'Normal',
  'Quick',
  'Fast',
  'Instant'
] as const

/** The longest an animation may be stretched: twice its designed length. */
const MOTION_SCALE_MAX = 2

/**
 * A profile's or a peer's value made safe to use: a finite number in 0…2, else the default 1.
 * Values between the steps are kept (a later build may offer finer steps).
 */
export function sanitizeMotionScale(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 1
  return Math.min(MOTION_SCALE_MAX, Math.max(0, value))
}

/** The slider position (an index into `MOTION_SCALE_STEPS`) nearest to `scale`. */
export function motionScaleStep(scale: number): number {
  let best = 0
  MOTION_SCALE_STEPS.forEach((step, i) => {
    if (Math.abs(step - scale) < Math.abs(MOTION_SCALE_STEPS[best] - scale)) best = i
  })
  return best
}
