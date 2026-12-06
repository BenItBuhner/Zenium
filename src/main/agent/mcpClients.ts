import { promises as fs } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { findNodeAtLocation, getNodeValue, parseTree } from 'jsonc-parser'
import { JsonSyntaxError, existingDepth, find, parse, removeAt, setAt } from './jsonEdit'
import type { AgentClientState, AgentClientsStatus } from '../../shared/types'
import type { AgentClientsHost, StoreIO } from '../../core/platform'
import { displayPath } from './displayPath'
import { definedInline, readTable, removeTable, tomlString, writeTable } from './tomlTables'

/**
 * Zenium's MCP server in every coding agent's own settings file, from one button (Settings →
 * AI Agents → Coding agents). Each agent keeps its MCP servers in a file of its own and a shape
 * of its own; this module knows where each one is and how to add, update and take out the one
 * entry named `zenium` without touching anything else in the file:
 *
 * - JSON files (most of them, some with comments) are edited in place with `jsonc-parser`'s
 *   `modify`: only the `zenium` entry's text changes, the user's comments, order and indentation
 *   stay. A file that does not parse is left alone and the row says so.
 * - Codex's TOML is edited the same way by table (`tomlTables.ts`).
 * - Before a file that exists is changed, its current text is copied beside it as
 *   `<file>.zenium-backup` (the state just before Zenium's latest change).
 * - Writes are atomic (a temp file renamed into place) and keep the file's permissions.
 * - The manifest (`zen/agent-clients.json`) remembers, per agent, exactly what Zenium wrote and
 *   what was there before. Removing takes the entry out only while it is still what Zenium
 *   wrote – an entry the user changed is theirs and stays – and puts back what was there
 *   before, if anything was. A file Zenium created is deleted again once it holds nothing else.
 *
 * Every entry launches the browser's own executable with `--mcp` (the stdio relay in
 * `shim.ts`), so no secret is copied into another app's settings: the relay reads the port and
 * the token from the profile each time, and a new port or token needs no change here. When the
 * executable moves (an AppImage moved, an update to another folder), the next start rewrites
 * every entry that is still Zenium's.
 */

/** The entry's name in every agent's settings. */
export const SERVER_NAME = 'zenium'
/** The manifest's document name under the profile's `zen/` directory. */
export const CLIENTS_MANIFEST = 'agent-clients.json'
/** The copy of a file as it was before Zenium's latest change, beside it. */
export const BACKUP_SUFFIX = '.zenium-backup'

/** The command an agent runs to reach this browser. */
export interface McpLaunch {
  command: string
  args: string[]
}

/**
 * The command that starts this browser's stdio relay (`zenium --mcp`), as an absolute path so
 * an agent finds it whatever its PATH: the AppImage file rather than its mount (which moves
 * every run), the packaged executable, or in development Electron with the app's folder. A
 * profile chosen with `--user-data-dir` is passed on, so the relay reaches this browser.
 */
export function launchFor(options: {
  execPath: string
  isPackaged: boolean
  appPath: string
  appImage?: string
  userDataDir?: string | null
  platform?: NodeJS.Platform
}): McpLaunch {
  const args: string[] = []
  let command = options.execPath
  if (options.appImage) command = options.appImage
  else if (!options.isPackaged) args.push(options.appPath)
  // The relay opens no window, but Chromium on Linux still wants a display at startup and exits
  // without one – and Gemini CLI and OpenCode start servers without DISPLAY, as does any SSH
  // session. The switch must be on the command line: the main script runs too late to add it.
  if ((options.platform ?? process.platform) === 'linux') args.push('--ozone-platform=headless')
  if (options.userDataDir) args.push(`--user-data-dir=${options.userDataDir}`)
  args.push('--mcp')
  return { command, args }
}

/** Where the per-user folders are on this machine. */
export interface ClientEnv {
  home: string
  platform: NodeJS.Platform
  /** Windows `%APPDATA%`, macOS `~/Library/Application Support`, else `$XDG_CONFIG_HOME` or `~/.config`. */
  appData: string
  /** `$CODEX_HOME`, `$COPILOT_HOME` when set. */
  codexHome?: string
  copilotHome?: string
}

export function clientEnv(home = homedir(), env: NodeJS.ProcessEnv = process.env): ClientEnv {
  const platform = process.platform
  const appData =
    platform === 'win32'
      ? (env.APPDATA ?? join(home, 'AppData', 'Roaming'))
      : platform === 'darwin'
        ? join(home, 'Library', 'Application Support')
        : (env.XDG_CONFIG_HOME ?? join(home, '.config'))
  return {
    home,
    platform,
    appData,
    codexHome: env.CODEX_HOME || undefined,
    copilotHome: env.COPILOT_HOME || undefined
  }
}

type JsonPath = (string | number)[]

/** How one agent's file holds the entry. */
export interface ClientSpec {
  id: string
  label: string
  format: 'json' | 'toml'
  /** The settings file; may look at the disk (OpenCode's `.jsonc` or `.json`). */
  file(env: ClientEnv): Promise<string>
  /** The agent is on this machine when any of these exists. */
  detect(env: ClientEnv): string[]
  /** Where the entry goes in the file, given its current text (OpenCode's two shapes). */
  path(text: string): JsonPath
  /** The entry for `launch`, in this agent's shape. */
  entry(launch: McpLaunch, text: string): unknown
}

const mcpServers = (): JsonPath => ['mcpServers', SERVER_NAME]
const plain = (l: McpLaunch): unknown => ({ command: l.command, args: l.args })

async function firstExisting(paths: string[]): Promise<string> {
  for (const p of paths) if (await exists(p)) return p
  return paths[0]
}

/** OpenCode 2 groups servers under `mcp.servers`; 1's shape (`mcp.<name>`) is read by both. */
function openCodeV2(text: string): boolean {
  const tree = parseTree(text)
  const node = tree && findNodeAtLocation(tree, ['mcp', 'servers'])
  return node?.type === 'object'
}

/**
 * Researched 2026-12-06 from each tool's own documentation: the user-level MCP file and its
 * shape. Detection is the tool's own config folder, so an agent installed but never run yet is
 * still offered.
 */
export const CLIENT_SPECS: readonly ClientSpec[] = [
  {
    id: 'claude',
    label: 'Claude Code',
    format: 'json',
    file: async (e) => join(e.home, '.claude.json'),
    detect: (e) => [join(e.home, '.claude.json'), join(e.home, '.claude')],
    path: mcpServers,
    entry: (l) => ({ type: 'stdio', command: l.command, args: l.args, env: {} })
  },
  {
    id: 'claude-desktop',
    label: 'Claude Desktop',
    format: 'json',
    file: async (e) => join(e.appData, 'Claude', 'claude_desktop_config.json'),
    detect: (e) => [join(e.appData, 'Claude')],
    path: mcpServers,
    entry: plain
  },
  {
    id: 'codex',
    label: 'Codex',
    format: 'toml',
    file: async (e) => join(e.codexHome ?? join(e.home, '.codex'), 'config.toml'),
    detect: (e) => [e.codexHome ?? join(e.home, '.codex')],
    path: () => ['mcp_servers', SERVER_NAME],
    entry: plain
  },
  {
    id: 'cursor',
    label: 'Cursor',
    format: 'json',
    file: async (e) => join(e.home, '.cursor', 'mcp.json'),
    detect: (e) => [join(e.home, '.cursor')],
    path: mcpServers,
    entry: plain
  },
  {
    id: 'vscode',
    label: 'VS Code',
    format: 'json',
    file: async (e) => join(e.appData, 'Code', 'User', 'mcp.json'),
    detect: (e) => [join(e.appData, 'Code')],
    path: () => ['servers', SERVER_NAME],
    entry: (l) => ({ type: 'stdio', command: l.command, args: l.args })
  },
  {
    id: 'vscode-insiders',
    label: 'VS Code Insiders',
    format: 'json',
    file: async (e) => join(e.appData, 'Code - Insiders', 'User', 'mcp.json'),
    detect: (e) => [join(e.appData, 'Code - Insiders')],
    path: () => ['servers', SERVER_NAME],
    entry: (l) => ({ type: 'stdio', command: l.command, args: l.args })
  },
  {
    id: 'copilot',
    label: 'GitHub Copilot CLI',
    format: 'json',
    file: async (e) => join(e.copilotHome ?? join(e.home, '.copilot'), 'mcp-config.json'),
    // Not the folder alone: Zenium's own skill copy for VS Code lives in ~/.copilot/skills.
    detect: (e) =>
      ['config.json', 'mcp-config.json', 'logs', 'session-state'].map((f) =>
        join(e.copilotHome ?? join(e.home, '.copilot'), f)
      ),
    path: mcpServers,
    entry: (l) => ({ type: 'local', command: l.command, args: l.args, tools: ['*'] })
  },
  {
    id: 'gemini',
    label: 'Gemini CLI',
    format: 'json',
    file: async (e) => join(e.home, '.gemini', 'settings.json'),
    detect: (e) => [join(e.home, '.gemini')],
    path: mcpServers,
    entry: plain
  },
  {
    id: 'opencode',
    label: 'OpenCode',
    format: 'json',
    // OpenCode uses ~/.config/opencode on every OS.
    file: (e) =>
      firstExisting(
        ['opencode.jsonc', 'opencode.json', 'config.json'].map((f) =>
          join(e.home, '.config', 'opencode', f)
        )
      ),
    detect: (e) => [join(e.home, '.config', 'opencode')],
    path: (text) => (openCodeV2(text) ? ['mcp', 'servers', SERVER_NAME] : ['mcp', SERVER_NAME]),
    entry: (l, text) =>
      openCodeV2(text)
        ? { type: 'local', command: [l.command, ...l.args] }
        : { type: 'local', command: [l.command, ...l.args], enabled: true }
  },
  {
    id: 'windsurf',
    label: 'Windsurf',
    format: 'json',
    file: async (e) => join(e.home, '.codeium', 'windsurf', 'mcp_config.json'),
    detect: (e) => [join(e.home, '.codeium', 'windsurf')],
    path: mcpServers,
    entry: plain
  },
  {
    id: 'zed',
    label: 'Zed',
    format: 'json',
    file: async (e) =>
      e.platform === 'win32'
        ? join(e.appData, 'Zed', 'settings.json')
        : join(e.home, '.config', 'zed', 'settings.json'),
    detect: (e) => [
      e.platform === 'win32' ? join(e.appData, 'Zed') : join(e.home, '.config', 'zed')
    ],
    path: () => ['context_servers', SERVER_NAME],
    entry: (l) => ({ command: l.command, args: l.args, env: {} })
  },
  {
    id: 'kiro',
    label: 'Kiro',
    format: 'json',
    file: async (e) => join(e.home, '.kiro', 'settings', 'mcp.json'),
    detect: (e) => [join(e.home, '.kiro')],
    path: mcpServers,
    entry: plain
  }
]

interface ManifestEntry {
  client: string
  file: string
  /** Where the entry went (JSON path; Codex's table as two parts). */
  path: JsonPath
  /** What Zenium wrote, canonical: `JSON.stringify` of the value, or the TOML table's text. */
  wrote: string
  /** What was at that place before, in the same form; null when nothing was. */
  previous: string | null
  /** The file did not exist before Zenium wrote it. */
  created: boolean
  /** How many of the entry's parent keys were there before; deeper ones Zenium created. */
  depth?: number
}

export interface ClientsManifest {
  launch: McpLaunch | null
  installed: ManifestEntry[]
}

export interface ClientInstallerOptions {
  env?: ClientEnv
  /** The command agents run to reach this browser (`zenium --mcp`, as an absolute path). */
  launch: McpLaunch
  io: StoreIO
  specs?: readonly ClientSpec[]
}

/** Why a file could not be changed, in the words a row carries. */
function reason(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code
  switch (code) {
    case 'EACCES':
    case 'EPERM':
      return 'no permission to write'
    case 'EROFS':
      return 'the disk is read-only at'
    case 'ENOSPC':
      return 'the disk is full at'
    case 'EBUSY':
      return 'another program has open'
    default:
      return typeof code === 'string'
        ? `it could not be written (${code}):`
        : 'it could not be written:'
  }
}

class NotParsable extends Error {
  readonly kind: 'JSON' | 'TOML'
  constructor(kind: 'JSON' | 'TOML') {
    super(kind)
    this.kind = kind
  }
}

class Conflict extends Error {}

/** A JSON value in canonical text, for comparing what is in a file with what Zenium wrote. */
function canon(value: unknown): string {
  return JSON.stringify(sortKeys(value))
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys)
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const k of Object.keys(value).sort())
      out[k] = sortKeys((value as Record<string, unknown>)[k])
    return out
  }
  return value
}

/** One file's text, read and edited by the spec's format. */
interface Doc {
  /** The entry as it stands, canonical; null when there is none. */
  current(path: JsonPath): string | null
  /** How many keys of the path's parents exist already (the rest are created by `set`). */
  depth(path: JsonPath): number
  set(path: JsonPath, value: unknown): void
  /** Put back a canonical value read earlier by `current`. */
  restore(path: JsonPath, canonical: string): void
  /** Take the entry out, and the parents deeper than `keepDepth` it leaves empty. */
  remove(path: JsonPath, keepDepth: number): void
  /** Nothing is left but empty objects. */
  empty(): boolean
  text: string
}

function jsonDoc(text: string): Doc {
  const source = text.trim() === '' ? '{}\n' : text
  try {
    parse(source)
  } catch (error) {
    if (error instanceof JsonSyntaxError) throw new NotParsable('JSON')
    throw error
  }
  const doc: Doc = {
    text: source,
    current(path) {
      const node = find(doc.text, path.map(String))
      return node ? canon(getNodeValue(node)) : null
    },
    depth(path) {
      return existingDepth(doc.text, path.map(String))
    },
    set(path, value) {
      doc.text = setAt(doc.text, path.map(String), value)
    },
    restore(path, canonical) {
      doc.set(path, JSON.parse(canonical))
    },
    remove(path, keepDepth) {
      doc.text = removeAt(doc.text, path.map(String), keepDepth)
    },
    empty() {
      const onlyEmpty = (v: unknown): boolean =>
        !!v &&
        typeof v === 'object' &&
        !Array.isArray(v) &&
        Object.values(v as Record<string, unknown>).every(onlyEmpty)
      return onlyEmpty(getNodeValue(parse(doc.text)))
    }
  }
  return doc
}

/** Codex's `config.toml`: the entry is the `[mcp_servers.zenium]` table, by its text. */
function tomlDoc(text: string): Doc {
  const table = (path: JsonPath): string => path.join('.')
  const doc: Doc = {
    text,
    current(path) {
      return readTable(doc.text, table(path))
    },
    depth(path) {
      return path.length
    },
    set(path, value) {
      if (definedInline(doc.text, table(path))) throw new Conflict()
      doc.text = writeTable(doc.text, table(path), renderToml(table(path), value as McpLaunch))
    },
    restore(path, canonical) {
      doc.text = writeTable(doc.text, table(path), canonical)
    },
    remove(path) {
      doc.text = removeTable(doc.text, table(path))
    },
    empty() {
      return doc.text.split(/\r?\n/).every((l) => l.trim() === '' || l.trim().startsWith('#'))
    }
  }
  return doc
}

function renderToml(table: string, launch: McpLaunch): string {
  return [
    `[${table}]`,
    `command = ${tomlString(launch.command)}`,
    `args = [${launch.args.map(tomlString).join(', ')}]`
  ].join('\n')
}

/**
 * The installer behind Settings → AI Agents → Coding agents. Every operation settles with the
 * whole status; a failure lands in that agent's `note` and the first one in `error`, never
 * thrown (the startup refresh runs unattended).
 */
export class ClientInstaller implements AgentClientsHost {
  private readonly env: ClientEnv
  private launch: McpLaunch
  private readonly io: StoreIO
  private readonly specs: readonly ClientSpec[]
  private chain: Promise<unknown> = Promise.resolve()

  constructor(options: ClientInstallerOptions) {
    this.env = options.env ?? clientEnv()
    this.launch = options.launch
    this.io = options.io
    this.specs = options.specs ?? CLIENT_SPECS
  }

  /** The command the entries launch, as this process would write it now. */
  launchCommand(): McpLaunch {
    return this.launch
  }

  status(options: { sync?: boolean } = {}): Promise<AgentClientsStatus> {
    return this.serial(async () => {
      const manifest = await this.readManifest()
      if (
        !options.sync ||
        !manifest.installed.length ||
        canon(manifest.launch) === canon(this.launch)
      )
        return this.describe(manifest)
      // The executable moved: every entry still Zenium's follows it.
      const notes = new Map<string, string>()
      for (const entry of manifest.installed) {
        const spec = this.specs.find((s) => s.id === entry.client)
        if (!spec) continue
        try {
          await this.put(spec, manifest, notes)
        } catch (error) {
          notes.set(spec.id, this.failure('update', spec, entry.file, error))
        }
      }
      manifest.launch = this.launch
      return this.finish(manifest, notes)
    })
  }

  install(ids?: readonly string[]): Promise<AgentClientsStatus> {
    return this.serial(async () => {
      const manifest = await this.readManifest()
      const notes = new Map<string, string>()
      for (const spec of await this.chosen(ids)) {
        const file = await spec.file(this.env)
        try {
          await this.put(spec, manifest, notes)
        } catch (error) {
          notes.set(spec.id, this.failure('add', spec, file, error))
        }
      }
      manifest.launch = this.launch
      return this.finish(manifest, notes)
    })
  }

  uninstall(ids?: readonly string[]): Promise<AgentClientsStatus> {
    return this.serial(async () => {
      const manifest = await this.readManifest()
      const notes = new Map<string, string>()
      const wanted = ids && ids.length ? new Set(ids) : null
      const keep: ManifestEntry[] = []
      for (const entry of manifest.installed) {
        const spec = this.specs.find((s) => s.id === entry.client)
        if (!spec || (wanted && !wanted.has(entry.client))) {
          keep.push(entry)
          continue
        }
        try {
          const left = await this.take(spec, entry)
          if (left) notes.set(spec.id, left)
        } catch (error) {
          notes.set(spec.id, this.failure('remove', spec, entry.file, error))
          keep.push(entry)
        }
      }
      manifest.installed = keep
      return this.finish(manifest, notes)
    })
  }

  // ---------------------------------------------------------------------------

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.chain.then(fn, fn)
    this.chain = next.catch(() => undefined)
    return next
  }

  private shown(file: string): string {
    return displayPath(this.env.home, file)
  }

  private failure(
    operation: 'add' | 'update' | 'remove',
    _spec: ClientSpec,
    file: string,
    error: unknown
  ): string {
    if (error instanceof NotParsable)
      return `Could not ${operation}: ${this.shown(file)} is not valid ${error.kind}, so Zenium left it alone`
    if (error instanceof Conflict)
      return `Could not ${operation}: ${this.shown(file)} already defines a "${SERVER_NAME}" server another way, so Zenium left it alone`
    return `Could not ${operation}: ${reason(error)} ${this.shown(file)}`
  }

  private async chosen(ids?: readonly string[]): Promise<ClientSpec[]> {
    if (ids && ids.length) return this.specs.filter((s) => ids.includes(s.id))
    const out: ClientSpec[] = []
    for (const spec of this.specs) if (await this.detected(spec)) out.push(spec)
    return out
  }

  private async detected(spec: ClientSpec): Promise<boolean> {
    for (const p of spec.detect(this.env)) if (await exists(p)) return true
    return false
  }

  private parse(spec: ClientSpec, text: string): Doc {
    return spec.format === 'toml' ? tomlDoc(text) : jsonDoc(text)
  }

  /**
   * Add or update the entry in `spec`'s file and record it. An entry already there that Zenium
   * did not write (or that the user changed since) is replaced, its old value kept in the
   * manifest so removing puts it back – and in the backup beside the file.
   */
  private async put(
    spec: ClientSpec,
    manifest: ClientsManifest,
    notes: Map<string, string>
  ): Promise<void> {
    const file = await spec.file(this.env)
    const before = await readText(file)
    const doc = this.parse(spec, before ?? '')
    const at = manifest.installed.findIndex((e) => e.client === spec.id)
    const old = at >= 0 ? manifest.installed[at] : null
    const path = old && old.file === file ? old.path : spec.path(doc.text)
    const current = doc.current(path)
    const value = spec.entry(this.launch, doc.text)
    const depth = current === null ? doc.depth(path) : path.length
    doc.set(path, value)
    const wrote = doc.current(path)
    if (wrote === null) throw new Error('the entry did not take')
    const ours = old !== null && old.file === file && current === old.wrote
    if (old && old.file === file && current !== null && current !== old.wrote)
      notes.set(spec.id, 'Replaced an entry you had changed; the old one is in the backup file')
    const entry: ManifestEntry = {
      client: spec.id,
      file,
      path,
      wrote,
      previous: ours ? old.previous : current,
      created: ours ? old.created : before === null,
      depth: ours ? (old.depth ?? path.length) : depth
    }
    if (doc.text !== (before ?? '')) await writeFileSafely(file, doc.text, before)
    if (at >= 0) manifest.installed[at] = entry
    else manifest.installed.push(entry)
  }

  /** Take Zenium's entry out of the file; resolves with a note when it was left in place. */
  private async take(spec: ClientSpec, entry: ManifestEntry): Promise<string | null> {
    const before = await readText(entry.file)
    if (before === null) return null
    const doc = this.parse(spec, before)
    const current = doc.current(entry.path)
    if (current === null) return null
    if (current !== entry.wrote) return 'Left in place: the entry was changed since Zenium added it'
    if (entry.previous !== null) doc.restore(entry.path, entry.previous)
    else doc.remove(entry.path, entry.depth ?? entry.path.length)
    if (entry.created && entry.previous === null && doc.empty()) {
      await fs.rm(entry.file, { force: true })
      await fs.rm(entry.file + BACKUP_SUFFIX, { force: true })
      return null
    }
    if (doc.text !== before) await writeFileSafely(entry.file, doc.text, before)
    return null
  }

  private async finish(
    manifest: ClientsManifest,
    notes: Map<string, string>
  ): Promise<AgentClientsStatus> {
    let error: string | null = null
    try {
      await this.writeManifest(manifest)
    } catch (e) {
      const code = (e as { code?: unknown } | null)?.code
      error = `Zenium could not save its record in its profile folder${typeof code === 'string' ? ` (${code})` : ''}`
    }
    return this.describe(manifest, notes, error)
  }

  private async describe(
    manifest: ClientsManifest,
    notes: Map<string, string> = new Map(),
    error: string | null = null
  ): Promise<AgentClientsStatus> {
    const clients: AgentClientState[] = []
    for (const spec of this.specs) {
      const entry = manifest.installed.find((e) => e.client === spec.id)
      const file = entry?.file ?? (await spec.file(this.env))
      let installed = false
      let note = notes.get(spec.id) ?? null
      if (entry) {
        try {
          const text = await readText(file)
          const current = text === null ? null : this.parse(spec, text).current(entry.path)
          installed = current !== null
          if (!note && current !== null && current !== entry.wrote)
            note = 'The entry was changed since Zenium added it'
        } catch {
          note ??= `${this.shown(file)} is not valid ${spec.format === 'toml' ? 'TOML' : 'JSON'} any more`
        }
      }
      clients.push({
        id: spec.id,
        label: spec.label,
        file: this.shown(file),
        detected: await this.detected(spec),
        installed,
        note
      })
    }
    const firstFailure = clients.find((c) => c.note?.startsWith('Could not '))?.note ?? null
    return { clients, error: error ?? firstFailure }
  }

  private async readManifest(): Promise<ClientsManifest> {
    try {
      const raw = this.io.read
        ? await this.io.read(CLIENTS_MANIFEST)
        : this.io.readSync(CLIENTS_MANIFEST)
      if (!raw) return { launch: null, installed: [] }
      const parsed = JSON.parse(raw) as Partial<ClientsManifest>
      const installed = Array.isArray(parsed.installed)
        ? parsed.installed.filter(
            (e): e is ManifestEntry =>
              typeof e === 'object' &&
              e !== null &&
              typeof e.client === 'string' &&
              typeof e.file === 'string' &&
              Array.isArray(e.path) &&
              typeof e.wrote === 'string'
          )
        : []
      const launch =
        parsed.launch && typeof parsed.launch.command === 'string' ? parsed.launch : null
      return { launch, installed }
    } catch {
      return { launch: null, installed: [] }
    }
  }

  private async writeManifest(manifest: ClientsManifest): Promise<void> {
    if (!manifest.installed.length && this.io.remove) {
      await this.io.remove(CLIENTS_MANIFEST)
      return
    }
    await this.io.write(CLIENTS_MANIFEST, JSON.stringify(manifest, null, 2))
  }
}

async function exists(path: string): Promise<boolean> {
  try {
    await fs.stat(path)
    return true
  } catch {
    return false
  }
}

async function readText(path: string): Promise<string | null> {
  try {
    return await fs.readFile(path, 'utf8')
  } catch (error) {
    if ((error as { code?: unknown }).code === 'ENOENT') return null
    throw error
  }
}

/**
 * Write `text` to `file`: the old text (when there was one) copied to the backup first, then a
 * temp file with the old file's permissions renamed into place, so the agent never reads half a
 * file. Windows refuses a rename over a file another program holds open; then the file is
 * written in place.
 */
async function writeFileSafely(file: string, text: string, before: string | null): Promise<void> {
  await fs.mkdir(dirname(file), { recursive: true })
  let mode: number | undefined
  if (before !== null) {
    await fs.writeFile(file + BACKUP_SUFFIX, before, 'utf8')
    mode = (await fs.stat(file)).mode & 0o777
  }
  const tmp = `${file}.${process.pid}.zenium.tmp`
  await fs.writeFile(tmp, text, { encoding: 'utf8', mode: mode ?? 0o600 })
  if (mode !== undefined) await fs.chmod(tmp, mode).catch(() => undefined)
  try {
    await fs.rename(tmp, file)
  } catch (error) {
    await fs.rm(tmp, { force: true })
    const code = (error as { code?: unknown }).code
    if (code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES') throw error
    await fs.writeFile(file, text, 'utf8')
  }
}
