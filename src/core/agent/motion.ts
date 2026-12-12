/**
 * Humanlike pointer motion for agents.
 *
 * An agent's click used to teleport the pointer: one `mouseMoved` at the target, press, release,
 * all in the same millisecond. Pages see that as robotic – hover menus never open on the way,
 * `mouseenter`/`mouseover` fire on nothing in between, and a press with no travel before it is
 * the first thing bot heuristics look for. This module plans the movement a person's hand would
 * make instead, and the same plan drives both the real input events and the cursor the user
 * watches, so what the page receives is what the user sees.
 *
 * The model, in plain words:
 *
 * - **How long** a move takes follows Fitts' law: far and small targets take longer, near and big
 *   ones are quick. Times are tuned to a practised trackpad user – snappy, never sluggish – and
 *   capped (`MAX_MOVE_MS`) so no single move drags.
 * - **Speed along the way** is a bell: the hand accelerates, peaks a bit before halfway and eases
 *   into the target. The more precise the target (a small button), the longer that easing tail.
 * - **The path** bows into a gentle arc – a wrist pivots, it does not slide on a rail – with a
 *   random side and strength, nearly straight for short hops.
 * - **Small targets far away** sometimes get a second, corrective movement: the first push lands
 *   a few pixels short or past, and a quick small move fixes it. Big areas get no such care.
 * - **Long moves** sometimes lift the finger: a short stop part-way before the second stroke, as
 *   on a trackpad that runs out of room.
 * - **Tremor**: a pixel or two of wobble mid-flight, growing with distance (a long stroke strains
 *   more), fading to nothing on arrival so the landing is exact.
 * - **Event rate**: points are sampled at about 60 per second (a trackpad's rate as pages see it)
 *   with a little timing jitter, and a sample that does not move is not sent – a still mouse
 *   sends nothing. A typical move is 10–40 events, never a flood.
 *
 * Everything here is pure and seeded, so tests can pin a path and check its properties.
 */

export interface Point {
  x: number
  y: number
}

/** One pointer sample: a position and when (ms after the move starts) it is reached. */
export interface MotionSample extends Point {
  t: number
}

/** What is being aimed at: its size in CSS px. Null for a bare point (an x,y click). */
export interface MotionTarget {
  width: number
  height: number
}

export interface MotionOptions {
  /** Random source in [0, 1). Defaults to a seeded generator from `seed`, else Math.random. */
  random?: () => number
  seed?: number
  /** Speed multiplier: 2 moves twice as fast. Clamped to [0.25, 4]. */
  speed?: number
  /** Sampling rate, events per second. */
  hz?: number
}

export interface MotionPlan {
  /** The samples to send, in time order; the last one is the landing point. */
  samples: MotionSample[]
  /** When the pointer comes to rest, ms after the start. */
  duration: number
  /** Where the pointer lands (inside the target, near its centre). */
  end: Point
  /** How long to hold still on the target before pressing (a person checks they are on it). */
  settleMs: number
  /** How long the button stays down for a click. */
  holdMs: number
  /** Gap between the two clicks of a double click. */
  doubleClickGapMs: number
  /** Which embellishments this plan used, for tests and diagnostics. */
  traits: { correction: 'overshoot' | 'undershoot' | null; lift: boolean; bow: number }
}

/** Fitts' law intercept and slope (ms, ms per bit) for a quick, practised hand. */
const FITTS_A = 85
const FITTS_B = 92
export const MIN_MOVE_MS = 90
export const MAX_MOVE_MS = 720
/** The target width used for a bare point: about a fingertip's worth of slack. */
const POINT_WIDTH = 18
const DEFAULT_HZ = 60

/** mulberry32: a tiny, good-enough seeded generator. */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v))
const lerp = (a: number, b: number, t: number): number => a + (b - a) * t

/** Minimum-jerk position profile: 0→1 with zero velocity and acceleration at both ends. */
export function minimumJerk(tau: number): number {
  const t = clamp(tau, 0, 1)
  return t * t * t * (10 - 15 * t + 6 * t * t)
}

/**
 * The bell, skewed: `skew` in [0, 0.9) moves the speed peak earlier and lengthens the
 * deceleration, as people do when they need to land precisely. Monotonic for any such skew.
 */
export function skewedProgress(tau: number, skew: number): number {
  const t = clamp(tau, 0, 1)
  return minimumJerk(t + skew * t * (1 - t))
}

/** Size of the target along the direction of approach – what Fitts' law calls its width. */
export function effectiveWidth(target: MotionTarget | null, dx: number, dy: number): number {
  if (!target) return POINT_WIDTH
  const d = Math.hypot(dx, dy)
  if (d < 1e-6) return Math.max(1, Math.min(target.width, target.height))
  const w = Math.abs(target.width * (dx / d)) + Math.abs(target.height * (dy / d))
  return Math.max(4, w)
}

/** Fitts' law movement time (ms) for distance `d` and effective width `w`, before jitter. */
export function fittsTime(d: number, w: number, speed = 1): number {
  const id = Math.log2(d / Math.max(1, w) + 1)
  return clamp((FITTS_A + FITTS_B * id) / clamp(speed, 0.25, 4), MIN_MOVE_MS, MAX_MOVE_MS)
}

/** Where to land inside the target: near the centre with a small, size-scaled scatter. */
function aimPoint(to: Point, target: MotionTarget | null, rand: () => number): Point {
  if (!target || target.width < 20 || target.height < 20) return { ...to }
  const gauss = (): number => {
    // Box–Muller, clipped to ±2σ.
    const u = Math.max(1e-9, rand())
    const v = rand()
    return clamp(Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v), -2, 2)
  }
  const sx = Math.min(2.5, target.width * 0.06)
  const sy = Math.min(2.5, target.height * 0.06)
  // Keep well inside the box whatever the draw: never nearer its edge than a third of it.
  const mx = Math.max(0, target.width / 2 - target.width / 3)
  const my = Math.max(0, target.height / 2 - target.height / 3)
  return {
    x: to.x + clamp(gauss() * sx, -mx, mx),
    y: to.y + clamp(gauss() * sy, -my, my)
  }
}

interface Stroke {
  from: Point
  to: Point
  start: number
  duration: number
  /** Perpendicular bow of the arc, px (signed). */
  bow: number
  skew: number
  /** Tremor amplitude, px. */
  tremor: number
}

function strokePoint(s: Stroke, tau: number, phase: [number, number, number]): Point {
  const p = skewedProgress(tau, s.skew)
  const dx = s.to.x - s.from.x
  const dy = s.to.y - s.from.y
  const d = Math.hypot(dx, dy) || 1
  const nx = -dy / d
  const ny = dx / d
  // Cubic Bézier with both control points pushed to one side: an arc whose bulge sits a little
  // before the middle (the wrist swings out early and straightens into the target).
  const c1 = { x: s.from.x + dx / 3 + nx * s.bow * 1.15, y: s.from.y + dy / 3 + ny * s.bow * 1.15 }
  const c2 = {
    x: s.from.x + (2 * dx) / 3 + nx * s.bow * 0.75,
    y: s.from.y + (2 * dy) / 3 + ny * s.bow * 0.75
  }
  const u = 1 - p
  const x = u * u * u * s.from.x + 3 * u * u * p * c1.x + 3 * u * p * p * c2.x + p * p * p * s.to.x
  const y = u * u * u * s.from.y + 3 * u * u * p * c1.y + 3 * u * p * p * c2.y + p * p * p * s.to.y
  // Tremor: two incommensurate wobbles, faded out at both ends so the landing is exact.
  const fade = Math.sin(Math.PI * clamp(tau, 0, 1)) ** 2
  const w =
    s.tremor *
    fade *
    (0.65 * Math.sin(2 * Math.PI * (2.3 * tau + phase[0])) +
      0.35 * Math.sin(2 * Math.PI * (5.1 * tau + phase[1])))
  const along = s.tremor * 0.4 * fade * Math.sin(2 * Math.PI * (3.7 * tau + phase[2]))
  return { x: x + nx * w + (dx / d) * along, y: y + ny * w + (dy / d) * along }
}

/**
 * Plan a humanlike move from `from` to `to` (the target's centre, or a bare point). The plan's
 * samples start after `from` (that is where the pointer already is) and end exactly on `end`.
 */
export function planMotion(
  from: Point,
  to: Point,
  target: MotionTarget | null,
  opts: MotionOptions = {}
): MotionPlan {
  const rand = opts.random ?? (opts.seed !== undefined ? seededRandom(opts.seed) : Math.random)
  const speed = clamp(opts.speed ?? 1, 0.25, 4)
  const hz = clamp(opts.hz ?? DEFAULT_HZ, 20, 240)
  const end = aimPoint(to, target, rand)
  const dx = end.x - from.x
  const dy = end.y - from.y
  const dist = Math.hypot(dx, dy)
  const w = effectiveWidth(target, dx, dy)
  // How much care the target needs: 0 for a wide area, 1 for a tiny control.
  const precision = clamp((40 - w) / 30, 0, 1)
  const settleMs = Math.round(lerp(35, 95, precision) + rand() * 35)
  const holdMs = Math.round(55 + rand() * 45)
  const doubleClickGapMs = Math.round(85 + rand() * 45)
  const traits: MotionPlan['traits'] = { correction: null, lift: false, bow: 0 }

  if (dist < 1.5) {
    return { samples: [], duration: 0, end, settleMs, holdMs, doubleClickGapMs, traits }
  }

  const total = fittsTime(dist, w, speed) * (0.9 + rand() * 0.2)
  const tremor = clamp(0.25 + dist / 900, 0.25, 1.6) * (0.7 + rand() * 0.6)
  const bowSign = rand() < 0.5 ? -1 : 1
  const bowFor = (d: number): number =>
    d < 30 ? 0 : bowSign * Math.min(110, d * (0.035 + rand() * 0.1))
  const skew = 0.12 + 0.3 * precision + rand() * 0.08

  const strokes: Stroke[] = []
  // A corrective sub-movement: far enough and small enough that a single push would miss a bit.
  const id = Math.log2(dist / w + 1)
  const correct = dist > 160 && w < 70 && rand() < clamp((id - 2.6) / 3.2, 0, 0.65)
  // A finger lift on long strokes – trackpad users run out of pad.
  const lift = dist > 620 && rand() < 0.4
  traits.lift = lift

  let primaryEnd = end
  let correctionMs = 0
  if (correct) {
    const over = rand() < 0.55
    traits.correction = over ? 'overshoot' : 'undershoot'
    const miss = clamp(dist * (0.025 + rand() * 0.03), 4, 26) * (over ? 1 : -1)
    const side = (rand() - 0.5) * Math.min(10, w * 0.4)
    const ux = dx / dist
    const uy = dy / dist
    primaryEnd = { x: end.x + ux * miss - uy * side, y: end.y + uy * miss + ux * side }
    correctionMs = clamp(total * 0.2, 70, 150)
  }
  const primaryMs = total - correctionMs
  const liftMs = lift ? Math.round(45 + rand() * 45) : 0

  if (lift) {
    const split = 0.55 + rand() * 0.15
    const mid = {
      x: lerp(from.x, primaryEnd.x, split) + (rand() - 0.5) * 12,
      y: lerp(from.y, primaryEnd.y, split) + (rand() - 0.5) * 12
    }
    const d1 = Math.hypot(mid.x - from.x, mid.y - from.y)
    const d2 = Math.hypot(primaryEnd.x - mid.x, primaryEnd.y - mid.y)
    // The first stroke is the bigger, faster one; the second carries the precision.
    const t1 = primaryMs * 0.56
    strokes.push({ from, to: mid, start: 0, duration: t1, bow: bowFor(d1), skew: 0.08, tremor })
    strokes.push({
      from: mid,
      to: primaryEnd,
      start: t1 + liftMs,
      duration: primaryMs - t1,
      bow: bowFor(d2) * 0.6,
      skew,
      tremor: tremor * 0.8
    })
  } else {
    strokes.push({
      from,
      to: primaryEnd,
      start: 0,
      duration: primaryMs,
      bow: bowFor(dist),
      skew,
      tremor
    })
  }
  traits.bow = strokes[0].bow
  if (correct) {
    const last = strokes[strokes.length - 1]
    strokes.push({
      from: primaryEnd,
      to: end,
      start: last.start + last.duration + Math.round(10 + rand() * 25),
      duration: correctionMs,
      bow: 0,
      skew: 0.35,
      tremor: 0.15
    })
  }

  const phase: [number, number, number] = [rand(), rand(), rand()]
  const lastStroke = strokes[strokes.length - 1]
  const duration = Math.round(lastStroke.start + lastStroke.duration)
  const period = 1000 / hz
  const samples: MotionSample[] = []
  let t = period * (0.6 + rand() * 0.4)
  const at = (time: number): Point => {
    let s = strokes[0]
    for (const k of strokes) if (time >= k.start) s = k
    const tau = (time - s.start) / s.duration
    if (tau >= 1) return s.to
    return strokePoint(s, tau, phase)
  }
  let prev = from
  while (t < duration) {
    const p = at(t)
    // A pointer that did not move sends nothing (a still mouse is silent).
    if (Math.hypot(p.x - prev.x, p.y - prev.y) >= 0.5) {
      samples.push({ x: round2(p.x), y: round2(p.y), t: Math.round(t) })
      prev = p
    }
    t += period * (0.9 + rand() * 0.2)
  }
  // The landing sample: it replaces a last sample that came less than a frame before it, so
  // the stream keeps its pace to the very end.
  const landing = { x: round2(end.x), y: round2(end.y), t: duration }
  const last = samples[samples.length - 1]
  if (last && duration - last.t < period * 0.8) samples[samples.length - 1] = landing
  else samples.push(landing)
  return {
    samples,
    duration,
    end: { x: round2(end.x), y: round2(end.y) },
    settleMs,
    holdMs,
    doubleClickGapMs,
    traits
  }
}

function round2(v: number): number {
  return Math.round(v * 100) / 100
}

/**
 * Where a pointer is assumed to start when the agent has not moved in this tab yet: a little
 * below and to the side of the target, inside the viewport, so the first move is a short,
 * believable reach rather than a jump from the corner.
 */
export function restingStart(to: Point, rand: () => number = Math.random): Point {
  const side = rand() < 0.5 ? -1 : 1
  return {
    x: Math.max(4, to.x + side * (120 + rand() * 160)),
    y: Math.max(4, to.y + 90 + rand() * 140)
  }
}

/**
 * Play a plan's samples in real time through `send`, at the plan's own pace. If sending falls
 * behind (a slow host), samples that are already late are skipped rather than sent in a burst:
 * the pointer catches up the way a dropped frame does, and the page never sees a flood.
 */
export async function playMotion(
  plan: MotionPlan,
  send: (p: Point) => Promise<void>,
  clock: { now(): number; sleep(ms: number): Promise<void> } = realClock
): Promise<number> {
  const start = clock.now()
  let sent = 0
  const n = plan.samples.length
  for (let i = 0; i < n; i++) {
    const s = plan.samples[i]
    const wait = start + s.t - clock.now()
    if (wait > 0) await clock.sleep(wait)
    // Late by more than a sample period and not the last point: skip it.
    const next = plan.samples[i + 1]
    if (next && clock.now() - start > next.t) continue
    await send(s)
    sent++
  }
  return sent
}

const realClock = {
  now: (): number => (typeof performance !== 'undefined' ? performance.now() : Date.now()),
  sleep: (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
}
