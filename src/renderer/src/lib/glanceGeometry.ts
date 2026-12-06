import type { Rect } from '@shared/types'

/**
 * Where a glance's pictures go, in the content frame's coordinates (`glanceMotion.ts` says when).
 * Pure, so the motion's shapes are tested without a renderer.
 */

/** The share of the frame the card starts at when it grows out of a link. */
export const GLANCE_SEED_SCALE = 0.2

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t
}

export function lerpRect(a: Rect, b: Rect, t: number): Rect {
  return {
    x: lerp(a.x, b.x, t),
    y: lerp(a.y, b.y, t),
    width: lerp(a.width, b.width, t),
    height: lerp(a.height, b.height, t)
  }
}

/**
 * The card's seed: a small copy of the card centred on the link that opened it (`originX`,
 * `originY`, the frame's 0…1), kept inside the frame. The card grows from here and shrinks back
 * here on close, so it reads as coming out of the link and going back into it.
 */
export function glanceSeed(frame: Rect, card: Rect, originX: number, originY: number): Rect {
  const width = card.width * GLANCE_SEED_SCALE
  const height = card.height * GLANCE_SEED_SCALE
  const cx = frame.x + frame.width * clamp01(originX)
  const cy = frame.y + frame.height * clamp01(originY)
  return {
    x: Math.min(Math.max(frame.x, cx - width / 2), frame.x + frame.width - width),
    y: Math.min(Math.max(frame.y, cy - height / 2), frame.y + frame.height - height),
    width,
    height
  }
}

function clamp01(v: number): number {
  return Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0.5
}

/** Where the glance page and its parent travel to when the glance ends. */
export interface GlanceLeaveTargets {
  /** The card's destination: the glance page's new place, or its seed on a close. */
  card: Rect
  /** Whether the card fades on its way (a close: the page is gone). */
  cardFades: boolean
  /** The parent's destination: its new place, or where it stood when it is covered or stays. */
  parent: Rect
}

/**
 * The destinations once the core's state no longer shows the glance: `placed` is where the new
 * layout puts each page (the reporter's placements in frame coordinates). The glance page that is
 * placed travels to its place (expanded to the frame, or a split's pane); one that is not was
 * closed and goes back into its link, fading. The parent goes to its place when it has one (a
 * split's other pane) and otherwise stays where it was (under the expanded page, or the page the
 * close returns to).
 */
export function glanceLeaveTargets(
  frame: Rect,
  card: Rect,
  originX: number,
  originY: number,
  glanceTabId: string,
  parentTabId: string,
  placed: ReadonlyArray<{ tabId: string; rect: Rect }>
): GlanceLeaveTargets {
  const glancePlace = placed.find((p) => p.tabId === glanceTabId)?.rect
  const parentPlace = placed.find((p) => p.tabId === parentTabId)?.rect
  return {
    card: glancePlace ?? glanceSeed(frame, card, originX, originY),
    cardFades: !glancePlace,
    parent: parentPlace ?? frame
  }
}
