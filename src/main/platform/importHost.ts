import { execFile } from 'node:child_process'
import { constants as fsConstants, promises as fs } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { basename, join, resolve, sep } from 'node:path'
import type {
  ImportDatabase,
  ImportedCookie,
  ImportFileKind,
  ImportHost,
  ImportTempCopy
} from '../../core/platform'
import type { ChromiumBrowser } from '../../core/import/locations'

/**
 * The desktop's file access for `core/import` (ID-23): other browsers' profiles read from disk,
 * their SQLite databases copied into a temp directory and opened read-only with `node:sqlite`
 * (the Node bundled with Electron ships it; no native module), and the OS keyring entry Chrome
 * seals its passwords with, asked for through the platform's own command-line tools –
 * `secret-tool` (libsecret) on Linux, `security` (the Keychain) on macOS. On Windows the key is
 * sealed with the user's DPAPI, which Zenium – running as that user – opens through PowerShell's
 * `ProtectedData` (no native module); the blob goes in on stdin, never on a command line.
 */

const TEMP_PREFIX = 'zenium-import-'
/** The Keychain may put a permission dialog in front of the user; give them time to answer it. */
const SECRET_TIMEOUT_MS = 60_000

type Exec = (command: string, args: string[], input?: string) => Promise<string | null>
type CookieWriter = (containerId: string, cookies: readonly ImportedCookie[]) => Promise<number>

export interface ElectronImportHostOptions {
  homeDir?: string
  env?: Readonly<Record<string, string | undefined>>
  tempRoot?: string
  os?: NodeJS.Platform
  exec?: Exec
  /** Writes into a container's cookie jar (the session manager's); absent, cookies are not offered. */
  writeCookies?: CookieWriter
}

interface SqliteModule {
  DatabaseSync: new (
    path: string,
    options: { readOnly: boolean }
  ) => {
    prepare(sql: string): { setReadBigInts(on: boolean): void; all(): unknown[] }
    close(): void
  }
}

/** `node:sqlite` fetched at run time: the bundler leaves the call alone and old Nodes say so. */
function sqliteModule(): SqliteModule {
  const loaded = process.getBuiltinModule?.('node:sqlite') as SqliteModule | undefined
  if (!loaded) throw new Error('This build of Zenium cannot read SQLite databases.')
  return loaded
}

const KEYRING_QUERIES: Record<ChromiumBrowser, string[][]> = {
  chrome: [['application', 'chrome']],
  chromium: [['application', 'chromium']],
  edge: [
    ['application', 'microsoft-edge'],
    ['application', 'edge']
  ],
  brave: [['application', 'brave']],
  vivaldi: [['application', 'vivaldi']],
  opera: [['application', 'opera']],
  arc: [['application', 'arc']]
}

const KEYCHAIN_ITEMS: Record<ChromiumBrowser, { service: string; account: string }> = {
  chrome: { service: 'Chrome Safe Storage', account: 'Chrome' },
  chromium: { service: 'Chromium Safe Storage', account: 'Chromium' },
  edge: { service: 'Microsoft Edge Safe Storage', account: 'Microsoft Edge' },
  brave: { service: 'Brave Safe Storage', account: 'Brave' },
  vivaldi: { service: 'Vivaldi Safe Storage', account: 'Vivaldi' },
  opera: { service: 'Opera Safe Storage', account: 'Opera' },
  arc: { service: 'Arc Safe Storage', account: 'Arc' }
}

/** Reads base64 from stdin, opens it with the current user's DPAPI, writes base64 back. */
const UNPROTECT_SCRIPT =
  'Add-Type -AssemblyName System.Security;' +
  '$b=[Convert]::FromBase64String([Console]::In.ReadToEnd().Trim());' +
  "$o=[Security.Cryptography.ProtectedData]::Unprotect($b,$null,'CurrentUser');" +
  '[Console]::Out.Write([Convert]::ToBase64String($o))'

/**
 * Windows: a running Chrome or Firefox opens its lock file without sharing, so anyone else's
 * open fails with a sharing violation (EBUSY, sometimes reported as EPERM or EACCES). A lock
 * file that opens is one a crashed or killed browser left behind.
 */
export async function lockFileHeld(path: string): Promise<boolean> {
  try {
    const handle = await fs.open(path, 'r+')
    await handle.close()
    return false
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    return code === 'EBUSY' || code === 'EPERM' || code === 'EACCES'
  }
}

export class ElectronImportHost implements ImportHost {
  readonly homeDir: string
  readonly env: Readonly<Record<string, string | undefined>>
  private readonly tempRoot: string
  private readonly os: NodeJS.Platform
  private readonly exec: Exec
  private writeCookies: CookieWriter | null
  readonly unprotectData?: (blob: Uint8Array) => Promise<Uint8Array | null>
  readonly lockHeld?: (path: string) => Promise<boolean>
  /** Set once the cookie writer is known (`connectCookies`); see `ImportHost.setCookies`. */
  setCookies?: (containerId: string, cookies: readonly ImportedCookie[]) => Promise<number>

  constructor(options: ElectronImportHostOptions = {}) {
    this.homeDir = options.homeDir ?? homedir()
    this.env = options.env ?? process.env
    this.tempRoot = options.tempRoot ?? tmpdir()
    this.os = options.os ?? process.platform
    this.exec = options.exec ?? runQuietly
    this.writeCookies = options.writeCookies ?? null
    if (this.writeCookies) this.setCookies = (id, cookies) => this.writeCookies!(id, cookies)
    if (this.os === 'win32') {
      this.unprotectData = (blob) => this.unprotect(blob)
      this.lockHeld = (path) => lockFileHeld(path)
    }
  }

  /** The session manager's cookie writer, given once it exists. */
  connectCookies(writer: CookieWriter): void {
    this.writeCookies = writer
    this.setCookies = (id, cookies) => writer(id, cookies)
  }

  private async unprotect(blob: Uint8Array): Promise<Uint8Array | null> {
    const out = await this.exec(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', UNPROTECT_SCRIPT],
      Buffer.from(blob).toString('base64')
    )
    if (!out) return null
    const bytes = Buffer.from(out.trim(), 'base64')
    return bytes.length ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength) : null
  }

  async stat(path: string): Promise<ImportFileKind> {
    try {
      const info = await fs.lstat(path)
      if (info.isSymbolicLink()) return 'symlink'
      if (info.isDirectory()) return 'dir'
      return 'file'
    } catch {
      // Missing, or hidden behind a permission the process lacks (macOS without Full Disk Access
      // answers EPERM for Safari's files): either way there is nothing to read here.
      return 'missing'
    }
  }

  readText(path: string): Promise<string> {
    return fs.readFile(path, 'utf8')
  }

  async readBytes(path: string): Promise<Uint8Array> {
    const buffer = await fs.readFile(path)
    return new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength)
  }

  async list(dir: string): Promise<string[]> {
    try {
      return (await fs.readdir(dir)).sort()
    } catch {
      return []
    }
  }

  async copyToTemp(paths: string[]): Promise<ImportTempCopy> {
    const dir = await fs.mkdtemp(join(this.tempRoot, TEMP_PREFIX))
    const copies: (string | null)[] = []
    try {
      for (const path of paths) {
        const target = join(dir, basename(path))
        try {
          await fs.copyFile(path, target)
          copies.push(target)
        } catch (error) {
          if (isMissing(error)) {
            copies.push(null)
            continue
          }
          throw error
        }
      }
    } catch (error) {
      // A copy the source browser refused: leave nothing behind, let the core name the browser.
      await this.removeTemp(dir)
      throw error
    }
    return { dir, copies }
  }

  async removeTemp(dir: string): Promise<void> {
    // Only ever remove what `copyToTemp` created.
    const root = resolve(this.tempRoot) + sep
    const target = resolve(dir)
    if (!target.startsWith(root) || !basename(target).startsWith(TEMP_PREFIX)) return
    await fs.rm(target, { recursive: true, force: true })
  }

  async openSqlite(path: string): Promise<ImportDatabase> {
    const { DatabaseSync } = sqliteModule()
    const db = new DatabaseSync(path, { readOnly: true })
    return {
      all: (sql) => {
        const statement = db.prepare(sql)
        // Chrome's WebKit microsecond stamps pass 2^53: integers come back as BigInts, exactly.
        statement.setReadBigInts(true)
        return statement.all() as Record<string, unknown>[]
      },
      close: () => db.close()
    }
  }

  async modifiedAt(path: string): Promise<number | null> {
    try {
      return (await fs.stat(path)).mtimeMs
    } catch {
      return null
    }
  }

  /**
   * Replace a Chromium `Bookmarks` file (Keep in sync's push), and nothing else: any other name
   * is refused. The text goes to a sibling first and is renamed over the file, so the browser
   * never reads half a file; the first write leaves the original beside it as a backup.
   */
  async replaceBookmarksFile(path: string, text: string): Promise<void> {
    if (basename(path) !== 'Bookmarks') throw new Error('Only a Bookmarks file can be written.')
    const backup = `${path}.zenium-backup`
    try {
      await fs.copyFile(path, backup, fsConstants.COPYFILE_EXCL)
    } catch {
      // Already kept (or nothing to keep).
    }
    const temp = `${path}.zenium-tmp`
    await fs.writeFile(temp, text, 'utf8')
    await fs.rename(temp, path)
  }

  async safeStorageSecret(browser: ChromiumBrowser): Promise<string | null> {
    if (this.os === 'linux') {
      for (const attributes of KEYRING_QUERIES[browser]) {
        const secret = await this.exec('secret-tool', ['lookup', ...attributes])
        if (secret) return secret
      }
      return null
    }
    if (this.os === 'darwin') {
      const item = KEYCHAIN_ITEMS[browser]
      return this.exec('security', [
        'find-generic-password',
        '-w',
        '-a',
        item.account,
        '-s',
        item.service
      ])
    }
    return null
  }
}

function isMissing(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code
  return code === 'ENOENT' || code === 'ENOTDIR'
}

/** The trimmed stdout of a command, or null when it is missing, fails or prints nothing. */
function runQuietly(command: string, args: string[], input?: string): Promise<string | null> {
  return new Promise((resolvePromise) => {
    const child = execFile(
      command,
      args,
      { timeout: SECRET_TIMEOUT_MS, maxBuffer: 64 * 1024, windowsHide: true },
      (error, stdout) => {
        const text = error ? '' : String(stdout).replace(/\r?\n$/, '')
        resolvePromise(text ? text : null)
      }
    )
    if (input !== undefined) child.stdin?.end(input)
    else child.stdin?.end()
  })
}
