import { describe, expect, it } from 'vitest'
import {
  MAX_MOVE_MS,
  MIN_MOVE_MS,
  effectiveWidth,
  fittsTime,
  minimumJerk,
  planMotion,
  playMotion,
  restingStart,
  seededRandom,
  skewedProgress,
  type MotionPlan,
  type MotionSample
} from '../motion'

const SEEDS = Array.from({ length: 300 }, (_, i) => i + 1)
const button = { width: 28, height: 28 }
const area = { width: 600, height: 300 }

function speeds(plan: MotionPlan, from: { x: number; y: number }): number[] {
  const out: number[] = []
  let prev: MotionSample = { ...from, t: 0 }
  for (const s of plan.samples) {
    const dt = Math.max(1, s.t - prev.t)
    out.push(Math.hypot(s.x - prev.x, s.y - prev.y) / dt)
    prev = s
  }
  return out
}

/** Largest distance of any sample from the straight line start → end. */
function maxDeviation(plan: MotionPlan, from: { x: number; y: number }): number {
  const dx = plan.end.x - from.x
  const dy = plan.end.y - from.y
  const d = Math.hypot(dx, dy)
  return Math.max(
    ...plan.samples.map((s) => Math.abs((s.x - from.x) * dy - (s.y - from.y) * dx) / d)
  )
}

const mean = (xs: number[]): number => xs.reduce((a, b) => a + b, 0) / xs.length

describe('motion profile', () => {
  it('minimum-jerk runs 0 → 1, monotonic, with flat ends', () => {
    expect(minimumJerk(0)).toBe(0)
    expect(minimumJerk(1)).toBe(1)
    let prev = 0
    for (let t = 0.01; t <= 1; t += 0.01) {
      const v = minimumJerk(t)
      expect(v).toBeGreaterThanOrEqual(prev)
      prev = v
    }
    expect(minimumJerk(0.02) - minimumJerk(0)).toBeLessThan(0.001)
    expect(minimumJerk(1) - minimumJerk(0.98)).toBeLessThan(0.001)
  })

  it('a skewed bell peaks earlier and stays monotonic', () => {
    for (const skew of [0, 0.2, 0.5, 0.8]) {
      let prev = 0
      for (let t = 0; t <= 1.0001; t += 0.005) {
        const v = skewedProgress(t, skew)
        expect(v).toBeGreaterThanOrEqual(prev - 1e-12)
        prev = v
      }
      expect(skewedProgress(1, skew)).toBeCloseTo(1)
    }
    // At a third of the time a skewed (careful) move has covered more ground: speed peaked sooner.
    expect(skewedProgress(1 / 3, 0.5)).toBeGreaterThan(skewedProgress(1 / 3, 0))
  })

  it("Fitts' law: farther and smaller take longer, within the snappy bounds", () => {
    expect(fittsTime(800, 20)).toBeGreaterThan(fittsTime(200, 20))
    expect(fittsTime(400, 20)).toBeGreaterThan(fittsTime(400, 200))
    expect(fittsTime(1, 500)).toBe(MIN_MOVE_MS)
    expect(fittsTime(100000, 1)).toBe(MAX_MOVE_MS)
    // Snappy: a typical 500 px reach to a 32 px button is well under half a second.
    expect(fittsTime(500, 32)).toBeLessThan(500)
    expect(fittsTime(400, 20, 2)).toBeLessThan(fittsTime(400, 20))
  })

  it('a target is as wide as it is along the line of approach', () => {
    const wide = { width: 300, height: 20 }
    expect(effectiveWidth(wide, 1, 0)).toBeCloseTo(300)
    expect(effectiveWidth(wide, 0, 1)).toBeCloseTo(20)
    expect(effectiveWidth(null, 1, 0)).toBeGreaterThan(0)
  })
})

describe('planMotion', () => {
  const from = { x: 80, y: 600 }
  const to = { x: 900, y: 140 }

  it('is deterministic for a seed', () => {
    expect(planMotion(from, to, button, { seed: 7 })).toEqual(
      planMotion(from, to, button, { seed: 7 })
    )
    expect(planMotion(from, to, button, { seed: 7 })).not.toEqual(
      planMotion(from, to, button, { seed: 8 })
    )
  })

  it('always lands exactly on its end, inside the target, after the last sample', () => {
    for (const seed of SEEDS) {
      const plan = planMotion(from, to, button, { seed })
      const last = plan.samples[plan.samples.length - 1]
      expect(last).toEqual({ ...plan.end, t: plan.duration })
      expect(Math.abs(plan.end.x - to.x)).toBeLessThanOrEqual(button.width / 6 + 0.01)
      expect(Math.abs(plan.end.y - to.y)).toBeLessThanOrEqual(button.height / 6 + 0.01)
    }
  })

  it('a bare point is hit exactly, without scatter', () => {
    for (const seed of SEEDS.slice(0, 50))
      expect(planMotion(from, to, null, { seed }).end).toEqual(to)
  })

  it('sends a realistic stream: ~60 events a second, never a burst', () => {
    for (const seed of SEEDS) {
      const plan = planMotion(from, to, button, { seed })
      const gaps = plan.samples.slice(1).map((s, i) => s.t - plan.samples[i].t)
      // Time only moves forward, and no two events come closer than a 75 Hz frame…
      for (const g of gaps) expect(g).toBeGreaterThanOrEqual(13)
      // …so a whole move is a few dozen events at most.
      expect(plan.samples.length).toBeLessThanOrEqual(Math.ceil(plan.duration / 13) + 1)
      expect(plan.samples.length).toBeLessThan(60)
      expect(plan.samples.length).toBeGreaterThan(5)
    }
  })

  it('stays snappy: no move takes longer than a cap, even with a correction and a lift', () => {
    for (const seed of SEEDS) {
      const far = planMotion(
        { x: 0, y: 0 },
        { x: 1900, y: 1000 },
        { width: 8, height: 8 },
        { seed }
      )
      expect(far.duration).toBeLessThanOrEqual(MAX_MOVE_MS * 1.1 + 30 + 90 + 35)
      expect(far.settleMs).toBeLessThanOrEqual(130)
      expect(far.holdMs).toBeGreaterThanOrEqual(55)
      expect(far.holdMs).toBeLessThanOrEqual(100)
    }
  })

  it('takes longer for far, small targets than for near, big ones (on average)', () => {
    const farSmall = mean(
      SEEDS.map((seed) => planMotion(from, to, { width: 16, height: 16 }, { seed }).duration)
    )
    const nearBig = mean(
      SEEDS.map(
        (seed) => planMotion(from, { x: from.x + 200, y: from.y - 80 }, area, { seed }).duration
      )
    )
    expect(farSmall).toBeGreaterThan(nearBig * 1.8)
  })

  it('speeds up, peaks and eases in: slow at both ends, fastest early in the move', () => {
    let checked = 0
    for (const seed of SEEDS) {
      const plan = planMotion(from, to, button, { seed })
      if (plan.traits.correction || plan.traits.lift) continue
      const v = speeds(plan, from)
      const peak = Math.max(...v)
      const peakAt = plan.samples[v.indexOf(peak)].t / plan.duration
      expect(v[0]).toBeLessThan(peak * 0.5)
      expect(v[v.length - 1]).toBeLessThan(peak * 0.35)
      expect(peakAt).toBeGreaterThan(0.2)
      expect(peakAt).toBeLessThan(0.62)
      checked++
    }
    expect(checked).toBeGreaterThan(50)
  })

  it('curves: long reaches bow into an arc, short hops are nearly straight', () => {
    const bows = SEEDS.map((seed) => maxDeviation(planMotion(from, to, button, { seed }), from))
    const dist = Math.hypot(to.x - from.x, to.y - from.y)
    expect(mean(bows)).toBeGreaterThan(12)
    for (const b of bows) expect(b).toBeLessThan(dist * 0.2)
    // Both sides happen.
    const sides = new Set(
      SEEDS.map((seed) => Math.sign(planMotion(from, to, button, { seed }).traits.bow))
    )
    expect(sides).toEqual(new Set([-1, 1]))
    const hop = SEEDS.map((seed) =>
      maxDeviation(planMotion({ x: 100, y: 100 }, { x: 120, y: 104 }, button, { seed }), {
        x: 100,
        y: 100
      })
    )
    for (const h of hop) expect(h).toBeLessThan(3)
  })

  it('small, far targets sometimes get a corrective second move; big areas never do', () => {
    const small = SEEDS.map(
      (seed) => planMotion(from, to, { width: 14, height: 14 }, { seed }).traits.correction
    )
    const kinds = new Set(small)
    expect(kinds.has('overshoot')).toBe(true)
    expect(kinds.has('undershoot')).toBe(true)
    expect(kinds.has(null)).toBe(true)
    for (const seed of SEEDS)
      expect(planMotion(from, to, area, { seed }).traits.correction).toBeNull()
  })

  it('an overshoot passes the target by a few pixels, then comes back', () => {
    const seed = SEEDS.find(
      (s) =>
        planMotion(from, to, { width: 14, height: 14 }, { seed: s }).traits.correction ===
        'overshoot'
    )!
    const plan = planMotion(from, to, { width: 14, height: 14 }, { seed })
    const ux = (to.x - from.x) / Math.hypot(to.x - from.x, to.y - from.y)
    const uy = (to.y - from.y) / Math.hypot(to.x - from.x, to.y - from.y)
    const past = Math.max(
      ...plan.samples.map((s) => (s.x - plan.end.x) * ux + (s.y - plan.end.y) * uy)
    )
    expect(past).toBeGreaterThan(2)
    expect(past).toBeLessThan(30)
  })

  it('long strokes sometimes lift the finger: a still pause with no events mid-way', () => {
    const long = SEEDS.map((seed) =>
      planMotion({ x: 0, y: 700 }, { x: 1500, y: 60 }, button, { seed })
    )
    const lifted = long.filter((p) => p.traits.lift)
    expect(lifted.length).toBeGreaterThan(20)
    expect(lifted.length).toBeLessThan(long.length)
    for (const p of lifted) {
      const gaps = p.samples.slice(1).map((s, i) => s.t - p.samples[i].t)
      expect(Math.max(...gaps)).toBeGreaterThan(40)
    }
    // Short moves never lift.
    for (const seed of SEEDS.slice(0, 50))
      expect(planMotion(from, { x: 300, y: 500 }, button, { seed }).traits.lift).toBe(false)
  })

  it('a pointer already on the target sends nothing', () => {
    const plan = planMotion({ x: 10, y: 10 }, { x: 10.5, y: 10.4 }, null, { seed: 1 })
    expect(plan.samples).toEqual([])
    expect(plan.duration).toBe(0)
  })

  it('a first move starts a believable reach away, inside the page', () => {
    const rand = seededRandom(3)
    for (let i = 0; i < 100; i++) {
      const p = restingStart({ x: 5, y: 5 }, rand)
      expect(p.x).toBeGreaterThanOrEqual(4)
      expect(p.y).toBeGreaterThan(90)
    }
  })
})

describe('playMotion', () => {
  function fakeClock(): {
    now(): number
    sleep(ms: number): Promise<void>
    advance(ms: number): void
  } {
    let t = 0
    return {
      now: () => t,
      sleep: async (ms) => {
        t += ms
      },
      advance(ms) {
        t += ms
      }
    }
  }

  it('sends every sample at its own time when the host keeps up', async () => {
    const plan = planMotion({ x: 0, y: 0 }, { x: 600, y: 300 }, button, { seed: 4 })
    const clock = fakeClock()
    const sentAt: number[] = []
    const sent = await playMotion(
      plan,
      async () => {
        sentAt.push(clock.now())
      },
      clock
    )
    expect(sent).toBe(plan.samples.length)
    expect(sentAt).toEqual(plan.samples.map((s) => s.t))
  })

  it('skips late samples instead of bursting when the host is slow, and still lands', async () => {
    const plan = planMotion({ x: 0, y: 0 }, { x: 900, y: 500 }, button, { seed: 5 })
    const clock = fakeClock()
    const sentAt: number[] = []
    const points: Array<{ x: number; y: number }> = []
    await playMotion(
      plan,
      async (p) => {
        sentAt.push(clock.now())
        points.push(p)
        clock.advance(40) // a host that takes 40 ms per event
      },
      clock
    )
    expect(points.length).toBeLessThan(plan.samples.length)
    // Never two events in the same instant: the slow host sets the pace.
    for (let i = 1; i < sentAt.length; i++)
      expect(sentAt[i] - sentAt[i - 1]).toBeGreaterThanOrEqual(40)
    expect(points[points.length - 1]).toMatchObject(plan.end)
  })
})
