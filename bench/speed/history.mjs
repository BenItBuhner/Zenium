#!/usr/bin/env node
// Browsing within tabs: each of --tabs tabs walks through --steps different sites one after
// another (cross-site navigations, as following links between sites does). Reports the memory
// of the whole process tree after the walk and whether Back is instant (back/forward cache).
//
//   node bench/speed/history.mjs [--tabs 4] [--steps 8] [--label name] [--args-json '[...]']
import { createServer } from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { makeBrowser } from '../memory/lib/browsers.mjs'
import { sampleTree, median } from '../memory/lib/sample.mjs'

const argv = process.argv.slice(2)
const opt = (name, def) => {
  const i = argv.indexOf(`--${name}`)
  return i >= 0 ? argv[i + 1] : def
}
const TABS = Number(opt('tabs', 4))
const STEPS = Number(opt('steps', 8))
const LABEL = opt('label', 'zenium')
const EXTRA = JSON.parse(opt('args-json', '[]'))
const STATE = JSON.parse(opt('zenium-state', '{}'))
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// A page that holds some memory of its own (a 6 MB array and some DOM), like a real site.
const server = createServer((req, res) => {
  res.writeHead(200, { 'content-type': 'text/html' })
  res.end(`<!doctype html><title>${req.headers.host}</title>
<script>window.__keep = new Float64Array(750000).fill(Math.random());
addEventListener('pageshow', (e) => { window.__persisted = e.persisted })</script>
${'<div><p>text text text</p><img width=2 height=2></div>'.repeat(2000)}`)
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const PORT = server.address().port
const url = (tab, step) => `http://t${tab}s${step}.bench.test:${PORT}/`

const profileDir = mkdtempSync(join(tmpdir(), 'zhist-'))
const browser = makeBrowser('zenium', {
  profileDir,
  zeniumState: STATE,
  extraArgs: [`--host-resolver-rules=MAP *.test 127.0.0.1`, ...EXTRA]
})
const pids = () => [browser.rootPid]
const evalIn = async (tab, expr) => {
  const id = await browser.target(tab)
  return id ? browser.cdp.withSession(id, (s) => browser.cdp.evaluate(s, expr, 5_000)) : null
}
const waitUrl = async (tab, u) => {
  const until = Date.now() + 15_000
  while (Date.now() < until) {
    tab.targetId = null
    tab.url = u
    try {
      if ((await evalIn(tab, `document.readyState === 'complete' && location.href`)) === u) return
    } catch {
      /* navigating */
    }
    await sleep(100)
  }
}
try {
  await browser.launch()
  await sleep(20_000)
  const base = sampleTree(pids())
  const tabs = []
  for (let t = 0; t < TABS; t++) {
    const tab = await browser.openTab(url(t, 0))
    await browser.activate(tab)
    await waitUrl(tab, url(t, 0))
    tabs.push(tab)
  }
  for (let s = 1; s < STEPS; s++)
    for (let t = 0; t < TABS; t++) {
      await browser.invoke('tab.navigate', { tabId: tabs[t].tabId, input: url(t, s) })
      await waitUrl(tabs[t], url(t, s))
    }
  await sleep(15_000)
  const samples = []
  for (let i = 0; i < 10; i++, await sleep(1_000)) samples.push(sampleTree(pids()))
  const after = { pssMb: median(samples.map((x) => x.pssMb)), processes: samples.at(-1).processes }
  // Back once in the first tab: instant (restored from the cache) or loaded again.
  const tab = tabs[0]
  await browser.activate(tab)
  const t0 = Date.now()
  const id = await browser.target(tab)
  await browser.cdp.withSession(id, (s) => browser.cdp.evaluate(s, 'history.back(), true'))
  await waitUrl(tab, url(0, STEPS - 2))
  const backMs = Date.now() - t0
  const persisted = await evalIn(tab, 'window.__persisted === true')
  console.log(
    JSON.stringify({
      label: LABEL,
      tabs: TABS,
      steps: STEPS,
      addedMb: Math.round(after.pssMb - base.pssMb),
      processes: after.processes,
      backMs,
      backFromCache: persisted
    })
  )
} finally {
  await browser.close()
  server.close()
  rmSync(profileDir, { recursive: true, force: true })
}
