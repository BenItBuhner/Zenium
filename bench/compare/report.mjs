// Turns the head-to-head runs (bench/compare/run.mjs JSON files, any number of rounds and parts)
// into one summary: Markdown on stdout, and summary.json next to the inputs for charts.
//
//   node bench/compare/report.mjs <results dir>
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const dir = process.argv[2] ?? 'bench/compare/results'
const files = readdirSync(dir).filter((f) => f.endsWith('.json') && f !== 'summary.json')
const runs = files.map((f) => ({ file: f, ...JSON.parse(readFileSync(join(dir, f), 'utf8')) }))
const ORDER = ['zenium', 'chrome', 'edge', 'brave', 'firefox']
const NAMES = {
  zenium: 'Zenium',
  chrome: 'Chrome',
  edge: 'Edge',
  brave: 'Brave',
  firefox: 'Firefox'
}

const median = (xs) => {
  const v = xs.filter((x) => typeof x === 'number' && Number.isFinite(x)).sort((a, b) => a - b)
  if (!v.length) return null
  const m = v.length >> 1
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2
}
const geomean = (xs) =>
  xs.length ? Math.exp(xs.reduce((s, x) => s + Math.log(Math.max(x, 1)), 0) / xs.length) : null

const seen = new Set()
for (const r of runs)
  for (const part of ['pageload', 'suites', 'memory', 'startup'])
    for (const b of Object.keys(r[part] ?? {})) seen.add(b)
const browsers = ORDER.filter((b) => seen.has(b))

const versions = {}
for (const r of runs)
  for (const [b, v] of Object.entries(r.versions ?? {})) versions[b] ??= v.product ?? v.ua
const machines = [...new Set(runs.map((r) => `${r.machine?.cpu} (${r.machine?.cores} threads)`))]

// --- page loads -------------------------------------------------------------------------------
const METRICS = ['ttfb', 'fcp', 'lcp', 'load']
// per browser → site → phase → metric → [values over rounds]
const raw = {}
for (const r of runs)
  for (const [b, list] of Object.entries(r.pageload ?? {}))
    for (const row of list)
      for (const phase of ['cold', 'warm']) {
        const m = row[phase]
        if (!m || m.error || /^(chrome-error|about:|edge-error)/.test(m.url ?? '')) continue
        for (const k of METRICS) {
          ;(((raw[b] ??= {})[row.site] ??= {})[phase] ??= {})[k] ??= []
          raw[b][row.site][phase][k].push(m[k])
        }
      }
const sites = [...new Set(Object.values(raw).flatMap((s) => Object.keys(s)))]
const siteMedian = (b, site, phase, k) => median(raw[b]?.[site]?.[phase]?.[k] ?? [])

const pageload = { sites: [], overall: {} }
for (const phase of ['cold', 'warm'])
  for (const k of METRICS) {
    // Only sites every browser measured, so a blocked page cannot help or hurt one browser.
    const common = sites.filter((s) => browsers.every((b) => siteMedian(b, s, phase, k) != null))
    for (const b of browsers)
      ((pageload.overall[b] ??= {})[phase] ??= {})[k] = {
        geomean: Math.round(geomean(common.map((s) => siteMedian(b, s, phase, k)))),
        sites: common.length
      }
  }
// Site-by-site: who painted the main content first (cold LCP, falling back to FCP).
const wins = Object.fromEntries(browsers.map((b) => [b, 0]))
for (const s of sites) {
  const row = { site: s }
  for (const b of browsers)
    row[b] = Object.fromEntries(
      ['cold', 'warm'].flatMap((p) => METRICS.map((k) => [`${p}_${k}`, siteMedian(b, s, p, k)]))
    )
  const key = browsers.every((b) => row[b].cold_lcp != null) ? 'cold_lcp' : 'cold_fcp'
  if (browsers.every((b) => row[b][key] != null)) {
    const best = browsers.reduce((a, b) => (row[b][key] < row[a][key] ? b : a))
    row.fastest = best
    wins[best]++
  }
  pageload.sites.push(row)
}
pageload.wins = wins

// --- suites -------------------------------------------------------------------------------------
const SUITES = ['speedometer', 'jetstream', 'motionmark']
const suites = {}
for (const b of browsers)
  for (const s of SUITES) {
    const scores = runs.map((r) => r.suites?.[b]?.[s]?.score).filter((x) => x != null)
    ;(suites[b] ??= {})[s] = { median: median(scores), runs: scores }
  }

// --- startup and memory ---------------------------------------------------------------------------
const startup = {}
const memory = {}
for (const b of browsers) {
  const all = runs.flatMap((r) => (r.startup?.[b]?.runs ?? []).slice(1))
  startup[b] = { median: median(all), runs: all.length }
  const mem = runs.map((r) => r.memory?.[b]).filter(Boolean)
  memory[b] = {
    tabs: mem[0]?.tabs ?? null,
    privateMB: median(mem.map((m) => m.privateMB)),
    idlePrivateMB: median(mem.map((m) => m.idlePrivateMB)),
    workingSetMB: median(mem.map((m) => m.workingSetMB)),
    liveTabs: median(mem.map((m) => m.liveTabs)),
    processes: median(mem.map((m) => m.processes)),
    runs: mem.length
  }
}

const summary = {
  generated: new Date().toISOString(),
  rounds: new Set(runs.map((r) => r.round)).size,
  machines,
  versions,
  browsers,
  pageload,
  suites,
  startup,
  memory,
  errors: runs.flatMap((r) => r.errors ?? [])
}
writeFileSync(join(dir, 'summary.json'), JSON.stringify(summary, null, 1))

// --- Markdown -------------------------------------------------------------------------------------
const fmt = (v, d = 0) => (v == null ? '–' : Number(v).toFixed(d))
const head = (cols) => `| ${cols.join(' | ')} |\n|${cols.map(() => '---').join('|')}|`
const out = []
out.push(`# Browser head-to-head`, '')
out.push(`Machines: ${machines.join('; ')}. Rounds: ${summary.rounds}.`, '')
out.push(head(['Browser', 'Version']))
for (const b of browsers) out.push(`| ${NAMES[b]} | ${versions[b] ?? '–'} |`)
out.push('', '## Page loads (geometric mean over sites, ms, lower is better)', '')
out.push(
  head([
    'Browser',
    'Cold first byte',
    'Cold FCP',
    'Cold LCP',
    'Cold load',
    'Warm first byte',
    'Warm FCP',
    'Warm LCP',
    'Warm load',
    'Fastest on'
  ])
)
for (const b of browsers) {
  const o = pageload.overall[b]
  out.push(
    `| ${NAMES[b]} | ${fmt(o.cold.ttfb.geomean)} | ${fmt(o.cold.fcp.geomean)} | ${fmt(o.cold.lcp.geomean)} | ${fmt(o.cold.load.geomean)} | ${fmt(o.warm.ttfb.geomean)} | ${fmt(o.warm.fcp.geomean)} | ${fmt(o.warm.lcp.geomean)} | ${fmt(o.warm.load.geomean)} | ${wins[b]} sites |`
  )
}
out.push(
  '',
  `Sites counted: ${pageload.overall[browsers[0]]?.cold.lcp.sites ?? 0} of ${sites.length} (the ones every browser loaded).`
)
out.push('', '## Standard tests (median score, higher is better)', '')
out.push(head(['Browser', 'Speedometer 3.1', 'JetStream 3.0', 'MotionMark 1.3.2']))
for (const b of browsers)
  out.push(
    `| ${NAMES[b]} | ${fmt(suites[b].speedometer.median, 1)} | ${fmt(suites[b].jetstream.median, 1)} | ${fmt(suites[b].motionmark.median, 1)} |`
  )
out.push('', '## Startup and memory', '')
out.push(
  head([
    'Browser',
    'Start to page painted (ms)',
    'Idle memory (MB)',
    `Memory with ${memory[browsers[0]]?.tabs ?? '?'} tabs (MB)`,
    'Tabs loaded',
    'Processes'
  ])
)
for (const b of browsers)
  out.push(
    `| ${NAMES[b]} | ${fmt(startup[b].median)} | ${fmt(memory[b].idlePrivateMB)} | ${fmt(memory[b].privateMB)} | ${fmt(memory[b].liveTabs)} | ${fmt(memory[b].processes)} |`
  )
if (summary.errors.length) {
  out.push('', '## Errors', '')
  for (const e of summary.errors) out.push(`- ${e.browser} ${e.test}: ${e.error}`)
}
console.log(out.join('\n'))
