/* eslint-disable @typescript-eslint/no-explicit-any -- the agents' settings files are checked by shape */
// The agent-clients check: Settings → AI Agents → Coding agents' installer
// (`src/main/agent/mcpClients.ts`) run against a home folder seeded with settings files shaped
// like real ones, then judged by the agents themselves – the real Claude Code, Codex, Gemini
// CLI, OpenCode and GitHub Copilot CLIs, installed beside this script, are asked to list and
// health-check their MCP servers. Run on Linux and Windows CI (`agent-clients.yml`).
//
//   node --experimental-strip-types --import ./scripts/ts-imports.mjs \
//     .github/smoke/agent-clients-check.mts --home <empty dir> --bin <dir with the CLIs> --out <dir>
//
// The steps, each a line of the verdict:
//   seed        realistic settings files: other servers, comments, CRLF on Windows, a 0600 file
//   install     every seeded agent detected and set up, no note
//   shapes      each file parses and holds the entry in its agent's shape; nothing else changed
//   again       a second install changes no byte
//   remove      every file byte for byte as seeded, files Zenium created gone
//   agents      installed once more: each real CLI lists `zenium` and reports it connected (a
//               stand-in stdio server answers in Zenium's place: `fixtures/stub-mcp-server.mjs`)
//   agents-gone removed once more (the agents have written their own files meanwhile): each
//               real CLI no longer lists `zenium`, and its other server is still there
import { spawnSync } from 'node:child_process'
import { existsSync, promises as fs, readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse as parseJsonc } from 'jsonc-parser'
import { ClientInstaller, clientEnv, type McpLaunch } from '../../src/main/agent/mcpClients.ts'

const here = dirname(fileURLToPath(import.meta.url))
const argv = process.argv.slice(2)
const arg = (name: string, fallback?: string): string => {
  const i = argv.indexOf(`--${name}`)
  if (i >= 0 && argv[i + 1]) return argv[i + 1]
  if (fallback !== undefined) return fallback
  throw new Error(`--${name} is required`)
}
const home = resolve(arg('home'))
const bin = resolve(arg('bin'))
const out = resolve(arg('out', join(home, '..', 'agent-clients-out')))
const win = process.platform === 'win32'
const eol = win ? '\r\n' : '\n'

rmSync(home, { recursive: true, force: true })
mkdirSync(home, { recursive: true })
mkdirSync(out, { recursive: true })

const vars = {
  HOME: home,
  USERPROFILE: home,
  APPDATA: join(home, 'AppData', 'Roaming'),
  LOCALAPPDATA: join(home, 'AppData', 'Local'),
  XDG_CONFIG_HOME: join(home, '.config'),
  XDG_DATA_HOME: join(home, '.local', 'share'),
  XDG_STATE_HOME: join(home, '.local', 'state'),
  XDG_CACHE_HOME: join(home, '.cache'),
  CODEX_HOME: join(home, '.codex'),
  COPILOT_HOME: join(home, '.copilot')
}
const env = clientEnv(home, { ...process.env, ...vars })

// ---------------------------------------------------------------------------
// Seed
// ---------------------------------------------------------------------------

/** A path relative to the home with forward slashes, whatever the OS. */
const norm = (p: string): string => p.split('\\').join('/')
const crlf = (text: string): string => text.replace(/\r?\n/g, eol)
const seeds: Record<string, string> = {
  '.claude.json': crlf(`{
  "numStartups": 42,
  "theme": "dark",
  "hasCompletedOnboarding": true,
  "mcpServers": {
    "other": {
      "type": "stdio",
      "command": "node",
      "args": ["--version"],
      "env": {}
    }
  },
  "projects": {}
}
`),
  '.codex/config.toml': crlf(`# my Codex settings
model = "gpt-5-codex"

[mcp_servers.other]
command = "node"
args = ["--version"]

[profiles.fast]
model = "gpt-5-mini"
`),
  // Gemini CLI turns MCP servers off in folders the user has not trusted; the agents run in
  // the home folder, trusted as a user would.
  '.gemini/trustedFolders.json': crlf(`{
  "${home.replace(/\\/g, '\\\\')}": "TRUST_FOLDER"
}
`),
  '.gemini/settings.json': crlf(`{
  "security": { "auth": { "selectedType": "gemini-api-key" } }
}
`),
  '.config/opencode/opencode.json': crlf(`{
  "$schema": "https://opencode.ai/config.json",
  "autoupdate": false
}
`),
  '.cursor/mcp.json': crlf(`{
  "mcpServers": {}
}
`),
  [join('AppData', 'Roaming', 'Code', 'User', 'mcp.json')]: crlf(`// VS Code MCP servers
{
\t"servers": {
\t\t// docs
\t\t"docs": { "type": "http", "url": "https://example.com/mcp" },
\t},
\t"inputs": []
}
`),
  [join('.config', 'Code', 'User', 'mcp.json')]: crlf(`{
\t"servers": {}
}
`)
}
// Folders that make an agent "installed" without a file of its own yet.
const dirsOnly = [
  '.copilot/logs',
  '.codeium/windsurf',
  '.kiro',
  win ? join('AppData', 'Roaming', 'Zed') : '.config/zed',
  win ? join('AppData', 'Roaming', 'Claude') : '.config/Claude'
]
// VS Code's user folder is per OS: keep only this OS's seed.
const vscodeSeed = win
  ? join('AppData', 'Roaming', 'Code', 'User', 'mcp.json')
  : join('.config', 'Code', 'User', 'mcp.json')
for (const [rel, text] of Object.entries(seeds)) {
  if (rel.includes(join('Code', 'User')) && rel !== vscodeSeed) {
    delete seeds[rel]
    continue
  }
  const path = join(home, rel)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text, 'utf8')
}
for (const d of dirsOnly) mkdirSync(join(home, d), { recursive: true })
if (!win) await fs.chmod(join(home, '.claude.json'), 0o600)

// ---------------------------------------------------------------------------
// The installer, with the stand-in server as its launch command
// ---------------------------------------------------------------------------

const stub = join(here, 'fixtures', 'stub-mcp-server.mjs')
const launch: McpLaunch = { command: process.execPath, args: [stub, '--mcp'] }
const profile = join(home, '.zenium-profile')
mkdirSync(profile, { recursive: true })
const io = {
  readSync: (n: string) =>
    existsSync(join(profile, n)) ? readFileSync(join(profile, n), 'utf8') : null,
  write: async (n: string, t: string) => writeFileSync(join(profile, n), t, 'utf8'),
  writeSync: (n: string, t: string) => writeFileSync(join(profile, n), t, 'utf8'),
  remove: async (n: string) => rmSync(join(profile, n), { force: true })
}
const installer = new ClientInstaller({ env, launch, io })

interface Step {
  step: string
  ok: boolean
  detail: string
}
const steps: Step[] = []
const check = (step: string, ok: boolean, detail: string): void => {
  steps.push({ step, ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${step.padEnd(28)} ${detail}`)
}

const snapshot = async (): Promise<Map<string, string>> => {
  const files = new Map<string, string>()
  const walk = async (dir: string): Promise<void> => {
    for (const e of await fs.readdir(dir, { withFileTypes: true })) {
      const p = join(dir, e.name)
      if (e.isDirectory()) {
        if (
          ['.zenium-profile', 'node_modules', '.cache', '.local', 'tmp', 'log', 'logs'].includes(
            e.name
          )
        )
          continue
        await walk(p)
      } else if (/\.(json|jsonc|toml)$/.test(e.name))
        files.set(norm(p.slice(home.length + 1)), await fs.readFile(p, 'utf8'))
    }
  }
  await walk(home)
  return files
}

check(
  'seed',
  true,
  `${Object.keys(seeds).length} files, ${dirsOnly.length} empty agent folders, ${win ? 'CRLF' : 'LF'}`
)

const installed = await installer.install()
const found = installed.clients.filter((c) => c.detected)
const notes = installed.clients.filter((c) => c.note).map((c) => `${c.id}: ${c.note}`)
check(
  'install',
  found.length >= 10 &&
    found.every((c) => c.installed) &&
    notes.length === 0 &&
    installed.error === null,
  `${found.filter((c) => c.installed).length}/${found.length} set up: ${found.map((c) => c.id).join(', ')}${notes.length ? ` · ${notes.join('; ')}` : ''}`
)
writeFileSync(join(out, 'status-after-install.json'), JSON.stringify(installed, null, 2))

// ---------------------------------------------------------------------------
// Shapes
// ---------------------------------------------------------------------------

const after = await snapshot()
const rel = (...p: string[]): string => join(...p)
const jsonAt = (file: string): Record<string, any> =>
  parseJsonc(after.get(norm(file)) ?? 'null', [], { allowTrailingComma: true })
const shapes: [string, string, (v: any) => unknown][] = [
  [
    'claude',
    rel('.claude.json'),
    (v) =>
      v.mcpServers?.zenium?.command === launch.command &&
      v.mcpServers?.other &&
      v.numStartups === 42
  ],
  ['cursor', rel('.cursor', 'mcp.json'), (v) => v.mcpServers?.zenium?.args?.[0] === stub],
  [
    'vscode',
    vscodeSeed,
    (v) => v.servers?.zenium?.type === 'stdio' && (win ? v.servers?.docs : true)
  ],
  ['copilot', rel('.copilot', 'mcp-config.json'), (v) => v.mcpServers?.zenium?.type === 'local'],
  ['gemini', rel('.gemini', 'settings.json'), (v) => v.mcpServers?.zenium && v.security?.auth],
  [
    'opencode',
    rel('.config', 'opencode', 'opencode.json'),
    (v) => v.mcp?.zenium?.command?.[0] === launch.command && v.autoupdate === false
  ],
  ['windsurf', rel('.codeium', 'windsurf', 'mcp_config.json'), (v) => v.mcpServers?.zenium],
  ['kiro', rel('.kiro', 'settings', 'mcp.json'), (v) => v.mcpServers?.zenium],
  [
    'zed',
    win
      ? rel('AppData', 'Roaming', 'Zed', 'settings.json')
      : rel('.config', 'zed', 'settings.json'),
    (v) => v.context_servers?.zenium
  ],
  [
    'claude-desktop',
    win
      ? rel('AppData', 'Roaming', 'Claude', 'claude_desktop_config.json')
      : rel('.config', 'Claude', 'claude_desktop_config.json'),
    (v) => v.mcpServers?.zenium
  ]
]
for (const [id, file, ok] of shapes) {
  let good = false
  try {
    good = !!ok(jsonAt(file))
  } catch {
    good = false
  }
  check(`shapes: ${id}`, good, file.split('\\').join('/'))
}
const codexText = after.get('.codex/config.toml') ?? ''
check(
  'shapes: codex',
  codexText.includes('[mcp_servers.zenium]') &&
    codexText.includes('[mcp_servers.other]') &&
    codexText.includes('# my Codex settings') &&
    (!win || !/[^\r]\n/.test(codexText)),
  '.codex/config.toml keeps its comment, other server and line ends'
)
if (!win)
  check(
    'shapes: permissions',
    ((await fs.stat(join(home, '.claude.json'))).mode & 0o777) === 0o600,
    '~/.claude.json stays 0600'
  )
check(
  'backups',
  existsSync(join(home, '.claude.json.zenium-backup')) &&
    readFileSync(join(home, '.claude.json.zenium-backup'), 'utf8') === seeds['.claude.json'],
  '~/.claude.json.zenium-backup holds the file as it was'
)

// ---------------------------------------------------------------------------
// Again, then remove
// ---------------------------------------------------------------------------

await installer.install()
const again = await snapshot()
const changed = [...again].filter(([f, t]) => after.get(f) !== t).map(([f]) => f)
check(
  'again',
  changed.length === 0,
  changed.length ? `changed: ${changed.join(', ')}` : 'no byte changed'
)

const removed = await installer.uninstall()
const left = await snapshot()
const differs = Object.entries(seeds)
  .filter(([f, t]) => left.get(norm(f)) !== t)
  .map(([f]) => f)
const seeded = new Set(Object.keys(seeds).map(norm))
const extra = [...left.keys()].filter((f) => !seeded.has(f) && !f.endsWith('.zenium-backup'))
check(
  'remove',
  differs.length === 0 && extra.length === 0 && removed.clients.every((c) => !c.installed),
  differs.length || extra.length
    ? `differs: ${differs.join(', ')} · left: ${extra.join(', ')}`
    : 'every seeded file byte for byte as it was; created files gone'
)

// ---------------------------------------------------------------------------
// The real agents
// ---------------------------------------------------------------------------

const cliEnv = { ...process.env, ...vars, NO_COLOR: '1', CI: '1', DISABLE_AUTOUPDATER: '1' }
function run(cli: string, args: string[]): { code: number | null; text: string } {
  const exe = join(bin, win ? `${cli}.cmd` : cli)
  const r = spawnSync(exe, args, {
    env: cliEnv,
    cwd: home,
    encoding: 'utf8',
    timeout: 120_000,
    shell: win
  })
  const text = `${r.stdout ?? ''}${r.stderr ?? ''}`.replace(
    new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, 'g'),
    ''
  )
  return { code: r.status, text }
}
const agents: { id: string; args: string[]; connected: RegExp }[] = [
  { id: 'claude', args: ['mcp', 'get', 'zenium'], connected: /Connected/i },
  { id: 'codex', args: ['mcp', 'get', 'zenium'], connected: /zenium[\s\S]*stdio|command:\s*\S+/i },
  { id: 'gemini', args: ['mcp', 'list'], connected: /zenium[^\n]*Connected/i },
  { id: 'opencode', args: ['mcp', 'list'], connected: /zenium[^\n]*connected/i },
  { id: 'copilot', args: ['mcp', 'get', 'zenium'], connected: /zenium/i }
]
const transcripts: string[] = []
await installer.install()
for (const a of agents) {
  const r = run(a.id, a.args)
  transcripts.push(`$ ${a.id} ${a.args.join(' ')}\n${r.text}`)
  check(
    `agents: ${a.id}`,
    /zenium/i.test(r.text) && a.connected.test(r.text),
    r.text
      .trim()
      .split(/\r?\n/)
      .filter((l) => /zenium|connect|status|command/i.test(l))
      .slice(0, 3)
      .join(' | ') || `exit ${r.code}`
  )
}
await installer.uninstall()
for (const a of agents) {
  const r = run(a.id, a.args[1] === 'get' ? ['mcp', 'list'] : a.args)
  transcripts.push(`$ ${a.id} mcp list (after removal)\n${r.text}`)
  const others = a.id === 'claude' || a.id === 'codex' ? /\bother\b/.test(r.text) : true
  check(
    `agents-gone: ${a.id}`,
    !/\bzenium\b/i.test(r.text) && others,
    r.text
      .trim()
      .split(/\r?\n/)
      .filter((l) => l.trim())
      .slice(0, 2)
      .join(' | ') || `exit ${r.code}`
  )
}

writeFileSync(join(out, 'transcripts.txt'), transcripts.join('\n\n'))
writeFileSync(
  join(out, 'verdict.json'),
  JSON.stringify({ platform: process.platform, steps }, null, 2)
)
const failed = steps.filter((s) => !s.ok)
console.log(`\n${steps.length - failed.length}/${steps.length} passed on ${process.platform}`)
if (process.env.GITHUB_STEP_SUMMARY) {
  const rows = steps.map(
    (s) => `| ${s.ok ? '✅' : '❌'} | ${s.step} | ${s.detail.replace(/\|/g, '/')} |`
  )
  await fs.appendFile(
    process.env.GITHUB_STEP_SUMMARY,
    `### Agent clients on ${process.platform}\n\n| | step | detail |\n|---|---|---|\n${rows.join('\n')}\n`
  )
}
process.exit(failed.length ? 1 : 0)
