import type { JSX } from 'react'
import { useEffect, useLayoutEffect, useRef } from 'react'
import { Columns2, Maximize2, X } from 'lucide-react'
import type { Rect, UIState } from '@shared/types'
import { onEvent } from '@renderer/lib/api'
import { glanceLeaveTargets, glanceSeed, lerp, lerpRect } from '@renderer/lib/glanceGeometry'
import {
  frameGlance,
  glanceMotionDispatch,
  glanceMotionStore,
  leaveGlance,
  pictureLeavingGlance,
  type GlanceMotion
} from '@renderer/lib/glanceMotion'
import { glanceRect, placementsFor, SPLIT_GAP } from '@renderer/lib/layout'
import { SPRING_GENTLE, SpringAnimation } from '@renderer/lib/motion/spring'
import { tabTitle, visibleTabIds } from '@renderer/lib/selectors'
import { hint } from '@renderer/lib/shortcuts'
import { captureActiveTab, uiStore } from '@renderer/lib/ui'
import { Favicon } from '../sidebar/Favicon'

interface Props {
  state: UIState
  /** The content frame's page rect (frame coordinates, under the band's seat). */
  area: Rect
  /** The radius the page views are drawn with. */
  radius: number
}

/** How long a leave waits for the core's state to say where the pages went before it gives up. */
const LEAVE_WAIT_MS = 1000
/** How long a landing waits for the host to say the views are back before it ends anyway. */
const LAND_WAIT_MS = 400
const CARD_RADIUS = 12
/**
 * The springs run over this many units and the motion reads their share of it: the springs'
 * rest thresholds are in pixels, and a 0…1 run would come to rest in its first few frames.
 */
const RUN = 1000
/** Close enough to the destination that nothing more shows: the motion ends there. */
const EYE_REST = 4
/** How dark the page behind the card is at rest. */
const DIM = 0.35

/**
 * Glance on screen: the card over its page, and every motion in and out of it (Zen's Glance).
 * The page views composite above the chrome, so every motion here runs on pictures, phase by
 * phase as `lib/glanceMotion.ts`'s machine says:
 *
 * - opening: the card grows out of the link that opened it, the page behind it dimming;
 * - open: the live glance page in the card, the controls Zen shows at its top-left (Close,
 *   Expand into a tab, Split);
 * - leaving: the card's picture travels to wherever the page went – back into the link on a
 *   close, out to the whole frame on an expand, into its pane on a split, the parent page's
 *   picture moving into the other pane – while the dim lifts;
 * - landing: the pictures rest where the live pages are about to show.
 *
 * Every frame of a motion writes the boxes straight to the elements (no React render per frame).
 */
export function GlanceFrame({ state, area, radius }: Props): JSX.Element | null {
  const motion = glanceMotionStore.use((s) => s.motion)
  useGlanceDriver(state, area)

  const cardRef = useRef<HTMLDivElement>(null)
  const dimRef = useRef<HTMLDivElement>(null)
  const parentRef = useRef<HTMLDivElement>(null)

  const card = glanceRect(area)
  const glance = motion.phase === 'idle' ? null : motion.phase === 'framing' ? null : motion.scene

  // The opening: seed → card, the dim rising with it.
  useLayoutEffect(() => {
    if (motion.phase !== 'opening') return
    const { glance: g } = motion.scene
    const seed = glanceSeed(area, card, g.originX, g.originY)
    const draw = (x: number): void => {
      const t = x / RUN
      applyBox(cardRef.current, lerpRect(seed, card, t), CARD_RADIUS)
      if (cardRef.current) cardRef.current.style.opacity = String(Math.min(1, t * 2.5))
      if (dimRef.current) dimRef.current.style.opacity = String(DIM * Math.min(1, t))
    }
    draw(0)
    const s: SpringAnimation = new SpringAnimation(
      SPRING_GENTLE,
      (x) => {
        draw(x)
        if (Math.abs(RUN - x) < EYE_REST) s.settle()
      },
      () => {
        draw(RUN)
        glanceMotionDispatch({ type: 'opened' })
      }
    )
    s.start(0, 0, RUN)
    return () => {
      s.stop()
    }
    // The opening runs once per glance; a resize meanwhile lands at rest on the next render.
  }, [motion.phase === 'opening' ? motion.scene.glance.tabId : null]) // eslint-disable-line react-hooks/exhaustive-deps

  // The leave: once the core's state says where the pages went, the pictures travel there.
  const leaving = motion.phase === 'leaving' ? motion : null
  const glanceGone = leaving ? state.glance?.tabId !== leaving.scene.glance.tabId : false
  useLayoutEffect(() => {
    if (!leaving) return
    const { glance: g, parentSplit } = leaving.scene
    if (!glanceGone) {
      // The command has not landed yet: the pictures stand where the pages were.
      applyBox(cardRef.current, card, CARD_RADIUS)
      if (!parentSplit) applyBox(parentRef.current, area, radius)
      if (dimRef.current) dimRef.current.style.opacity = String(DIM)
      const stayed = setTimeout(() => glanceMotionDispatch({ type: 'stayed' }), LEAVE_WAIT_MS)
      return () => clearTimeout(stayed)
    }
    const tab = state.tabs[g.tabId]
    const active = visibleTabIds(state)
    const group = tab?.splitGroupId ? (state.splitGroups[tab.splitGroupId] ?? null) : null
    const activeGroupId = active[0] ? state.tabs[active[0]]?.splitGroupId : undefined
    const shownGroup = activeGroupId ? (state.splitGroups[activeGroupId] ?? null) : group
    const placed = placementsFor(area, active, shownGroup, radius, SPLIT_GAP)
    // Neither page on screen any more (another tab was switched to, which ends a glance): no
    // motion – the pictures would only stand where a different page is about to show.
    if (!placed.some((p) => p.tabId === g.tabId || p.tabId === g.parentTabId)) {
      glanceMotionDispatch({ type: 'travelled' })
      return
    }
    const to = glanceLeaveTargets(area, card, g.originX, g.originY, g.tabId, g.parentTabId, placed)
    const cardRadiusTo = to.cardFades ? CARD_RADIUS : radius
    const draw = (x: number): void => {
      const t = x / RUN
      applyBox(cardRef.current, lerpRect(card, to.card, t), lerp(CARD_RADIUS, cardRadiusTo, t))
      if (cardRef.current)
        cardRef.current.style.opacity = to.cardFades ? String(Math.max(0, 1 - t)) : '1'
      if (!parentSplit) applyBox(parentRef.current, lerpRect(area, to.parent, t), radius)
      if (dimRef.current) dimRef.current.style.opacity = String(DIM * (1 - Math.min(1, t)))
    }
    draw(0)
    const s: SpringAnimation = new SpringAnimation(
      SPRING_GENTLE,
      (x) => {
        draw(x)
        if (Math.abs(RUN - x) < EYE_REST) s.settle()
      },
      () => {
        draw(RUN)
        glanceMotionDispatch({ type: 'travelled' })
      }
    )
    s.start(0, 0, RUN)
    return () => {
      s.stop()
    }
  }, [leaving?.scene.glance.tabId, glanceGone]) // eslint-disable-line react-hooks/exhaustive-deps

  // The leaving pictures are painted on the frame after the one that mounted them: the views
  // may go then.
  const painted = motion.phase === 'leaving' && motion.painted
  useEffect(() => {
    if (motion.phase !== 'leaving' || painted) return
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => glanceMotionDispatch({ type: 'painted' }))
    })
    return () => cancelAnimationFrame(frame)
  }, [motion.phase, painted])

  if (!glance) return null
  const phase = motion.phase
  const travelling = phase === 'leaving' || phase === 'landing'
  const picture = travelling ? motion.picture : null
  const tab = state.tabs[glance.glance.tabId]
  return (
    <div
      className="absolute inset-0 z-20"
      data-glance-phase={phase}
      onMouseDown={phase === 'open' || phase === 'opening' ? () => leaveGlance('close') : undefined}
    >
      {/* The parent page travelling into its pane (the frame's cover draws it at rest). */}
      {travelling && !glance.parentSplit && glance.parent && (
        <div ref={parentRef} className="absolute overflow-hidden" style={boxStyle(area, radius)}>
          {/* At the page's own size from its top-left: a pane crops it, never squeezes it. */}
          <img
            src={glance.parent}
            alt=""
            decoding="sync"
            draggable={false}
            className="absolute top-0 left-0 max-w-none"
            style={{ width: area.width, height: area.height }}
          />
        </div>
      )}
      <div
        ref={dimRef}
        className="pointer-events-none absolute inset-0 bg-black"
        style={{ opacity: phase === 'opening' ? 0 : travelling ? undefined : DIM }}
      />
      <div
        ref={cardRef}
        data-glance-card
        className="absolute overflow-hidden bg-[var(--zen-bg-solid)] shadow-[0_30px_80px_rgba(0,0,0,0.45)] ring-1 ring-black/10"
        style={{
          ...boxStyle(card, CARD_RADIUS),
          ...(phase === 'opening' ? { opacity: 0 } : {}),
          ...(picture?.ground ? { background: picture.ground } : {})
        }}
        onMouseDown={(e) => e.stopPropagation()}
      >
        {travelling && picture && (
          // At its own pixel size from the card's top-left: the page's text stays the size the
          // live page lands at, and the room it leaves takes the page's own ground.
          <img
            src={picture.src}
            alt=""
            decoding="sync"
            draggable={false}
            className="absolute top-0 left-0 max-w-none"
            style={{ width: card.width, height: card.height }}
          />
        )}
        {phase === 'opening' && tab && (
          <div className="flex h-full items-center justify-center">
            <Favicon tab={tab} size={24} />
          </div>
        )}
      </div>
      {(phase === 'open' || phase === 'picturing') && (
        <div
          className="zen-panel zen-animate-in absolute flex h-8 items-center gap-1 px-1.5"
          style={{ left: card.x, top: Math.max(4, card.y - 36) }}
          onMouseDown={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            className="zen-toolbar-button h-6 w-6"
            aria-label="Close (Esc)"
            data-tooltip="Close (Esc)"
            onClick={() => leaveGlance('close')}
          >
            <X className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            className="zen-toolbar-button h-6 w-6"
            aria-label={hint('Expand into a tab', state, 'glance.expand')}
            data-tooltip={hint('Expand into a tab', state, 'glance.expand')}
            onClick={() => leaveGlance('expand')}
          >
            <Maximize2 className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            className="zen-toolbar-button h-6 w-6"
            aria-label="Open as split view"
            data-tooltip="Open as split view"
            onClick={() => leaveGlance('split')}
          >
            <Columns2 className="h-3.5 w-3.5" />
          </button>
          {tab && (
            <span className="ml-1 flex max-w-[320px] items-center gap-1.5 pr-1.5 text-[12px] text-[var(--zen-muted)]">
              <Favicon tab={tab} size={12} />
              <span className="truncate">{tabTitle(tab)}</span>
            </span>
          )}
        </div>
      )}
    </div>
  )
}

function boxStyle(r: Rect, radius: number): React.CSSProperties {
  return { left: r.x, top: r.y, width: r.width, height: r.height, borderRadius: radius }
}

function applyBox(el: HTMLElement | null, r: Rect, radius: number): void {
  if (!el) return
  el.style.left = `${r.x}px`
  el.style.top = `${r.y}px`
  el.style.width = `${r.width}px`
  el.style.height = `${r.height}px`
  el.style.borderRadius = `${radius}px`
}

/**
 * Feeds the machine from the core's state and runs each phase's side effects: picturing the
 * parent as a glance appears, the glance page as it ends, and the landing's wait for the views.
 * Mounted with the frame whether or not a glance is on screen, so a glance's end is always seen.
 */
function useGlanceDriver(state: UIState, area: Rect): void {
  const glance = state.glance
  const motion = glanceMotionStore.use((s) => s.motion)

  // The core's state → the machine's events.
  useEffect(() => {
    if (glance) glanceMotionDispatch({ type: 'shown', glance })
    else glanceMotionDispatch({ type: 'ended' })
  }, [glance])

  // framing: picture the parent (the frame's own cover draws from the same capture).
  const framing = motion.phase === 'framing' ? motion.glance : null
  useEffect(() => {
    if (!framing) return
    const parent = state.tabs[framing.parentTabId]
    const parentSplit = Boolean(parent?.splitGroupId)
    void frameGlance(framing, parentSplit, async (tabId) => {
      await captureActiveTab(tabId)
      const ui = uiStore.get()
      return ui.snapshotTabId === tabId ? ui.snapshot : null
    })
  }, [framing]) // eslint-disable-line react-hooks/exhaustive-deps

  // picturing: the glance page where it stands, then the command the user asked for.
  const picturing = motion.phase === 'picturing' ? motion.scene.glance.tabId : null
  useEffect(() => {
    if (!picturing) return
    void pictureLeavingGlance(Boolean(state.tabs[picturing]))
  }, [picturing]) // eslint-disable-line react-hooks/exhaustive-deps

  // landing: the views are back once the host has placed them and drawn a frame or two.
  const landing = motion.phase === 'landing'
  useEffect(() => {
    if (!landing) return
    let frame = 0
    const land = (): void => {
      frame = requestAnimationFrame(() => {
        frame = requestAnimationFrame(() => glanceMotionDispatch({ type: 'landed' }))
      })
    }
    const off = onEvent('layout.applied', (applied) => {
      if (!applied.contentHidden) land()
    })
    const ceiling = setTimeout(() => glanceMotionDispatch({ type: 'landed' }), LAND_WAIT_MS)
    return () => {
      off()
      clearTimeout(ceiling)
      cancelAnimationFrame(frame)
    }
  }, [landing])

  // `area` is read by the stage; a resize during a motion lands at rest on the next render.
  void area
}

export type { GlanceMotion }
