import type { ImportKind, ImportSource, Platform as PlatformOs } from '../../shared/types'
import type { ImportHost } from '../platform'
import { chromiumExtensions } from './extras'
import {
  ARC_WINDOWS_PACKAGE_PREFIX,
  BROWSER_NAMES,
  CHROMIUM_BROWSERS,
  CHROMIUM_FILES,
  FIREFOX_BROWSERS,
  FIREFOX_FILES,
  SAFARI_FILES,
  arcSidebarPath,
  chromiumInstalls,
  chromiumLockPaths,
  familyOf,
  firefoxLockPaths,
  firefoxRoots,
  joinPath,
  localAppData,
  looksLikeChromiumProfileDir,
  parseLocalState,
  parseProfilesIni,
  safariDir,
  type ChromiumBrowser,
  type FirefoxBrowser,
  type ImportEnvironment
} from './locations'

/**
 * Finding what an import can come from: every Chromium-family profile (Chrome, Edge, Brave, Arc,
 * Vivaldi, Opera, Chromium) and Firefox-family profile (Firefox, Zen, LibreWolf, Waterfox,
 * Floorp) on the machine, Safari on macOS, what each holds, and whether its browser is running.
 * Probed afresh on every `import.sources`, so a browser closed since the dialog opened is seen
 * closed.
 */

export interface DiscoveryOptions {
  os: PlatformOs
  /** The history model takes imported visits (`historyImportSink`); off, no source offers history. */
  historyWritable: boolean
  /** The credential vault exists on this host (`capabilities.passwords`). */
  passwordsAvailable: boolean
  /** Open tabs can become spaces (every desktop host; off in tests that predate it). */
  tabsWritable?: boolean
  /** Extensions can be installed from the Chrome Web Store and Edge Add-ons. */
  extensionsInstallable?: boolean
}

export const FILE_SOURCE_IDS = { bookmarks: 'file:bookmarks', passwords: 'file:passwords' } as const

/** The file sources every host offers: a Netscape bookmarks HTML, a passwords CSV. */
export function fileSources(passwordsAvailable: boolean): ImportSource[] {
  const sources: ImportSource[] = [
    {
      id: FILE_SOURCE_IDS.bookmarks,
      browser: 'file',
      family: 'file',
      browserName: 'Bookmarks HTML file',
      profileId: 'bookmarks',
      name: 'Bookmarks HTML file',
      path: '',
      running: false,
      kinds: ['bookmarks'],
      limits: {}
    }
  ]
  if (passwordsAvailable)
    sources.push({
      id: FILE_SOURCE_IDS.passwords,
      browser: 'file',
      family: 'file',
      browserName: 'Passwords CSV file',
      profileId: 'passwords',
      name: 'Passwords CSV file',
      path: '',
      running: false,
      kinds: ['passwords'],
      limits: {}
    })
  return sources
}

/** The way round for passwords a source keeps where no other app can read them. */
export function passwordLimit(
  browser: ChromiumBrowser | FirefoxBrowser | 'safari',
  os: PlatformOs
): string {
  const name = BROWSER_NAMES[browser]
  if (familyOf(browser) === 'firefox')
    return `This ${name} profile has no saved passwords to read. If ${name} keeps yours elsewhere, export them from ${name} (Passwords, then Export passwords) and import the CSV file here.`
  if (browser === 'safari')
    return `Safari keeps its passwords in the Keychain. Export them from Safari (File, Export, Passwords) and import the CSV file here.`
  if (os === 'win32')
    return `${name} protects its passwords with your Windows account, so they cannot be read from here. Export them from ${name} (Passwords, then Export passwords) and import the CSV file here.`
  return `${name}'s passwords could not be read.`
}

/** Windows Chrome and Edge keep sign-ins sealed to themselves: the way round is signing in again. */
export function cookieLimit(browser: ChromiumBrowser): string {
  const name = BROWSER_NAMES[browser]
  return `${name} locks your site sign-ins to itself on Windows, so they cannot come over. Your passwords can: sign in once in Zenium and it remembers you.`
}

function hasAppBoundKey(localState: string | null): boolean {
  if (!localState) return false
  try {
    const parsed = JSON.parse(localState) as { os_crypt?: { app_bound_encrypted_key?: unknown } }
    return typeof parsed.os_crypt?.app_bound_encrypted_key === 'string'
  } catch {
    return false
  }
}

/** Firefox add-ons are not Chrome extensions: the way round is the same add-on's Chrome version. */
export function extensionLimit(browser: FirefoxBrowser | 'safari'): string {
  return `${BROWSER_NAMES[browser]} add-ons do not run in Zenium. Most have a Chrome version: find them in the Chrome Web Store from Settings, Extensions.`
}

/**
 * Any of the lock markers present means the browser is running. Where the host can tell a held
 * lock from one a crash left behind (Windows), only a held one counts.
 */
export async function isRunning(host: ImportHost, lockPaths: string[]): Promise<boolean> {
  for (const path of lockPaths) {
    if ((await host.stat(path)) === 'missing') continue
    if (!host.lockHeld || (await host.lockHeld(path))) return true
  }
  return false
}

async function isFile(host: ImportHost, path: string): Promise<boolean> {
  return (await host.stat(path)) === 'file'
}

async function isDir(host: ImportHost, path: string): Promise<boolean> {
  return (await host.stat(path)) === 'dir'
}

async function readTextOrNull(host: ImportHost, path: string): Promise<string | null> {
  try {
    return await host.readText(path)
  } catch {
    return null
  }
}

/** Arc's Windows package folders (`TheBrowserCompany.Arc_<hash>`). */
async function arcPackages(host: ImportHost, env: ImportEnvironment): Promise<string[]> {
  if (env.os !== 'win32') return []
  const names = await host.list(joinPath(localAppData(env), 'Packages'))
  return names.filter((n) => n.startsWith(ARC_WINDOWS_PACKAGE_PREFIX))
}

/** Whether a Chromium profile has a session log to read tabs from. */
async function hasChromiumSession(host: ImportHost, profile: string): Promise<boolean> {
  for (const dir of [CHROMIUM_FILES.sessions, CHROMIUM_FILES.encryptedSessions]) {
    const sessions = await host.list(joinPath(profile, dir))
    if (sessions.some((n) => /^Session_\d+$/.test(n))) return true
  }
  for (const name of CHROMIUM_FILES.legacySessions)
    if (await isFile(host, joinPath(profile, name))) return true
  return false
}

async function chromiumSources(
  host: ImportHost,
  browser: ChromiumBrowser,
  env: ImportEnvironment,
  options: DiscoveryOptions
): Promise<ImportSource[]> {
  const sources: ImportSource[] = []
  const installs = chromiumInstalls(browser, env, await arcPackages(host, env))
  for (const install of installs) {
    const userData = install.userData
    if (!(await isDir(host, userData))) continue
    const running = await isRunning(host, chromiumLockPaths(userData, options.os))
    let profiles: { dir: string; name: string; email?: string }[]
    const localState = await readTextOrNull(host, joinPath(userData, 'Local State'))
    // Chrome and Edge on Windows seal cookies "app-bound" once `Local State` carries that key:
    // only the browser itself can open them, so its sign-ins cannot come over.
    const appBound = options.os === 'win32' && hasAppBoundKey(localState)
    if (install.single) {
      profiles = [{ dir: '', name: BROWSER_NAMES[browser] }]
    } else {
      profiles = localState ? parseLocalState(localState).profiles : []
      if (profiles.length === 0) {
        const names = (await host.list(userData)).filter(looksLikeChromiumProfileDir).sort()
        profiles = names.map((dir) => ({ dir, name: dir }))
      }
    }
    // Arc's sidebar is the install's, not a profile's: offered with the first profile.
    const arcSidebar =
      browser === 'arc' && (await isFile(host, arcSidebarPath(userData)))
        ? arcSidebarPath(userData)
        : null
    let first = true
    for (const profile of profiles) {
      const path = profile.dir ? joinPath(userData, profile.dir) : userData
      if (!(await isDir(host, path))) continue
      const kinds: ImportKind[] = []
      const limits: ImportSource['limits'] = {}
      if (await isFile(host, joinPath(path, CHROMIUM_FILES.bookmarks))) kinds.push('bookmarks')
      if (options.historyWritable && (await isFile(host, joinPath(path, CHROMIUM_FILES.history))))
        kinds.push('history')
      let hasLogins = false
      for (const file of CHROMIUM_FILES.logins)
        if (await isFile(host, joinPath(path, file))) hasLogins = true
      // Windows seals with the user's DPAPI, which a host that can call it opens.
      const canOpenSealed = options.os !== 'win32' || typeof host.unprotectData === 'function'
      if (hasLogins && options.passwordsAvailable) {
        if (canOpenSealed) kinds.push('passwords')
        else limits.passwords = passwordLimit(browser, options.os)
      }
      if (
        options.tabsWritable &&
        (browser === 'arc' ? first && arcSidebar !== null : await hasChromiumSession(host, path))
      )
        kinds.push('tabs')
      if (typeof host.setCookies === 'function' && canOpenSealed) {
        for (const file of CHROMIUM_FILES.cookies)
          if (await isFile(host, joinPath(path, file))) {
            if (appBound) limits.cookies = cookieLimit(browser)
            else kinds.push('cookies')
            break
          }
      }
      const webData = await isFile(host, joinPath(path, CHROMIUM_FILES.addresses))
      if (webData && options.tabsWritable) kinds.push('searchEngines')
      if (options.extensionsInstallable) {
        const texts = await Promise.all(
          CHROMIUM_FILES.preferences.map((f) => readTextOrNull(host, joinPath(path, f)))
        )
        if (chromiumExtensions(...texts).extensions.length > 0) kinds.push('extensions')
      }
      // Addresses live in `Web Data` in the clear (no OSCrypt, no DPAPI), so every OS reads them;
      // the vault they go into is the passwords capability's.
      if (options.passwordsAvailable && webData) kinds.push('addresses')
      if (kinds.length === 0 && Object.keys(limits).length === 0) continue
      const source: ImportSource = {
        id: `${browser}:${path}`,
        browser,
        family: 'chromium',
        browserName: BROWSER_NAMES[browser],
        profileId: profile.dir || BROWSER_NAMES[browser],
        name: profile.name,
        path,
        running,
        kinds,
        limits
      }
      if (profile.email) source.email = profile.email
      sources.push(source)
      first = false
    }
  }
  return sources
}

async function firefoxSources(
  host: ImportHost,
  browser: FirefoxBrowser,
  env: ImportEnvironment,
  options: DiscoveryOptions
): Promise<ImportSource[]> {
  const sources: ImportSource[] = []
  for (const root of firefoxRoots(env, browser)) {
    const ini = await readTextOrNull(host, joinPath(root, 'profiles.ini'))
    if (ini === null) continue
    for (const profile of parseProfilesIni(ini, root)) {
      if (!(await isDir(host, profile.path))) continue
      const places = await isFile(host, joinPath(profile.path, FIREFOX_FILES.places))
      const backups = await isDir(host, joinPath(profile.path, FIREFOX_FILES.backups))
      const kinds: ImportKind[] = []
      if (places || backups) kinds.push('bookmarks')
      if (places && options.historyWritable) kinds.push('history')
      const limits: ImportSource['limits'] = {}
      if (options.passwordsAvailable) {
        // Firefox's own logins: `logins.json` sealed with the master key in `key4.db`. Both must
        // be present (a profile that never saved a password has neither); the CSV route is the
        // way round only when they are missing.
        const hasLogins =
          (await isFile(host, joinPath(profile.path, FIREFOX_FILES.logins))) &&
          (await isFile(host, joinPath(profile.path, FIREFOX_FILES.key)))
        if (hasLogins) kinds.push('passwords')
        else limits.passwords = passwordLimit(browser, options.os)
      }
      if (options.tabsWritable) {
        let session = false
        for (const file of [...FIREFOX_FILES.zenSessions, ...FIREFOX_FILES.sessions])
          if (await isFile(host, joinPath(profile.path, file))) session = true
        if (session) kinds.push('tabs')
      }
      if (
        typeof host.setCookies === 'function' &&
        (await isFile(host, joinPath(profile.path, FIREFOX_FILES.cookies)))
      )
        kinds.push('cookies')
      if (
        options.tabsWritable &&
        (await isFile(host, joinPath(profile.path, FIREFOX_FILES.search)))
      )
        kinds.push('searchEngines')
      if (
        options.extensionsInstallable &&
        (await isDir(host, joinPath(profile.path, 'extensions')))
      )
        limits.extensions = extensionLimit(browser)
      if (kinds.length === 0) continue
      sources.push({
        id: `${browser}:${profile.path}`,
        browser,
        family: 'firefox',
        browserName: BROWSER_NAMES[browser],
        profileId: profile.path.split(/[\\/]/).pop() ?? profile.name,
        name: profile.name,
        path: profile.path,
        running: await isRunning(host, firefoxLockPaths(profile.path, options.os)),
        kinds,
        limits
      })
    }
  }
  return sources
}

async function safariSources(
  host: ImportHost,
  env: ImportEnvironment,
  options: DiscoveryOptions
): Promise<ImportSource[]> {
  const dir = safariDir(env)
  if (!dir || !(await isDir(host, dir))) return []
  const kinds: ImportKind[] = []
  // Without Full Disk Access macOS hides the directory's contents: the files stat as missing.
  // The bookmarks then stay on offer, and the read explains what to grant.
  const bookmarks = await isFile(host, joinPath(dir, SAFARI_FILES.bookmarks))
  const history = await isFile(host, joinPath(dir, SAFARI_FILES.history))
  const listable = (await host.list(dir)).length > 0
  if (bookmarks || !listable) kinds.push('bookmarks')
  if (options.historyWritable && (history || !listable)) kinds.push('history')
  if (kinds.length === 0) return []
  const limits: ImportSource['limits'] = {}
  if (options.passwordsAvailable) limits.passwords = passwordLimit('safari', options.os)
  return [
    {
      id: `safari:${dir}`,
      browser: 'safari',
      family: 'safari',
      browserName: BROWSER_NAMES.safari,
      profileId: 'Safari',
      name: BROWSER_NAMES.safari,
      path: dir,
      running: false,
      kinds,
      limits
    }
  ]
}

/**
 * Every source on this machine in the dialog's order (the Chromium family, the Firefox family,
 * Safari, then the file sources), each with what it can provide right now.
 */
export async function discoverSources(
  host: ImportHost | undefined,
  options: DiscoveryOptions
): Promise<ImportSource[]> {
  const sources: ImportSource[] = []
  if (host) {
    const env: ImportEnvironment = { os: options.os, homeDir: host.homeDir, env: host.env }
    for (const browser of CHROMIUM_BROWSERS)
      sources.push(...(await chromiumSources(host, browser, env, options)))
    for (const browser of FIREFOX_BROWSERS)
      sources.push(...(await firefoxSources(host, browser, env, options)))
    sources.push(...(await safariSources(host, env, options)))
  }
  sources.push(...fileSources(options.passwordsAvailable))
  return sources
}
