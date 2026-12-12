// The agent pointer check: an agent drives a real page in the built app over MCP, and the page
// itself judges what it received. Agents' clicks and hovers used to teleport the pointer (one move
// and a zero-length press in the same instant); they now travel there along a humanlike path
// (src/core/agent/motion.ts). This proves it end to end, on the real input path (CDP's Input
// domain into Chromium), on whatever OS runs it:
//
//   hover-menu    browser_hover on a menu trigger opens its CSS :hover menu, after a stream of
//                 trusted mouse moves – a few dozen at most, at a person's rate, never a burst
//   small-button  browser_click on a 30 px player button: travel, a beat, a press held 50–110 ms,
//                 the click lands inside the button; the path bows (it is not a straight rail)
//   big-area      browser_click on a large drop zone: quick, and the click lands there
//   double-click  a double click fires dblclick, its two clicks a person's gap apart
//   save          a last click on a regular button
//   cursor        the agent's visible cursor is in the page, where the pointer landed
//
// Every event in the page's log must be `isTrusted`.
//
// usage: node agent-pointer-check.mjs (--exe <zenium executable> | --app <repo dir>)
//          --out <dir> [--pace <ms between actions, for a recording>] [--extra-args "<args>"]
import { _electron as electron } from 'playwright'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { HttpClient, waitForEndpoint } from '../../scripts/mcp-soak.mjs'
import { agentSettings, freePort } from './mcp-scenario.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const args = Object.fromEntries(
  process.argv
    .slice(2)
    .reduce((acc, a, i, all) => (a.startsWith('--') ? [...acc, [a.slice(2), all[i + 1]]] : acc), [])
)
const outDir = path.resolve(args.out ?? 'pointer-out')
fs.mkdirSync(outDir, { recursive: true })
const pace = Number(args.pace ?? 0)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const log = (...m) => console.log('[pointer]', ...m)
const results = []

// --- the fixture -------------------------------------------------------------------------------
const lab = fs.readFileSync(path.join(here, 'fixtures', 'pointer-lab.html'))
const server = http.createServer((req, res) => {
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
  res.end(lab)
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const labUrl = `http://127.0.0.1:${server.address().port}/lab`

// --- the app -----------------------------------------------------------------------------------
const port = await freePort()
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'zenium-pointer-'))
fs.mkdirSync(path.join(userData, 'zen'), { recursive: true })
fs.writeFileSync(
  path.join(userData, 'zen', 'state.json'),
  JSON.stringify({
    version: 2,
    settings: {
      onboardingDone: true,
      updates: { autoCheck: false, autoDownload: false, channel: 'stable' },
      shortcutPreset: 'chrome',
      agents: { ...agentSettings(port), approveNewAgents: false }
    }
  })
)
const extra = (args['extra-args'] ?? '').split(' ').filter(Boolean)
const app = await electron.launch({
  ...(args.exe
    ? { executablePath: args.exe, args: [`--user-data-dir=${userData}`, ...extra] }
    : { args: [path.resolve(args.app ?? '.'), `--user-data-dir=${userData}`, ...extra] }),
  env: { ...process.env, ELECTRON_ENABLE_LOGGING: '1' },
  colorScheme: null,
  timeout: 90000
})

// A known, roomy window in front.
const bounds = args.bounds ? JSON.parse(args.bounds) : { x: 0, y: 0, width: 1280, height: 800 }
for (let i = 0; i < 60; i++) {
  const ok = await app
    .evaluate(({ BrowserWindow }, b) => {
      const w = BrowserWindow.getAllWindows().find((x) => !x.getParentWindow() && x.isVisible())
      if (!w) return false
      w.unmaximize()
      w.setBounds(b)
      w.focus()
      return true
    }, bounds)
    .catch(() => false)
  if (ok) break
  await sleep(500)
}

const endpoint = await waitForEndpoint(userData, 60000, { log })
const client = new HttpClient({ url: endpoint.url, token: endpoint.token, name: 'Pointer check' })
await client.initialize()

async function call(name, a = {}) {
  const r = await client.call(name, a)
  if (r.isError) throw new Error(`${name}: ${r.text.slice(0, 400)}`)
  return r.text
}
let tabId = null
async function evaluate(expression) {
  const text = await call('browser_evaluate', { tabId, expression })
  return JSON.parse(text.slice(text.indexOf('\n') + 1))
}

async function step(name, fn) {
  const t0 = Date.now()
  try {
    const detail = await fn()
    results.push({ name, ok: true, ms: Date.now() - t0, detail })
    log('PASS', name, JSON.stringify(detail ?? {}))
  } catch (e) {
    results.push({ name, ok: false, ms: Date.now() - t0, error: String(e?.message ?? e) })
    log('FAIL', name, e?.message ?? e)
  }
  if (pace) await sleep(pace)
}

function expect(cond, message) {
  if (!cond) throw new Error(message)
}

/** What a stretch of the log says about the pointer: counts, rate, bursts, trust. */
function judgeMoves(events) {
  const moves = events.filter((e) => e.type === 'mousemove')
  const gaps = moves.slice(1).map((m, i) => m.t - moves[i].t)
  const span = moves.length > 1 ? moves.at(-1).t - moves[0].t : 0
  // The densest 100 ms window: a burst shows up here whatever the average says.
  let densest = 0
  for (let i = 0; i < moves.length; i++) {
    let j = i
    while (j < moves.length && moves[j].t - moves[i].t < 100) j++
    densest = Math.max(densest, j - i)
  }
  return {
    moves: moves.length,
    spanMs: Math.round(span),
    perSecond: span ? Math.round(((moves.length - 1) / span) * 1000) : null,
    minGapMs: gaps.length ? Math.round(Math.min(...gaps) * 10) / 10 : null,
    densest100ms: densest,
    untrusted: events.filter((e) => !e.trusted).length,
    list: moves
  }
}

/** Largest distance of the moves from the straight line between their ends. */
function bowOf(moves) {
  if (moves.length < 3) return 0
  const a = moves[0]
  const b = moves.at(-1)
  const d = Math.hypot(b.x - a.x, b.y - a.y) || 1
  return Math.max(
    ...moves.map((m) => Math.abs((m.x - a.x) * (b.y - a.y) - (m.y - a.y) * (b.x - a.x)) / d)
  )
}

function checkTravel(j, { minMoves = 5 } = {}) {
  expect(j.untrusted === 0, `${j.untrusted} untrusted events`)
  expect(j.moves >= minMoves, `only ${j.moves} mouse moves on the way (teleported?)`)
  expect(j.moves <= 80, `${j.moves} mouse moves for one action (a flood)`)
  expect(j.densest100ms <= 12, `${j.densest100ms} moves inside 100 ms (a burst)`)
  if (j.perSecond !== null) expect(j.perSecond <= 130, `${j.perSecond} moves a second`)
}

function inside(p, box, slack = 0.5) {
  return (
    p.x >= box.x - slack &&
    p.x <= box.x + box.width + slack &&
    p.y >= box.y - slack &&
    p.y <= box.y + box.height + slack
  )
}

async function clickCheck(id, extraArgs = {}) {
  const box = await evaluate(`__lab.box(${JSON.stringify(id)})`)
  const from = await evaluate('__lab.mark()')
  const t0 = Date.now()
  await call('browser_click', { tabId, target: `#${id}`, ...extraArgs })
  const toolMs = Date.now() - t0
  const events = await evaluate(`__lab.since(${from})`)
  const j = judgeMoves(events)
  checkTravel(j)
  const downs = events.filter((e) => e.type === 'mousedown')
  const ups = events.filter((e) => e.type === 'mouseup')
  const clicks = events.filter((e) => e.type === 'click' && e.target === id)
  expect(downs.length >= 1 && ups.length === downs.length, 'no press and release')
  expect(clicks.length >= 1, `no click reached #${id}`)
  expect(inside(downs[0], box), `the press at ${downs[0].x},${downs[0].y} is outside #${id}`)
  const hold = Math.round(ups[0].t - downs[0].t)
  expect(hold >= 40 && hold <= 140, `the press was held ${hold} ms`)
  // Arrival: the first move onto the press point (the click event's own move to the same
  // point, sent in case nothing travelled first, may follow it).
  const at = (m) => Math.hypot(m.x - downs[0].x, m.y - downs[0].y) < 1.5
  const arrived = j.list.find(at)
  expect(arrived, 'the press is not where the pointer arrived')
  const later = j.list.slice(j.list.indexOf(arrived))
  expect(later.every(at), 'the pointer moved on after arriving')
  const beat = Math.round(downs[0].t - arrived.t)
  expect(beat >= 25, `pressed ${beat} ms after arriving (no beat)`)
  return {
    box,
    toolMs,
    hold,
    beat,
    bow: Math.round(bowOf(j.list)),
    events,
    judged: { ...j, list: undefined }
  }
}

// --- the run -----------------------------------------------------------------------------------
const bows = []
try {
  await step('open', async () => {
    await call('zen_session', { action: 'start', name: 'Pointer lab tour' })
    await call('zen_mode', { mode: 'foreground', takeScreen: true })
    const text = await call('browser_navigate', { url: labUrl })
    tabId = /tab_[A-Za-z0-9_-]+/.exec(text)?.[0] ?? null
    expect(tabId, `no tab id in ${text.slice(0, 200)}`)
    // The page's own first moves (if the OS pointer sits over it) are not ours: start clean.
    await sleep(1200)
    return { tabId, url: labUrl }
  })

  if (!tabId) throw new Error('the lab page did not open')

  await step('hover-menu', async () => {
    const from = await evaluate('__lab.mark()')
    await call('browser_hover', { tabId, target: '#menu-trigger' })
    const events = await evaluate(`__lab.since(${from})`)
    const j = judgeMoves(events)
    checkTravel(j)
    expect(await evaluate('__lab.menuOpen()'), 'the hover menu did not open')
    bows.push(bowOf(j.list))
    return { ...j, list: undefined }
  })

  await step('small-button', async () => {
    const r = await clickCheck('next')
    bows.push(r.bow)
    return { ...r, events: undefined }
  })

  await step('big-area', async () => {
    const r = await clickCheck('area')
    bows.push(r.bow)
    return { ...r, events: undefined }
  })

  await step('double-click', async () => {
    const r = await clickCheck('play', { doubleClick: true })
    const dbl = r.events.filter((e) => e.type === 'dblclick')
    expect(dbl.length === 1, `${dbl.length} dblclick events`)
    const downs = r.events.filter((e) => e.type === 'mousedown')
    const ups = r.events.filter((e) => e.type === 'mouseup')
    expect(downs.length === 2, `${downs.length} presses`)
    const gap = Math.round(downs[1].t - ups[0].t)
    expect(gap >= 50 && gap <= 200, `${gap} ms between the two clicks`)
    return { ...r, gap, events: undefined }
  })

  await step('save', async () => {
    const r = await clickCheck('save')
    bows.push(r.bow)
    return { ...r, events: undefined }
  })

  await step('paths-curve', async () => {
    // Every path bows a random amount; across the moves at least one must be clearly curved.
    expect(Math.max(...bows) >= 4, `no path bowed more than ${Math.max(...bows)} px`)
    return { bows: bows.map((b) => Math.round(b)) }
  })

  await step('cursor', async () => {
    const c = await evaluate(
      `(() => { const el = document.querySelector('[data-zen-agent="cursor"]'); if (!el) return null; const m = /translate\\(([-\\d.]+)px,\\s*([-\\d.]+)px\\)/.exec(el.style.transform); return m ? { x: +m[1], y: +m[2], opacity: el.style.opacity } : { transform: el.style.transform } })()`
    )
    expect(c, 'no agent cursor in the page')
    const box = await evaluate('__lab.box("save")')
    expect(inside(c, box, 2), `the cursor rests at ${JSON.stringify(c)}, not on the last click`)
    return c
  })
} finally {
  await client.close().catch(() => undefined)
  fs.writeFileSync(path.join(outDir, 'result.json'), JSON.stringify(results, null, 2))
  await app.close().catch(() => undefined)
  server.close()
}

const failed = results.filter((r) => !r.ok)
log(`${results.length - failed.length}/${results.length} steps passed`)
process.exit(failed.length ? 1 : 0)
