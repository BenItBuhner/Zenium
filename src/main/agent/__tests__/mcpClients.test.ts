/* eslint-disable @typescript-eslint/no-explicit-any -- parsed settings files are checked by shape */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parse as parseToml } from 'smol-toml'
import { parse as parseJsonc } from 'jsonc-parser'
import { FileStoreIO } from '../../platform/storeIo'
import {
  BACKUP_SUFFIX,
  CLIENTS_MANIFEST,
  CLIENT_SPECS,
  ClientInstaller,
  launchFor,
  type ClientEnv,
  type McpLaunch
} from '../mcpClients'
import { readTable, removeTable, splitKey, tomlString, writeTable } from '../tomlTables'

/**
 * Zenium's MCP server into each coding agent's own settings file, against a temporary home
 * holding settings files shaped like real ones – other servers, comments, the user's own keys –
 * that must come out of an install and a removal exactly as they went in.
 */

const LAUNCH: McpLaunch = { command: '/opt/Zenium/zenium', args: ['--mcp'] }
const WIN_LAUNCH: McpLaunch = {
  command: 'C:\\Users\\Ada "Dev"\\AppData\\Local\\Programs\\Zenium\\Zenium.exe',
  args: ['--mcp']
}

let home: string
let profile: string
let env: ClientEnv

function installer(launch = LAUNCH): ClientInstaller {
  return new ClientInstaller({ env, launch, io: new FileStoreIO(profile) })
}

async function put(rel: string, text: string): Promise<string> {
  const path = join(home, rel)
  await fs.mkdir(join(path, '..'), { recursive: true })
  await fs.writeFile(path, text, 'utf8')
  return path
}

async function read(rel: string): Promise<string> {
  return fs.readFile(join(home, rel), 'utf8')
}

async function exists(rel: string): Promise<boolean> {
  return fs
    .stat(join(home, rel))
    .then(() => true)
    .catch(() => false)
}

function json(text: string): Record<string, any> {
  return parseJsonc(text, [], { allowTrailingComma: true })
}

const CLAUDE_JSON = `{
  "numStartups": 42,
  "theme": "dark",
  "mcpServers": {
    "github": {
      "type": "http",
      "url": "https://api.githubcopilot.com/mcp/"
    }
  },
  "projects": {
    "/home/ada/app": { "allowedTools": [] }
  }
}
`

const CODEX_TOML = `# Ada's Codex settings
model = "gpt-5-codex"
approval_policy = "on-request"

[mcp_servers.context7]
command = "npx"
args = ["-y", "@upstash/context7-mcp"]

[mcp_servers.context7.env]
LOG = "1"

[profiles.fast]
model = "gpt-5-mini"
`

const VSCODE_JSONC = `// My MCP servers
{
\t"servers": {
\t\t// the docs one
\t\t"docs": { "type": "http", "url": "https://example.com/mcp" },
\t},
\t"inputs": []
}
`

const ZED_JSONC = `// Zed settings
{
  "theme": "One Dark", // keep
  "vim_mode": true
}
`

beforeEach(async () => {
  home = await fs.mkdtemp(join(tmpdir(), 'zen-clients-'))
  profile = join(home, '.config', 'zenium', 'zen')
  await fs.mkdir(profile, { recursive: true })
  env = {
    home,
    platform: 'linux',
    appData: join(home, '.config')
  }
})

afterEach(async () => {
  await fs.rm(home, { recursive: true, force: true })
})

describe('launchFor', () => {
  it('names the packaged executable, the AppImage file, or Electron with the app in development', () => {
    expect(
      launchFor({
        execPath: '/opt/Zenium/zenium',
        isPackaged: true,
        appPath: '/x',
        platform: 'darwin'
      })
    ).toEqual(LAUNCH)
    // Linux: no display needed (agents that start servers without DISPLAY).
    expect(
      launchFor({
        execPath: '/opt/Zenium/zenium',
        isPackaged: true,
        appPath: '/x',
        platform: 'linux'
      })
    ).toEqual({ command: '/opt/Zenium/zenium', args: ['--ozone-platform=headless', '--mcp'] })
    expect(
      launchFor({
        execPath: '/tmp/.mount_ZeniuX/zenium',
        isPackaged: true,
        appPath: '/x',
        appImage: '/home/ada/Apps/Zenium.AppImage',
        platform: 'win32'
      })
    ).toEqual({ command: '/home/ada/Apps/Zenium.AppImage', args: ['--mcp'] })
    expect(
      launchFor({
        execPath: '/repo/node_modules/electron/dist/electron',
        isPackaged: false,
        appPath: '/repo',
        platform: 'darwin'
      })
    ).toEqual({ command: '/repo/node_modules/electron/dist/electron', args: ['/repo', '--mcp'] })
    expect(
      launchFor({
        execPath: '/opt/Zenium/zenium',
        isPackaged: true,
        appPath: '/x',
        userDataDir: '/p',
        platform: 'win32'
      })
    ).toEqual({ command: '/opt/Zenium/zenium', args: ['--user-data-dir=/p', '--mcp'] })
  })
})

describe('detection', () => {
  it('finds only the agents whose folders exist, and adds itself only to those', async () => {
    await fs.mkdir(join(home, '.codex'))
    await fs.mkdir(join(home, '.cursor'))
    const status = await installer().install()
    const found = status.clients.filter((c) => c.detected).map((c) => c.id)
    expect(found).toEqual(['codex', 'cursor'])
    expect(status.clients.filter((c) => c.installed).map((c) => c.id)).toEqual(['codex', 'cursor'])
    expect(await exists('.gemini/settings.json')).toBe(false)
    expect(status.error).toBeNull()
    // Rows show paths from ~, never the absolute home.
    for (const c of status.clients) expect(c.file.startsWith('~/')).toBe(true)
  })

  it('lists every agent it knows, each with a distinct id', () => {
    const ids = CLIENT_SPECS.map((s) => s.id)
    expect(new Set(ids).size).toBe(ids.length)
    expect(ids).toEqual(
      expect.arrayContaining([
        'claude',
        'codex',
        'cursor',
        'vscode',
        'copilot',
        'gemini',
        'opencode',
        'windsurf'
      ])
    )
  })
})

describe('every agent: install, idempotent, remove', () => {
  const cases: {
    id: string
    file: string
    before?: string
    entry: (text: string) => unknown
    expected: unknown
  }[] = [
    {
      id: 'claude',
      file: '.claude.json',
      before: CLAUDE_JSON,
      entry: (t) => json(t).mcpServers.zenium,
      expected: { type: 'stdio', command: LAUNCH.command, args: ['--mcp'], env: {} }
    },
    {
      id: 'claude-desktop',
      file: '.config/Claude/claude_desktop_config.json',
      entry: (t) => json(t).mcpServers.zenium,
      expected: { command: LAUNCH.command, args: ['--mcp'] }
    },
    {
      id: 'codex',
      file: '.codex/config.toml',
      before: CODEX_TOML,
      entry: (t) => (parseToml(t) as any).mcp_servers.zenium,
      expected: { command: LAUNCH.command, args: ['--mcp'] }
    },
    {
      id: 'cursor',
      file: '.cursor/mcp.json',
      before: '{\n  "mcpServers": {}\n}\n',
      entry: (t) => json(t).mcpServers.zenium,
      expected: { command: LAUNCH.command, args: ['--mcp'] }
    },
    {
      id: 'vscode',
      file: '.config/Code/User/mcp.json',
      before: VSCODE_JSONC,
      entry: (t) => json(t).servers.zenium,
      expected: { type: 'stdio', command: LAUNCH.command, args: ['--mcp'] }
    },
    {
      id: 'copilot',
      file: '.copilot/mcp-config.json',
      entry: (t) => json(t).mcpServers.zenium,
      expected: { type: 'local', command: LAUNCH.command, args: ['--mcp'], tools: ['*'] }
    },
    {
      id: 'gemini',
      file: '.gemini/settings.json',
      before: '{ "theme": "GitHub", "selectedAuthType": "oauth-personal" }',
      entry: (t) => json(t).mcpServers.zenium,
      expected: { command: LAUNCH.command, args: ['--mcp'] }
    },
    {
      id: 'opencode',
      file: '.config/opencode/opencode.json',
      before:
        '{\n  "$schema": "https://opencode.ai/config.json",\n  "model": "anthropic/claude"\n}\n',
      entry: (t) => json(t).mcp.zenium,
      expected: { type: 'local', command: [LAUNCH.command, '--mcp'], enabled: true }
    },
    {
      id: 'windsurf',
      file: '.codeium/windsurf/mcp_config.json',
      entry: (t) => json(t).mcpServers.zenium,
      expected: { command: LAUNCH.command, args: ['--mcp'] }
    },
    {
      id: 'zed',
      file: '.config/zed/settings.json',
      before: ZED_JSONC,
      entry: (t) => json(t).context_servers.zenium,
      expected: { command: LAUNCH.command, args: ['--mcp'], env: {} }
    },
    {
      id: 'kiro',
      file: '.kiro/settings/mcp.json',
      entry: (t) => json(t).mcpServers.zenium,
      expected: { command: LAUNCH.command, args: ['--mcp'] }
    }
  ]

  for (const c of cases) {
    it(`${c.id}: adds the entry, keeps everything else, and takes it out again`, async () => {
      const spec = CLIENT_SPECS.find((s) => s.id === c.id)!
      for (const p of spec.detect(env).filter((d) => !d.endsWith('.json')))
        await fs.mkdir(p, { recursive: true })
      if (c.before !== undefined) await put(c.file, c.before)

      const first = await installer().install([c.id])
      expect(first.clients.find((x) => x.id === c.id)).toMatchObject({
        installed: true,
        note: null
      })
      const after = await read(c.file)
      expect(c.entry(after)).toEqual(c.expected)
      if (c.before !== undefined) {
        // The rest of the file is untouched: the user's comments and other servers stay.
        for (const line of c.before.split('\n').filter((l) => l.includes('//') || l.includes('#')))
          expect(after).toContain(line.trim())
        expect(await fs.readFile(join(home, c.file + BACKUP_SUFFIX), 'utf8')).toBe(c.before)
      }

      // A second install changes nothing.
      await installer().install([c.id])
      expect(await read(c.file)).toBe(after)

      const removed = await installer().uninstall()
      expect(removed.clients.find((x) => x.id === c.id)?.installed).toBe(false)
      if (c.before !== undefined) expect(await read(c.file)).toBe(c.before)
      else expect(await exists(c.file)).toBe(false)
      expect(await exists(join('.config', 'zenium', 'zen', CLIENTS_MANIFEST))).toBe(false)
    })
  }

  it('keeps the other servers of Claude Code and Codex exactly', async () => {
    await put('.claude.json', CLAUDE_JSON)
    await put('.codex/config.toml', CODEX_TOML)
    await installer().install(['claude', 'codex'])
    const claude = json(await read('.claude.json'))
    expect(claude.numStartups).toBe(42)
    expect(claude.mcpServers.github.url).toBe('https://api.githubcopilot.com/mcp/')
    expect(claude.projects['/home/ada/app']).toEqual({ allowedTools: [] })
    const codex = parseToml(await read('.codex/config.toml')) as any
    expect(codex.model).toBe('gpt-5-codex')
    expect(codex.mcp_servers.context7.env.LOG).toBe('1')
    expect(codex.profiles.fast.model).toBe('gpt-5-mini')
  })
})

describe('what was there before', () => {
  it('replaces an entry the user had made, and puts it back on removal', async () => {
    const mine =
      '{\n  "mcpServers": {\n    "zenium": { "url": "http://127.0.0.1:9000/mcp" }\n  }\n}\n'
    await put('.cursor/mcp.json', mine)
    await installer().install(['cursor'])
    expect(json(await read('.cursor/mcp.json')).mcpServers.zenium.command).toBe(LAUNCH.command)
    await installer().uninstall()
    expect(json(await read('.cursor/mcp.json')).mcpServers.zenium).toEqual({
      url: 'http://127.0.0.1:9000/mcp'
    })
  })

  it('leaves an entry the user changed after the install, and says so', async () => {
    await put('.gemini/settings.json', '{}')
    await installer().install(['gemini'])
    const text = await read('.gemini/settings.json')
    await put('.gemini/settings.json', text.replace('"--mcp"', '"--mcp", "--verbose"'))
    const status = await installer().uninstall()
    expect(status.clients.find((c) => c.id === 'gemini')?.note).toMatch(/changed since Zenium/)
    expect(json(await read('.gemini/settings.json')).mcpServers.zenium.args).toEqual([
      '--mcp',
      '--verbose'
    ])
  })

  it('does not touch a file that is not valid JSON', async () => {
    const broken = '{ "mcpServers": { "a": '
    await put('.cursor/mcp.json', broken)
    const status = await installer().install(['cursor'])
    const row = status.clients.find((c) => c.id === 'cursor')!
    expect(row.installed).toBe(false)
    expect(row.note).toBe(
      'Could not add: ~/.cursor/mcp.json is not valid JSON, so Zenium left it alone'
    )
    expect(status.error).toBe(row.note)
    expect(await read('.cursor/mcp.json')).toBe(broken)
  })

  it('does not add a second Codex definition beside an inline one', async () => {
    const inline = '[mcp_servers]\nzenium = { command = "zenium", args = ["--mcp"] }\n'
    await put('.codex/config.toml', inline)
    const status = await installer().install(['codex'])
    expect(status.clients.find((c) => c.id === 'codex')?.note).toMatch(/another way/)
    expect(await read('.codex/config.toml')).toBe(inline)
  })

  it('keeps the file permissions of a private settings file', async () => {
    if (process.platform === 'win32') return
    const path = await put('.claude.json', CLAUDE_JSON)
    await fs.chmod(path, 0o600)
    await installer().install(['claude'])
    expect((await fs.stat(path)).mode & 0o777).toBe(0o600)
  })
})

describe('updates', () => {
  it('follows a moved executable at the next start, only where the entry is still Zenium’s', async () => {
    await fs.mkdir(join(home, '.cursor'))
    await fs.mkdir(join(home, '.codex'))
    await installer().install()
    const moved: McpLaunch = { command: '/home/ada/Apps/Zenium.AppImage', args: ['--mcp'] }
    // The user pointed Cursor's entry elsewhere meanwhile.
    const cursor = (await read('.cursor/mcp.json')).replace('/opt/Zenium/zenium', '/usr/bin/zenium')
    await put('.cursor/mcp.json', cursor)
    const status = await installer(moved).status({ sync: true })
    expect((parseToml(await read('.codex/config.toml')) as any).mcp_servers.zenium.command).toBe(
      moved.command
    )
    // Cursor's was changed by the user: replaced (the install is the user's ask), with a note.
    expect(status.clients.find((c) => c.id === 'cursor')?.note).toMatch(/Replaced an entry/)
  })

  it('opencode 2: writes under mcp.servers when the file already uses it', async () => {
    await put(
      '.config/opencode/opencode.jsonc',
      '{\n  // v2\n  "mcp": { "servers": { "x": { "type": "remote", "url": "https://x" } } }\n}\n'
    )
    await installer().install(['opencode'])
    const cfg = json(await read('.config/opencode/opencode.jsonc'))
    expect(cfg.mcp.servers.zenium).toEqual({ type: 'local', command: [LAUNCH.command, '--mcp'] })
    expect(cfg.mcp.zenium).toBeUndefined()
  })
})

describe('Windows paths', () => {
  it('escapes backslashes and quotes in TOML and JSON so the agents read the same path', async () => {
    await put('.codex/config.toml', CODEX_TOML.replace(/\n/g, '\r\n'))
    await put('.cursor/mcp.json', '{}')
    await installer(WIN_LAUNCH).install(['codex', 'cursor'])
    const toml = await read('.codex/config.toml')
    expect((parseToml(toml) as any).mcp_servers.zenium.command).toBe(WIN_LAUNCH.command)
    // CRLF files stay CRLF.
    expect(toml.split('\r\n').length).toBe(toml.split('\n').length)
    expect(json(await read('.cursor/mcp.json')).mcpServers.zenium.command).toBe(WIN_LAUNCH.command)
  })
})

describe('tomlTables', () => {
  it('reads, writes and removes only the named table and its sub-tables', () => {
    const text =
      'a = 1\n\n[mcp_servers."zenium"]\ncommand = "x"\n\n[mcp_servers.zenium.env]\nK = "v"\n\n[other]\nb = 2\n'
    expect(readTable(text, 'mcp_servers.zenium')).toBe(
      '[mcp_servers."zenium"]\ncommand = "x"\n\n[mcp_servers.zenium.env]\nK = "v"'
    )
    const written = writeTable(text, 'mcp_servers.zenium', '[mcp_servers.zenium]\ncommand = "y"')
    expect(parseToml(written)).toEqual({
      a: 1,
      mcp_servers: { zenium: { command: 'y' } },
      other: { b: 2 }
    })
    expect(parseToml(removeTable(text, 'mcp_servers.zenium'))).toEqual({ a: 1, other: { b: 2 } })
  })

  it('ignores header-looking lines inside multi-line strings', () => {
    const text = 'note = """\n[mcp_servers.zenium]\n"""\n'
    expect(readTable(text, 'mcp_servers.zenium')).toBeNull()
  })

  it('splits and quotes keys', () => {
    expect(splitKey(`mcp_servers . "zen.ium" . 'x'`)).toEqual(['mcp_servers', 'zen.ium', 'x'])
    expect(tomlString('C:\\a "b"')).toBe('"C:\\\\a \\"b\\""')
  })
})
