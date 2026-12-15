// One adapter per browser for the head-to-head benchmark. Every adapter can start the browser on
// a profile folder (with or without a debugging connection), open a tab in front or behind, run
// script in a tab, close a tab, and quit. Chrome, Edge, Brave and Zenium are driven over the
// Chrome DevTools Protocol; Firefox over Marionette, its own automation protocol. Nothing here
// changes a browser's settings beyond skipping its first-run screens: each runs as it ships.
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { CdpClient, MarionetteClient } from '../memory/lib/proto.mjs'
import { killRun } from './procs.mjs'

const WIN = process.platform === 'win32'
const here = fileURLToPath(new URL('.', import.meta.url))
export const ZENIUM_DIR = process.env.ZENIUM_DIR ?? resolve(here, '../..')
export const WIDTH = 1280
export const HEIGHT = 900
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function linuxChromium() {
  const root = '/opt/pw-browsers'
  const dir = existsSync(root)
    ? readdirSync(root)
        .filter((d) => /^chromium-\d+$/.test(d))
        .sort()
        .pop()
    : null
  return dir ? join(root, dir, 'chrome-linux64/chrome') : 'chromium'
}

const PF = process.env.ProgramFiles ?? 'C:\\Program Files'
const PF86 = process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)'

export const BINARIES = {
  chrome:
    process.env.CHROME_BIN ??
    (WIN ? join(PF, 'Google\\Chrome\\Application\\chrome.exe') : linuxChromium()),
  edge:
    process.env.EDGE_BIN ??
    (WIN ? join(PF86, 'Microsoft\\Edge\\Application\\msedge.exe') : '/opt/microsoft/msedge/msedge'),
  brave:
    process.env.BRAVE_BIN ??
    (WIN
      ? join(PF, 'BraveSoftware\\Brave-Browser\\Application\\brave.exe')
      : '/opt/brave.com/brave/brave'),
  firefox:
    process.env.FIREFOX_BIN ??
    (WIN ? join(PF, 'Mozilla Firefox\\firefox.exe') : '/opt/bench/firefox/firefox'),
  // The packaged app on Windows (electron-builder --dir); Electron and the checkout elsewhere.
  zenium:
    process.env.ZENIUM_EXE ??
    (WIN
      ? join(ZENIUM_DIR, 'dist\\win-unpacked\\zenium.exe')
      : join(ZENIUM_DIR, 'node_modules/electron/dist/electron'))
}

export const BROWSERS = Object.keys(BINARIES)

export async function waitFor(fn, timeoutMs, what) {
  const until = Date.now() + timeoutMs
  let last
  while (Date.now() < until) {
    try {
      const v = await fn()
      if (v) return v
    } catch (e) {
      last = e
    }
    await sleep(250)
  }
  throw new Error(`timed out waiting for ${what}${last ? `: ${last.message}` : ''}`)
}

function start(bin, args, env = {}) {
  const child = spawn(bin, args, {
    env: { ...process.env, ...env },
    stdio: 'ignore',
    detached: !WIN,
    windowsHide: false
  })
  child.on('error', () => {})
  return child
}

const isRoot = !WIN && process.getuid?.() === 0

// ---------------------------------------------------------------------------------------------
// Chrome, Edge, Brave
// ---------------------------------------------------------------------------------------------

class ChromiumFamily {
  constructor(kind, { profileDir, port }) {
    this.kind = kind
    this.profileDir = profileDir
    this.port = port
  }

  get marker() {
    return this.profileDir
  }

  /** What finds this run's processes (`procs.mjs`). */
  get ids() {
    return { rootPid: this.rootPid, marker: this.profileDir, exe: BINARIES[this.kind] }
  }

  args(url, debug) {
    return [
      `--user-data-dir=${this.profileDir}`,
      ...(debug ? [`--remote-debugging-port=${this.port}`] : []),
      '--no-first-run',
      '--no-default-browser-check',
      `--window-size=${WIDTH},${HEIGHT}`,
      '--window-position=0,0',
      ...(isRoot ? ['--no-sandbox'] : []),
      ...(WIN ? [] : ['--password-store=basic']),
      url
    ]
  }

  /** Starts the browser; with `debug`, connects to it. Returns the time the process began. */
  async launch({ url = 'about:blank', debug = true } = {}) {
    const t0 = Date.now()
    this.child = start(BINARIES[this.kind], this.args(url, debug))
    this.rootPid = this.child.pid
    if (debug) {
      const ws = await waitFor(
        async () =>
          (await (await fetch(`http://127.0.0.1:${this.port}/json/version`)).json())
            .webSocketDebuggerUrl,
        60_000,
        `${this.kind} to start`
      )
      this.cdp = await CdpClient.connect(ws)
    }
    return t0
  }

  async pages() {
    const { targetInfos } = await this.cdp.send('Target.getTargets')
    return targetInfos.filter((t) => t.type === 'page')
  }

  async openTab(url, { background = false } = {}) {
    const { targetId } = await this.cdp.send('Target.createTarget', { url, background })
    return { targetId }
  }

  async session(tab) {
    if (!tab.sessionId) {
      const { sessionId } = await this.cdp.send('Target.attachToTarget', {
        targetId: tab.targetId,
        flatten: true
      })
      tab.sessionId = sessionId
    }
    return tab.sessionId
  }

  async evaluate(tab, expression, timeoutMs = 15_000) {
    return this.cdp.evaluate(await this.session(tab), expression, timeoutMs)
  }

  async activate(tab) {
    await this.cdp.send('Target.activateTarget', { targetId: tab.targetId })
  }

  async closeTab(tab) {
    await this.cdp.send('Target.closeTarget', { targetId: tab.targetId }).catch(() => {})
  }

  /** Tabs the browser still has a live page for (Chrome-family discards are not detectable). */
  async liveTabs() {
    return (await this.pages()).filter((t) => /^https?:/.test(t.url)).length
  }

  async quit() {
    await this.cdp?.send('Browser.close', {}, undefined, 5_000).catch(() => {})
    this.cdp?.close()
    await sleep(1_500)
    await killRun(this.ids)
  }
}

// ---------------------------------------------------------------------------------------------
// Zenium
// ---------------------------------------------------------------------------------------------

class Zenium extends ChromiumFamily {
  constructor(opts) {
    super('zenium', opts)
  }

  /** Skip the welcome screens only; every other setting stays at its default. */
  prepareProfile() {
    const file = join(this.profileDir, 'zen', 'state.json')
    if (existsSync(file)) return
    mkdirSync(join(this.profileDir, 'zen'), { recursive: true })
    writeFileSync(
      file,
      JSON.stringify({
        version: 6,
        settings: {
          onboardingDone: true,
          defaultBrowserPromptDismissed: new Date().toISOString()
        }
      })
    )
  }

  args(url, debug) {
    return [
      ...(WIN ? [] : [ZENIUM_DIR]),
      ...(isRoot ? ['--no-sandbox'] : []),
      `--user-data-dir=${this.profileDir}`,
      ...(debug ? [`--remote-debugging-port=${this.port}`] : []),
      ...(url && url !== 'about:blank' ? [url] : [])
    ]
  }

  async launch(opts = {}) {
    this.prepareProfile()
    const t0 = await super.launch(opts)
    if (opts.debug === false) return t0
    this.shellId = await waitFor(
      async () =>
        (await this.pages()).find((t) => /out\/renderer\/index\.html/.test(t.url))?.targetId,
      60_000,
      'the Zenium window'
    )
    const { sessionId } = await this.cdp.send('Target.attachToTarget', {
      targetId: this.shellId,
      flatten: true
    })
    this.shell = sessionId
    await waitFor(
      () => this.cdp.evaluate(this.shell, `typeof window.zen?.invoke === 'function'`),
      60_000,
      'the Zenium bridge'
    )
    return t0
  }

  invoke(name, args) {
    return this.cdp.evaluate(
      this.shell,
      `window.zen.invoke(${JSON.stringify(name)}, ${JSON.stringify(args ?? null)})`,
      30_000
    )
  }

  async openTab(url, { background = false } = {}) {
    const before = new Set((await this.pages()).map((t) => t.targetId))
    const tabId = await this.invoke('tab.create', { url, active: !background })
    const targetId = await waitFor(
      async () =>
        (await this.pages()).find(
          (t) => !before.has(t.targetId) && /^(https?:|about:blank|$)/.test(t.url)
        )?.targetId,
      15_000,
      'the new tab'
    )
    return { tabId, targetId }
  }

  async activate(tab) {
    await this.invoke('tab.activate', { tabId: tab.tabId })
  }

  async closeTab(tab) {
    await this.invoke('tab.close', { tabId: tab.tabId, force: true }).catch(() => {})
  }

  /** Tabs with a page loaded (not asleep) in Zenium's own state. */
  async liveTabs() {
    return this.cdp.evaluate(
      this.shell,
      `window.zen.invoke('app.getState').then((s) => Object.values(s.tabs ?? {})
        .filter((t) => /^https?:/.test(t.url ?? '') && !t.discarded).length)`,
      30_000
    )
  }

  async quit() {
    this.cdp?.close()
    await killRun(this.ids)
  }
}

// ---------------------------------------------------------------------------------------------
// Firefox
// ---------------------------------------------------------------------------------------------

/** First-run screens and the default-browser question off; everything else as shipped. */
const FIREFOX_PREFS = {
  'browser.shell.checkDefaultBrowser': false,
  'browser.aboutwelcome.enabled': false,
  'browser.startup.homepage_override.mstone': 'ignore',
  'browser.startup.firstrunSkipsHomepage': true,
  'datareporting.policy.dataSubmissionPolicyBypassNotification': true,
  'toolkit.telemetry.reportingpolicy.firstRun': false,
  'trailhead.firstrun.didSeeAboutWelcome': true,
  'browser.tabs.warnOnClose': false,
  'browser.warnOnQuit': false,
  // The automation agent's "recommended" prefs switch off things a normal profile has.
  'remote.prefs.recommended': false
}

class Firefox {
  constructor({ profileDir, port }) {
    this.kind = 'firefox'
    this.profileDir = profileDir
    this.port = port
  }

  get marker() {
    return this.profileDir
  }

  /** What finds this run's processes (`procs.mjs`). */
  get ids() {
    return { rootPid: this.rootPid, marker: this.profileDir, exe: BINARIES[this.kind] }
  }

  prepareProfile() {
    mkdirSync(this.profileDir, { recursive: true })
    // Behind a TLS-intercepting proxy (a cloud box), Firefox needs the proxy's CA in its own store.
    const ca = process.env.FIREFOX_EXTRA_CA
    if (ca && existsSync(ca) && !existsSync(join(this.profileDir, 'cert9.db')))
      execFileSync('certutil', [
        '-A',
        '-n',
        'extra-ca',
        '-t',
        'C,,',
        '-i',
        ca,
        '-d',
        `sql:${this.profileDir}`
      ])
    writeFileSync(
      join(this.profileDir, 'user.js'),
      Object.entries({ ...FIREFOX_PREFS, 'marionette.port': this.port })
        .map(([k, v]) => `user_pref(${JSON.stringify(k)}, ${JSON.stringify(v)});`)
        .join('\n')
    )
  }

  async launch({ url = 'about:blank', debug = true } = {}) {
    this.prepareProfile()
    const args = [
      '-profile',
      this.profileDir,
      '-no-remote',
      ...(WIN ? ['-wait-for-browser'] : []),
      ...(debug ? ['-marionette'] : []),
      '-width',
      String(WIDTH),
      '-height',
      String(HEIGHT),
      url
    ]
    const t0 = Date.now()
    this.child = start(BINARIES.firefox, args, {
      MOZ_CRASHREPORTER_DISABLE: '1',
      MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: '1'
    })
    this.rootPid = this.child.pid
    if (!debug) return t0
    this.m = await waitFor(() => MarionetteClient.connect(this.port), 60_000, 'Firefox to start')
    await this.m.send('WebDriver:SetTimeouts', { pageLoad: 60_000, script: 600_000 })
    this.home = (await this.m.send('WebDriver:GetWindowHandle')).value
    this.current = this.home
    return t0
  }

  async switchTo(handle) {
    if (this.current === handle) return
    await this.m.context('content')
    await this.m.send('WebDriver:SwitchToWindow', { handle, focus: true }, 10_000)
    this.current = handle
  }

  async openTab(url, { background = false } = {}) {
    if (background) {
      // A tab added behind the one in front, as a middle-click would.
      await this.m.run(
        'chrome',
        `gBrowser.addTab(arguments[0], { inBackground: true,
           triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() }); return true`,
        [url]
      )
      return { background: true }
    }
    await this.m.context('content')
    const { handle } = await this.m.send('WebDriver:NewWindow', { type: 'tab', focus: true })
    await this.switchTo(handle)
    // Navigate waits for the load event; a page that never finishes is measured as it stands.
    await this.m.send('WebDriver:Navigate', { url }, 70_000).catch(() => {})
    return { handle }
  }

  async evaluate(tab, expression, timeoutMs = 15_000) {
    await this.switchTo(tab.handle)
    return this.m.run('content', `return ${expression}`, [], timeoutMs)
  }

  async activate(tab) {
    await this.switchTo(tab.handle)
  }

  async closeTab(tab) {
    await this.switchTo(tab.handle)
    await this.m.send('WebDriver:CloseWindow').catch(() => {})
    this.current = null
    await this.switchTo(this.home)
  }

  async liveTabs() {
    return this.m.run(
      'chrome',
      `return gBrowser.tabs.filter((t) => !t.hasAttribute('pending') &&
         /^https?:/.test(t.linkedBrowser.currentURI.spec)).length`
    )
  }

  async quit() {
    await this.m?.send('Marionette:Quit', { flags: ['eForceQuit'] }, 5_000).catch(() => {})
    this.m?.close()
    await sleep(1_500)
    await killRun(this.ids)
  }
}

export function makeBrowser(kind, opts) {
  if (!existsSync(BINARIES[kind])) throw new Error(`${kind} not found at ${BINARIES[kind]}`)
  if (kind === 'zenium') return new Zenium(opts)
  if (kind === 'firefox') return new Firefox(opts)
  return new ChromiumFamily(kind, opts)
}
