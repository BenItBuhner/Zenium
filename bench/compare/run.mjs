// Head-to-head browser benchmark: Zenium against Chrome, Edge, Brave and Firefox on the same
// machine, each as it ships. See README.md for what every test does and why.
//
//   node bench/compare/run.mjs --tests seed,startup,pageload,suites,memory \
//     --browsers zenium,chrome,edge,brave,firefox --out results/round-1.json
//
// Browsers take turns test by test (and the order rotates with --round), so a slow patch on
// the machine does not land on one browser only.
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir, cpus, totalmem, release, platform } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { makeBrowser, BINARIES, waitFor } from './browsers.mjs'
import { sampleMemory, killRun } from './procs.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const argv = process.argv.slice(2)
const opt = (name, def) => {
  const i = argv.indexOf(`--${name}`)
  return i >= 0 ? argv[i + 1] : def
}
const TESTS = opt('tests', 'seed,startup,pageload,suites,memory').split(',')
const ORDER = opt('browsers', 'zenium,chrome,edge,brave,firefox').split(',')
const ROUND = Number(opt('round', '1'))
const OUT = opt('out', join(here, 'results', `round-${ROUND}.json`))
const WORK = opt('work', join(tmpdir(), 'zbench-compare'))
const SITES = readFileSync(opt('sites', join(here, 'sites.txt')), 'utf8')
  .split('\n')
  .map((l) => l.trim())
  .filter((l) => l && !l.startsWith('#'))
  .slice(0, Number(opt('max-sites', '1000')))
const MEMORY_TABS = Number(opt('memory-tabs', '30'))
const STARTUP_RUNS = Number(opt('startup-runs', '6'))
const SUITES = opt('suites', 'speedometer,jetstream,motionmark').split(',')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const log = (...m) => console.log(new Date().toISOString().slice(11, 19), ...m)

// Rotate the order every round so no browser always goes first.
const browsers = ORDER.map((_, i) => ORDER[(i + ROUND - 1) % ORDER.length]).filter((b) => {
  if (existsSync(BINARIES[b])) return true
  log(`skipping ${b}: not installed at ${BINARIES[b]}`)
  return false
})

const result = existsSync(OUT)
  ? JSON.parse(readFileSync(OUT, 'utf8'))
  : {
      round: ROUND,
      machine: {
        platform: platform(),
        release: release(),
        cpu: cpus()[0]?.model,
        cores: cpus().length,
        memoryGB: Math.round(totalmem() / 1073741824)
      },
      versions: {},
      startup: {},
      pageload: {},
      suites: {},
      memory: {}
    }
const save = () => {
  mkdirSync(dirname(OUT), { recursive: true })
  writeFileSync(OUT, JSON.stringify(result, null, 1))
}

const templateDir = (b) => join(WORK, 'template', b)
let port = 9500
/** A fresh copy of the browser's seeded profile: no history, no cache, first-run work done. */
function freshProfile(b, tag) {
  const dir = join(WORK, 'runs', `${b}-${tag}-${Date.now()}`)
  mkdirSync(dirname(dir), { recursive: true })
  if (existsSync(templateDir(b))) cpSync(templateDir(b), dir, { recursive: true })
  return dir
}
const cleanup = (dir) => {
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 })
  } catch {
    /* a locked file on Windows; the runner is thrown away anyway */
  }
}

// ---------------------------------------------------------------------------------------------
// In-page measurements
// ---------------------------------------------------------------------------------------------

/** Timings the page's own browser recorded, in ms from the start of the navigation. */
const PAGE_METRICS = `(async () => {
  const nav = performance.getEntriesByType('navigation')[0]
  const paint = {}
  for (const p of performance.getEntriesByType('paint')) paint[p.name] = p.startTime
  const lcp = await new Promise((resolve) => {
    try {
      let last = null
      const po = new PerformanceObserver((l) => {
        const e = l.getEntries()
        if (e.length) last = e[e.length - 1].startTime
      })
      po.observe({ type: 'largest-contentful-paint', buffered: true })
      setTimeout(() => { po.disconnect(); resolve(last) }, 300)
    } catch { resolve(null) }
  })
  const r = (v) => (v == null || v <= 0 ? null : Math.round(v))
  return {
    url: location.href,
    ttfb: r(nav?.responseStart),
    // Where the wait before the first byte went: redirects, DNS, connecting, the request itself.
    proto: nav?.nextHopProtocol || null,
    redirect: nav ? Math.round(nav.redirectEnd - nav.redirectStart) : null,
    dns: nav ? Math.round(nav.domainLookupEnd - nav.domainLookupStart) : null,
    connect: nav ? Math.round(nav.connectEnd - nav.connectStart) : null,
    requestStart: r(nav?.requestStart),
    fcp: r(paint['first-contentful-paint']),
    lcp: r(lcp),
    dcl: r(nav?.domContentLoadedEventEnd),
    load: r(nav?.loadEventEnd),
    requests: performance.getEntriesByType('resource').length,
    kb: Math.round(((nav?.transferSize ?? 0) +
      performance.getEntriesByType('resource').reduce((s, e) => s + (e.transferSize || 0), 0)) / 1024)
  }
})()`

async function loadAndMeasure(br, url) {
  const t0 = Date.now()
  const tab = await br.openTab(url)
  let complete = false
  try {
    complete = await waitFor(
      () =>
        br.evaluate(
          tab,
          `document.readyState === 'complete' && location.href !== 'about:blank'`,
          5_000
        ),
      45_000,
      'load'
    )
  } catch {
    /* measured as it stands */
  }
  // Let the largest paint settle; nobody touches the page, so it keeps updating until then.
  await sleep(2_500)
  let m
  try {
    m = await br.evaluate(tab, PAGE_METRICS, 15_000)
  } catch (e) {
    m = { error: e.message }
  }
  await br.closeTab(tab)
  return { ...m, complete: Boolean(complete), wallMs: Date.now() - t0 }
}

// ---------------------------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------------------------

async function seed(b) {
  // First run: the browser sets its profile up, fetches components and (Zenium) compiles its
  // blocking lists. Wait it out once so no measured run pays for it.
  cleanup(templateDir(b))
  const br = makeBrowser(b, { profileDir: templateDir(b), port: port++ })
  await br.launch()
  try {
    const tab = await br.openTab('https://example.com/')
    await sleep(3_000)
    const ua = await br.evaluate(tab, 'navigator.userAgent').catch(() => null)
    let product = null
    if (br.cdp)
      product = (await br.cdp.send('Browser.getVersion').catch(() => null))?.product ?? null
    result.versions[b] = { ua, product }
    await br.closeTab(tab)
  } catch (e) {
    log(`${b}: version check failed: ${e.message}`)
  }
  await sleep(60_000)
  await br.quit()
  await sleep(2_000)
}

/** Time from starting the program to a page it was given being loaded and painted. */
async function startup(b) {
  const token = { value: '', at: 0 }
  const server = createServer((req, res) => {
    const u = new URL(req.url, 'http://x')
    if (u.pathname === '/ready') {
      if (u.searchParams.get('t') === token.value && !token.at) token.at = Date.now()
      res.writeHead(204).end()
      return
    }
    res.writeHead(200, { 'content-type': 'text/html', 'cache-control': 'no-store' })
    res.end(`<!doctype html><title>Ready</title><h1>Ready</h1><script>
      addEventListener('load', () => requestAnimationFrame(() => requestAnimationFrame(() =>
        fetch('/ready?t=' + new URLSearchParams(location.search).get('t')))))</script>`)
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const url = (t) => `http://127.0.0.1:${server.address().port}/start?t=${t}`
  const times = []
  for (let i = 0; i < STARTUP_RUNS; i++) {
    const dir = freshProfile(b, 'startup')
    const br = makeBrowser(b, { profileDir: dir, port: port++ })
    token.value = `${b}${i}${Date.now()}`
    token.at = 0
    const t0 = await br.launch({ url: url(token.value), debug: false })
    try {
      await waitFor(() => token.at, 60_000, 'the start page')
      times.push(token.at - t0)
    } catch {
      times.push(null)
    }
    await sleep(3_000)
    await killRun(br.ids)
    cleanup(dir)
    await sleep(2_000)
  }
  server.close()
  // The first launch warms the disk cache for the program's files; it is kept but marked.
  result.startup[b] = { runs: times, firstIsColdDisk: true }
  log(`${b} startup`, times)
}

async function pageload(b) {
  const dir = freshProfile(b, 'pageload')
  const br = makeBrowser(b, { profileDir: dir, port: port++ })
  await br.launch()
  const out = []
  for (const url of SITES) {
    const cold = await loadAndMeasure(br, url).catch((e) => ({ error: e.message }))
    const warm = await loadAndMeasure(br, url).catch((e) => ({ error: e.message }))
    out.push({ site: url, cold, warm })
    log(b, url, 'cold', cold.load ?? cold.error, 'warm', warm.load ?? warm.error)
  }
  await br.quit()
  cleanup(dir)
  result.pageload[b] = out
}

const SUITE_DEFS = {
  speedometer: {
    url: 'https://browserbench.org/Speedometer3.1/?startAutomatically=true',
    start: null,
    done: `(() => { const t = document.querySelector('#result-number')?.textContent?.trim();
      return t ? parseFloat(t) || null : null })()`,
    timeoutMs: 30 * 60_000
  },
  jetstream: {
    url: 'https://browserbench.org/JetStream3.0/',
    start: `(() => { if (typeof JetStream === 'undefined' || !JetStream.isReady) return false; JetStream.start(); return true })()`,
    done: `(() => { const t = document.querySelector('#result-summary .score')?.textContent?.trim();
      return t ? parseFloat(t) || null : null })()`,
    timeoutMs: 40 * 60_000
  },
  motionmark: {
    url: 'https://browserbench.org/MotionMark1.3.2/',
    start: `(() => { if (typeof benchmarkController === 'undefined') return false;
      benchmarkController.startBenchmark(); return true })()`,
    done: `(() => { const t = document.querySelector('#results .score')?.textContent?.trim();
      return t ? parseFloat(t) || null : null })()`,
    timeoutMs: 30 * 60_000
  }
}

async function suites(b) {
  const dir = freshProfile(b, 'suites')
  const br = makeBrowser(b, { profileDir: dir, port: port++ })
  await br.launch()
  result.suites[b] ??= {}
  for (const name of SUITES) {
    const def = SUITE_DEFS[name]
    const t0 = Date.now()
    const tab = await br.openTab(def.url)
    try {
      await waitFor(
        () => br.evaluate(tab, `document.readyState === 'complete'`, 5_000),
        60_000,
        'the suite page'
      )
      if (def.start) {
        await sleep(2_000)
        await waitFor(() => br.evaluate(tab, def.start, 10_000), 120_000, `${name} to start`)
      }
      const score = await waitFor(
        () => br.evaluate(tab, def.done, 10_000),
        def.timeoutMs,
        `${name} to finish`
      )
      result.suites[b][name] = { score, minutes: +((Date.now() - t0) / 60_000).toFixed(1) }
    } catch (e) {
      result.suites[b][name] = { error: e.message }
    }
    log(b, name, result.suites[b][name])
    save()
    await br.closeTab(tab)
    await sleep(5_000)
  }
  await br.quit()
  cleanup(dir)
}

async function memory(b) {
  const dir = freshProfile(b, 'memory')
  const br = makeBrowser(b, { profileDir: dir, port: port++ })
  await br.launch()
  const ids = br.ids
  await sleep(20_000)
  const idle = sampleMemory(ids)
  // Tabs open behind the one in front, one a second, as someone middle-clicking links would.
  for (const url of SITES.slice(0, MEMORY_TABS)) {
    await br.openTab(url, { background: true }).catch(() => {})
    await sleep(1_000)
  }
  await sleep(60_000)
  const samples = []
  for (let i = 0; i < 5; i++) {
    const s = sampleMemory(ids)
    samples.push(s)
    await sleep(5_000)
  }
  const med = (k) => samples.map((s) => s[k]).sort((x, y) => x - y)[2]
  const live = await br.liveTabs().catch(() => null)
  await br.quit()
  cleanup(dir)
  result.memory[b] = {
    tabs: MEMORY_TABS,
    liveTabs: live,
    idlePrivateMB: idle.privateMB,
    privateMB: med('privateMB'),
    workingSetMB: med('workingSetMB'),
    commitMB: med('commitMB'),
    processes: med('processes')
  }
  log(b, 'memory', result.memory[b])
}

const RUN = { seed, startup, pageload, suites, memory }

for (const test of TESTS) {
  for (const b of browsers) {
    if (test !== 'seed' && !existsSync(templateDir(b))) {
      log(`${b}: no seeded profile, seeding first`)
      await seed(b).catch((e) => log(`${b} seed failed: ${e.message}`))
    }
    log(`== ${test}: ${b}`)
    try {
      await RUN[test](b)
    } catch (e) {
      log(`${b} ${test} failed: ${e.stack}`)
      result.errors ??= []
      result.errors.push({ browser: b, test, error: e.message })
    }
    save()
  }
}
log('done', OUT)
process.exit(0)
