/**
 * The user's animation speed (`Settings.motionScale`, Settings › Look and feel › Animation
 * speed) as the chrome's motion reads it: every duration is multiplied by it and every spring's
 * clock divided by it. 0 means no animation at all – things land where they are going at once.
 *
 * A leaf, like `./tokens`: the value is pushed in from the settings (`useMotionScale`), so a
 * spring or a timer can read it without importing a store.
 */
import { MOTION_MESSAGE_MS, MOTION_POP_MS, MOTION_STATE_MS } from './tokens'

let scale = 1

/** The current multiplier: 1 at the designed speed, 0 for instant, 2 for half speed. */
export function motionScale(): number {
  return scale
}

/** Whether animations are off by the user's choice (Instant). */
export function motionOff(): boolean {
  return scale === 0
}

/** A designed duration at the user's speed. */
export function motionMs(ms: number): number {
  return ms * scale
}

/**
 * Apply a new multiplier: kept for the springs and timers, and written to the stylesheet's
 * duration tokens (`--zen-motion-state`, `-pop`, `-message`), which nearly every CSS transition
 * and animation in the chrome reads; `data-motion="off"` lets the stylesheet stop the rest.
 */
export function setMotionScale(next: number, root: HTMLElement | null = rootElement()): void {
  scale = Number.isFinite(next) && next >= 0 ? next : 1
  if (!root) return
  if (scale === 1) {
    root.style.removeProperty('--zen-motion-state')
    root.style.removeProperty('--zen-motion-pop')
    root.style.removeProperty('--zen-motion-message')
  } else {
    root.style.setProperty('--zen-motion-state', `${MOTION_STATE_MS * scale}ms`)
    root.style.setProperty('--zen-motion-pop', `${MOTION_POP_MS * scale}ms`)
    root.style.setProperty('--zen-motion-message', `${MOTION_MESSAGE_MS * scale}ms`)
  }
  if (scale === 0) root.dataset.motion = 'off'
  else delete root.dataset.motion
}

function rootElement(): HTMLElement | null {
  return typeof document === 'undefined' ? null : document.documentElement
}
