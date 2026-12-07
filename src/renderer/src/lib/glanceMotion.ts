import type { GlanceState } from '@shared/types'
import { cmd, run } from './api'
import { createStore } from './store'

/**
 * Glance's motion, as one explicit state machine (Zen's Glance: a link opened in a card over the
 * page, which closes, expands into a tab or opens beside the page in a split).
 *
 * The page views composite above the chrome, so nothing the chrome draws can move a live page:
 * every motion runs on pictures. The machine says, at each moment, which pictures stand where the
 * pages are and which views the layout reporter may show – so no two flags (`glanceActive`,
 * `glanceReady`, a timer between them) can disagree about it any more, and every way out of a
 * phase is written down below (`glanceMotionStep`), each other event in that phase ignored.
 *
 *   idle ──shown──▶ framing ──framed──▶ opening ──opened──▶ open
 *                     │                    │                 │
 *                   ended               leave/ended       leave/ended
 *                     ▼                    ▼                 ▼
 *                   idle               picturing ◀───────────┘
 *                                          │ pictured
 *                                          ▼
 *                       leaving (painted: false ──painted──▶ true) ──travelled──▶ landing
 *                                                                                    │ landed
 *                                                                                    ▼
 *                                                                                  idle
 *
 * - framing: the parent page is being pictured; it is still live and the card not drawn.
 * - opening: the parent stands behind its picture; the card grows out of the link that opened it.
 * - open: the card at rest, the glance page live in it.
 * - picturing: the glance is ending (the user asked, or the core already ended it); the layout is
 *   held exactly as it is while the glance page is pictured where it stands.
 * - leaving: the pictures travel to where the pages go next (back into the link, out to the full
 *   frame, into a split's panes); every view is hidden once the pictures are painted.
 * - landing: the new layout is reported; the pictures stay under the views until they are drawn.
 *
 * A new glance (`shown`) during a leave or a landing starts over from framing.
 */

export type GlanceOutcome = 'close' | 'expand' | 'split'

/** The glance page as it stood when it ended: what travels in its place. */
export interface GlancePicture {
  src: string
  /**
   * The page's colour near its bottom-left corner: the picture keeps its pixel size as the card
   * grows (the text does not swell and then shrink back as the live page lands), and the room
   * it does not cover is filled with this, the page's own ground as near as one pixel tells.
   */
  ground: string | null
}

/** What a glance's motion is about, once the parent has been pictured. */
export interface GlanceScene {
  glance: GlanceState
  /** The parent page's picture (null: it could not be taken). */
  parent: string | null
  /**
   * The parent stood in a split when the glance opened: the frame's own cover draws the split's
   * panes behind the card throughout, and only the card travels.
   */
  parentSplit: boolean
}

export type GlanceMotion =
  | { phase: 'idle' }
  | { phase: 'framing'; glance: GlanceState }
  | { phase: 'opening'; scene: GlanceScene }
  | { phase: 'open'; scene: GlanceScene }
  | {
      phase: 'picturing'
      scene: GlanceScene
      /** The core command to run once the picture is taken; null when the core already ended it. */
      command: GlanceOutcome | null
    }
  | {
      phase: 'leaving'
      scene: GlanceScene
      picture: GlancePicture | null
      /** The pictures are on screen: the views may go. */
      painted: boolean
    }
  | { phase: 'landing'; scene: GlanceScene; picture: GlancePicture | null }

export type GlanceMotionEvent =
  /** The core's state shows a glance. */
  | { type: 'shown'; glance: GlanceState }
  /** The parent page's picture is ready (null: it could not be taken). */
  | { type: 'framed'; parent: string | null; parentSplit: boolean }
  /** The card's growth came to rest. */
  | { type: 'opened' }
  /** The user asked to leave the glance this way (the chrome runs the core command after the picture). */
  | { type: 'leave'; outcome: GlanceOutcome }
  /** The core's state no longer shows the glance (it ended it itself). */
  | { type: 'ended' }
  /** The glance page's picture is ready (null: there was nothing left to picture). */
  | { type: 'pictured'; picture: GlancePicture | null }
  /** The leaving pictures are painted. */
  | { type: 'painted' }
  /** The leaving pictures reached their places. */
  | { type: 'travelled' }
  /** The views are back on screen. */
  | { type: 'landed' }
  /** The core kept the glance after all (a refused command): back to the card at rest. */
  | { type: 'stayed' }

export const IDLE: GlanceMotion = { phase: 'idle' }

/** The glance a phase is about, if any. */
export function glanceOf(motion: GlanceMotion): GlanceState | null {
  if (motion.phase === 'idle') return null
  return motion.phase === 'framing' ? motion.glance : motion.scene.glance
}

/** The machine's one step: the next state for `event` in `state`, or `state` itself if it does not apply. */
export function glanceMotionStep(state: GlanceMotion, event: GlanceMotionEvent): GlanceMotion {
  switch (event.type) {
    case 'shown': {
      // The glance this motion is about already (on its way in, at rest, or still in the core's
      // state while its leave's command lands): nothing new.
      const current = glanceOf(state)
      if (current?.tabId === event.glance.tabId && state.phase !== 'landing') return state
      return { phase: 'framing', glance: event.glance }
    }
    case 'framed':
      return state.phase === 'framing'
        ? {
            phase: 'opening',
            scene: { glance: state.glance, parent: event.parent, parentSplit: event.parentSplit }
          }
        : state
    case 'opened':
      return state.phase === 'opening' ? { phase: 'open', scene: state.scene } : state
    case 'leave':
    case 'ended':
      if (state.phase === 'framing') return event.type === 'ended' ? IDLE : state
      if (state.phase === 'opening' || state.phase === 'open')
        return {
          phase: 'picturing',
          scene: state.scene,
          command: event.type === 'leave' ? event.outcome : null
        }
      return state
    case 'pictured':
      return state.phase === 'picturing'
        ? { phase: 'leaving', scene: state.scene, picture: event.picture, painted: false }
        : state
    case 'painted':
      return state.phase === 'leaving' && !state.painted ? { ...state, painted: true } : state
    case 'travelled':
      return state.phase === 'leaving'
        ? { phase: 'landing', scene: state.scene, picture: state.picture }
        : state
    case 'landed':
      return state.phase === 'landing' ? IDLE : state
    case 'stayed':
      return state.phase === 'leaving' || state.phase === 'picturing'
        ? { phase: 'open', scene: state.scene }
        : state
  }
}

export const glanceMotionStore = createStore<{ motion: GlanceMotion }>(
  { motion: IDLE },
  'glance-motion'
)

/** Feed the machine one event. */
export function glanceMotionDispatch(event: GlanceMotionEvent): void {
  const motion = glanceMotionStore.get().motion
  const next = glanceMotionStep(motion, event)
  if (next !== motion) glanceMotionStore.set({ motion: next })
}

// ---------------------------------------------------------------------------------------------
// What the rest of the chrome reads
// ---------------------------------------------------------------------------------------------

/** The parent stands behind its picture and its view is down (opening through picturing). */
export function glanceParentFrozen(motion: GlanceMotion): boolean {
  return motion.phase === 'opening' || motion.phase === 'open' || motion.phase === 'picturing'
}

/** The glance page's view is placed in the card. */
export function glanceViewPlaced(motion: GlanceMotion): boolean {
  return motion.phase === 'open' || motion.phase === 'picturing'
}

/**
 * What the layout reporter does in this phase: `hold` – report nothing, the views stay exactly
 * where they are (the glance page is being pictured there, or the pictures that replace them are
 * not painted yet); `hide` – every view down under the travelling pictures; `layout` – report
 * the layout as the state has it.
 */
export function glanceReport(motion: GlanceMotion): 'hold' | 'hide' | 'layout' {
  if (motion.phase === 'picturing') return 'hold'
  if (motion.phase === 'leaving') return motion.painted ? 'hide' : 'hold'
  return 'layout'
}

// ---------------------------------------------------------------------------------------------
// The drivers: the side effects each phase asks for
// ---------------------------------------------------------------------------------------------

/** The longest a picture may hold a phase up: past it the motion goes on without one. */
const PICTURE_WAIT_MS = 250

async function picture(tabId: string): Promise<GlancePicture | null> {
  const taken = cmd('overlay.snapshot', { tabId }).catch(() => null)
  const timeout = new Promise<null>((resolve) => setTimeout(() => resolve(null), PICTURE_WAIT_MS))
  const data = await Promise.race([taken, timeout])
  if (!data) return null
  // Decoded before it is used, so its first frame on screen carries its pixels.
  const img = new Image()
  try {
    img.src = data
    await img.decode()
  } catch {
    return null
  }
  return { src: data, ground: groundOf(img) }
}

/** The colour of a pixel near the picture's bottom-left corner, as CSS; null where it cannot be read. */
function groundOf(img: HTMLImageElement): string | null {
  try {
    const canvas = document.createElement('canvas')
    canvas.width = 1
    canvas.height = 1
    const ctx = canvas.getContext('2d')
    if (!ctx) return null
    // Near the bottom-left corner: the right edge is often the page's scroll bar.
    ctx.drawImage(img, 3, img.naturalHeight - 3, 1, 1, 0, 0, 1, 1)
    const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data
    return `rgb(${r}, ${g}, ${b})`
  } catch {
    return null
  }
}

const COMMANDS = {
  close: 'glance.close',
  expand: 'glance.expand',
  split: 'glance.split'
} as const

/**
 * Leave the glance: the card closes, expands into a tab or opens beside its page in a split.
 * Every way out the chrome offers (the card's buttons, its backdrop, Escape) goes through here,
 * so the glance page is pictured where it stands before the core moves it. Outside a glance at
 * rest (or on its way in) the command simply runs.
 */
export function leaveGlance(outcome: GlanceOutcome): void {
  const motion = glanceMotionStore.get().motion
  if (motion.phase !== 'opening' && motion.phase !== 'open') {
    if (motion.phase === 'picturing' || motion.phase === 'leaving') return
    run(COMMANDS[outcome], undefined)
    return
  }
  glanceMotionDispatch({ type: 'leave', outcome })
}

/**
 * Run the picture the picturing phase waits for, then the command it holds. Called by the stage
 * whenever the phase becomes picturing.
 */
export async function pictureLeavingGlance(tabExists: boolean): Promise<void> {
  const motion = glanceMotionStore.get().motion
  if (motion.phase !== 'picturing') return
  const { command } = motion
  const { glance } = motion.scene
  const data = tabExists ? await picture(glance.tabId) : null
  const now = glanceMotionStore.get().motion
  if (now.phase !== 'picturing' || now.scene.glance.tabId !== glance.tabId) return
  glanceMotionDispatch({ type: 'pictured', picture: data })
  if (command) run(COMMANDS[command], undefined)
}

/**
 * Picture the parent page for a glance that just appeared (`capture`: the chrome's shared capture
 * of a tab, which the frame's cover draws from), then let the card open.
 */
export async function frameGlance(
  glance: GlanceState,
  parentSplit: boolean,
  capture: (tabId: string) => Promise<string | null>
): Promise<void> {
  const data = await capture(glance.parentTabId).catch(() => null)
  const now = glanceMotionStore.get().motion
  if (now.phase !== 'framing' || now.glance.tabId !== glance.tabId) return
  glanceMotionDispatch({ type: 'framed', parent: data, parentSplit })
}
