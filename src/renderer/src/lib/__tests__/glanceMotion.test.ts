import { describe, expect, it } from 'vitest'
import type { GlanceState } from '@shared/types'
import {
  IDLE,
  glanceMotionStep,
  glanceParentFrozen,
  glanceReport,
  glanceViewPlaced,
  type GlanceMotion,
  type GlanceMotionEvent
} from '../glanceMotion'
import { glanceLeaveTargets, glanceSeed, lerpRect } from '../glanceGeometry'

const glance: GlanceState = { tabId: 'g', parentTabId: 'p', originX: 0.5, originY: 0.5 }
const other: GlanceState = { tabId: 'g2', parentTabId: 'p', originX: 0.1, originY: 0.1 }

function run(events: GlanceMotionEvent[], from: GlanceMotion = IDLE): GlanceMotion {
  return events.reduce(glanceMotionStep, from)
}

const toOpen: GlanceMotionEvent[] = [
  { type: 'shown', glance },
  { type: 'framed', parent: 'data:p', parentSplit: false },
  { type: 'opened' }
]

describe('glance motion machine', () => {
  it('opens through framing and opening', () => {
    const framing = run([{ type: 'shown', glance }])
    expect(framing.phase).toBe('framing')
    expect(glanceParentFrozen(framing)).toBe(false)
    const opening = run([{ type: 'framed', parent: 'data:p', parentSplit: false }], framing)
    expect(opening.phase).toBe('opening')
    expect(glanceParentFrozen(opening)).toBe(true)
    expect(glanceViewPlaced(opening)).toBe(false)
    const open = run([{ type: 'opened' }], opening)
    expect(open.phase).toBe('open')
    expect(glanceViewPlaced(open)).toBe(true)
  })

  it('leaves through picturing, leaving and landing, back to idle', () => {
    const picturing = run([...toOpen, { type: 'leave', outcome: 'split' }])
    expect(picturing).toMatchObject({ phase: 'picturing', command: 'split' })
    expect(glanceReport(picturing)).toBe('hold')
    const leaving = run([{ type: 'pictured', picture: { src: 'data:g', ground: null } }], picturing)
    expect(leaving).toMatchObject({ phase: 'leaving', painted: false })
    expect(glanceReport(leaving)).toBe('hold')
    const painted = run([{ type: 'painted' }], leaving)
    expect(glanceReport(painted)).toBe('hide')
    const landing = run([{ type: 'travelled' }], painted)
    expect(landing.phase).toBe('landing')
    expect(glanceReport(landing)).toBe('layout')
    expect(run([{ type: 'landed' }], landing)).toBe(IDLE)
  })

  it('pictures without a command when the core ended the glance itself', () => {
    expect(run([...toOpen, { type: 'ended' }])).toMatchObject({
      phase: 'picturing',
      command: null
    })
  })

  it('drops a glance that ended before its parent was pictured', () => {
    expect(run([{ type: 'shown', glance }, { type: 'ended' }])).toBe(IDLE)
  })

  it('ignores the same glance shown again, even while it leaves', () => {
    const open = run(toOpen)
    expect(glanceMotionStep(open, { type: 'shown', glance })).toBe(open)
    const picturing = run([{ type: 'leave', outcome: 'close' }], open)
    expect(glanceMotionStep(picturing, { type: 'shown', glance })).toBe(picturing)
  })

  it('starts over for a new glance during a leave', () => {
    const leaving = run([
      ...toOpen,
      { type: 'leave', outcome: 'close' },
      { type: 'pictured', picture: null }
    ])
    expect(run([{ type: 'shown', glance: other }], leaving)).toEqual({
      phase: 'framing',
      glance: other
    })
  })

  it('goes back to the card at rest when the core keeps the glance', () => {
    const leaving = run([
      ...toOpen,
      { type: 'leave', outcome: 'split' },
      { type: 'pictured', picture: null }
    ])
    expect(run([{ type: 'stayed' }], leaving).phase).toBe('open')
  })

  it('ignores every event a phase does not name', () => {
    const open = run(toOpen)
    for (const event of [
      { type: 'framed', parent: null, parentSplit: false },
      { type: 'opened' },
      { type: 'pictured', picture: null },
      { type: 'painted' },
      { type: 'travelled' },
      { type: 'landed' }
    ] as GlanceMotionEvent[])
      expect(glanceMotionStep(open, event)).toBe(open)
    expect(glanceMotionStep(IDLE, { type: 'leave', outcome: 'close' })).toBe(IDLE)
    expect(glanceMotionStep(IDLE, { type: 'ended' })).toBe(IDLE)
  })
})

describe('glance geometry', () => {
  const frame = { x: 0, y: 0, width: 1000, height: 800 }
  const card = { x: 75, y: 60, width: 850, height: 680 }

  it('seeds the card on the link, inside the frame', () => {
    const seed = glanceSeed(frame, card, 0.5, 0.5)
    expect(seed.width).toBeCloseTo(170)
    expect(seed.x + seed.width / 2).toBeCloseTo(500)
    const corner = glanceSeed(frame, card, 1, 1)
    expect(corner.x + corner.width).toBeCloseTo(1000)
    expect(corner.y + corner.height).toBeCloseTo(800)
  })

  it('sends a closed glance back into its link, fading, and leaves the parent', () => {
    const to = glanceLeaveTargets(frame, card, 0.5, 0.5, 'g', 'p', [{ tabId: 'p', rect: frame }])
    expect(to.cardFades).toBe(true)
    expect(to.parent).toEqual(frame)
  })

  it('sends a split glance and its parent to their panes', () => {
    const left = { x: 0, y: 30, width: 495, height: 770 }
    const right = { x: 505, y: 30, width: 495, height: 770 }
    const to = glanceLeaveTargets(frame, card, 0.5, 0.5, 'g', 'p', [
      { tabId: 'p', rect: left },
      { tabId: 'g', rect: right }
    ])
    expect(to).toEqual({ card: right, cardFades: false, parent: left })
  })

  it('grows an expanded glance to the frame over its parent', () => {
    const to = glanceLeaveTargets(frame, card, 0.5, 0.5, 'g', 'p', [{ tabId: 'g', rect: frame }])
    expect(to).toEqual({ card: frame, cardFades: false, parent: frame })
  })

  it('interpolates boxes', () => {
    expect(lerpRect(card, frame, 0)).toEqual(card)
    expect(lerpRect(card, frame, 1)).toEqual(frame)
  })
})
