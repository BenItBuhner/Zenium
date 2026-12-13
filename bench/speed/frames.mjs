#!/usr/bin/env node
// Page-load micro-benchmark on a synthetic page served locally (no network noise): a top
// document with K cross-site iframes (each its own process under site isolation) and R
// sub-resources. Opens the page in a fresh foreground tab `--loads` times and reports the median
// load time (navigation start → load event end) and the memory the open tab adds to the
// browser's whole process tree.
//
//   node bench/speed/frames.mjs [--frames 12] [--res 120] [--loads 7] [--label name]
//        [--zenium-state '{...}'] [--args-json '[...]'] [--env-json '{...}']
import { createServer } from 'node:http'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { makeBrowser } from '../memory/lib/browsers.mjs'
import { CdpClient } from '../memory/lib/proto.mjs'
import { writeFileSync } from 'node:fs'
import { sampleTree, median } from '../memory/lib/sample.mjs'

const argv = process.argv.slice(2)
const opt = (name, def) => {
  const i = argv.indexOf(`--${name}`)
  return i >= 0 ? argv[i + 1] : def
}
const FRAMES = Number(opt('frames', 12))
const RES = Number(opt('res', 120))
const LOADS = Number(opt('loads', 7))
const LABEL = opt('label', 'zenium')
const STATE = JSON.parse(opt('zenium-state', '{}'))
const EXTRA = JSON.parse(opt('args-json', '[]'))
const ENV = JSON.parse(opt('env-json', '{}'))
const KEEP = argv.includes('--keep') // keep every loaded tab open; report what they add together
const TRACE = opt('trace', '') // a Chromium trace of the last load
const BG_TABS = Number(opt('bg-tabs', 0)) // light background tabs open during the loads
const PROFILE = opt('profile', '') // write a CPU profile of the main process over the loads
/** CPU time (ms) the process has used so far, from /proc/<pid>/stat (utime + stime). */
const cpuMs = (pid) => {
  const f = readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1].split(' ')
  return ((Number(f[11]) + Number(f[12])) * 1000) / 100
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// A tiny PNG and a script that does a little work, both cacheable for a short while only, so
// every load refetches (as a first visit would).
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64'
)
const server = createServer((req, res) => {
  const url = new URL(req.url, 'http://x')
  const host = req.headers.host ?? ''
  const nocache = { 'cache-control': 'no-store' }
  if (url.pathname === '/top') {
    const port = host.split(':')[1]
    const n = Number(url.searchParams.get('n') ?? 0)
    let body = `<!doctype html><script>window.__first=performance.now()</script><title>bench</title><h1>bench ${n}</h1>`
    for (let i = 0; i < RES; i++) {
      if (i % 4 === 0) body += `<script src="/s.js?${n}-${i}"></script>`
      else body += `<img src="/i.png?${n}-${i}" width=4 height=4>`
    }
    for (let i = 0; i < FRAMES; i++)
      body += `<iframe src="http://f${i}.bench.test:${port}/frame?${n}" width=120 height=60></iframe>`
    res.writeHead(200, { 'content-type': 'text/html', ...nocache })
    return res.end(body)
  }
  if (url.pathname === '/frame') {
    res.writeHead(200, { 'content-type': 'text/html', ...nocache })
    return res.end(
      `<!doctype html><p>frame</p><img src="/i.png?f1"><img src="/i.png?f2"><script src="/s.js?f"></script>`
    )
  }
  if (url.pathname === '/s.js') {
    res.writeHead(200, { 'content-type': 'text/javascript', ...nocache })
    return res.end(
      'window.__n=(window.__n||0)+1;for(let i=0,a=[];i<2000;i++)a.push({i,s:String(i)})'
    )
  }
  if (url.pathname === '/i.png') {
    res.writeHead(200, { 'content-type': 'image/png', ...nocache })
    return res.end(PNG)
  }
  res.writeHead(404)
  res.end()
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const PORT = server.address().port

const profileDir = mkdtempSync(join(tmpdir(), 'zspeed-'))
const browser = makeBrowser('zenium', {
  profileDir,
  zeniumState: STATE,
  env: ENV,
  extraArgs: [
    `--host-resolver-rules=MAP *.test 127.0.0.1`,
    ...(PROFILE ? ['--inspect=9339'] : []),
    ...EXTRA
  ],
  log: process.env.BENCH_LOG ? (s) => process.stderr.write(s) : undefined
})
const pids = () => [browser.rootPid]
try {
  await browser.launch()
  await sleep(Number(opt('warmup', 15)) * 1000) // first-run work (filter lists) out of the way
  const loads = []
  const adds = []
  const firsts = []
  for (let i = 0; i < BG_TABS; i++)
    await browser.openTab(`http://bg${i % 20}.bench.test:${PORT}/frame?bg${i}`)
  if (BG_TABS) await sleep(20_000)
  browser.tabs = []
  const idle = sampleTree(pids()).pssMb
  let cpu0 = 0
  let prof = null
  if (PROFILE) {
    const list = await (await fetch('http://127.0.0.1:9339/json/list')).json()
    prof = await CdpClient.connect(list[0].webSocketDebuggerUrl)
    await prof.send('Profiler.enable')
    await prof.send('Profiler.setSamplingInterval', { interval: 200 })
    await prof.send('Profiler.start')
  }
  for (let n = 0; n < LOADS; n++) {
    if (n === 1) cpu0 = cpuMs(browser.rootPid)
    const before = sampleTree(pids()).pssMb
    const url = `http://top.bench.test:${PORT}/top?n=${n}`
    const tracing = TRACE && n === LOADS - 1
    const events = []
    if (tracing) {
      browser.cdp.on((m) => {
        if (m.method === 'Tracing.dataCollected') events.push(...m.params.value)
      })
      await browser.cdp.send('Tracing.start', {
        transferMode: 'ReportEvents',
        traceConfig: {
          includedCategories: [
            'v8',
            'devtools.timeline',
            'blink',
            'loading',
            'toplevel',
            'disabled-by-default-devtools.timeline',
            'v8.execute',
            'ipc',
            'mojom'
          ]
        }
      })
    }
    const t0 = Date.now()
    const tab = await browser.openTab(url)
    await browser.activate(tab)
    let timing = null
    const until = Date.now() + 30_000
    while (!timing && Date.now() < until) {
      try {
        const id = await browser.target(tab)
        if (id)
          timing = await browser.cdp.withSession(id, (s) =>
            browser.cdp.evaluate(
              s,
              `(() => { const e = performance.getEntriesByType('navigation')[0];
                 return e && e.loadEventEnd > 0 ? { load: e.loadEventEnd, dcl: e.domContentLoadedEventEnd,
                   frames: document.querySelectorAll('iframe').length, pre: window.__preloadT, first: window.__first, resp: e.responseEnd } : null })()`,
              5_000
            )
          )
      } catch {
        /* not ready */
      }
      if (!timing) await sleep(50)
    }
    const wall = Date.now() - t0
    if (tracing) {
      const done = new Promise((r) =>
        browser.cdp.on((m) => m.method === 'Tracing.tracingComplete' && r())
      )
      await browser.cdp.send('Tracing.end')
      await done
      writeFileSync(TRACE, JSON.stringify(events))
    }
    await sleep(4_000)
    const after = sampleTree(pids()).pssMb
    loads.push(timing?.load ?? NaN)
    firsts.push((timing?.first ?? NaN) - (timing?.resp ?? NaN))
    adds.push(after - before)
    process.stderr.write(
      `load ${n}: ${timing ? Math.round(timing.load) : 'timeout'} ms (dcl ${Math.round(timing?.dcl)}), wall ${wall} ms, first script ${timing?.first?.toFixed(1)} (html done ${timing?.resp?.toFixed(1)}) +${Math.round(after - before)} MB\n`
    )
    if (!KEEP) {
      await browser.invoke('tab.close', { tabId: tab.tabId, force: true })
      browser.tabs = []
      await sleep(2_000)
    }
  }
  if (prof) {
    const { profile } = await prof.send('Profiler.stop', {}, undefined, 60_000)
    writeFileSync(PROFILE, JSON.stringify(profile))
    prof.close()
  }
  const mainCpuPerLoad = Math.round((cpuMs(browser.rootPid) - cpu0) / (LOADS - 1))
  let keptMb
  if (KEEP) {
    await sleep(20_000)
    const s = []
    for (let i = 0; i < 10; i++, await sleep(1_000)) s.push(sampleTree(pids()))
    keptMb = Math.round(median(s.map((x) => x.pssMb)) - idle)
    process.stderr.write(`kept ${LOADS} tabs: +${keptMb} MB, ${s.at(-1).processes} processes\n`)
  }
  const steady = loads.slice(1) // the first load warms caches and processes
  console.log(
    JSON.stringify({
      label: LABEL,
      frames: FRAMES,
      res: RES,
      loadMedianMs: Math.round(median(steady)),
      loads: steady.map(Math.round),
      addedMbMedian: Math.round(median(adds.slice(1))),
      keptMb,
      mainCpuPerLoad,
      firstScriptMs: +median(firsts.slice(1)).toFixed(1)
    })
  )
} finally {
  await browser.close()
  server.close()
  rmSync(profileDir, { recursive: true, force: true })
}
