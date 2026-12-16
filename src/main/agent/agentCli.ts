import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readEndpoint, StdioRelay, type RelayEndpoint, type RelayState } from './shim'

/**
 * `zenium --agent …`: the browser's agent tools as one shell command per call, for agents that
 * have a shell but no MCP client (or a user trying a tool by hand). Each run is a short process,
 * so the MCP session it opens is saved beside the profile (`zen/agent-cli/<session>.json`) and the
 * next run carries on under it: the agent keeps its name, groups, tabs and snapshot refs between
 * calls. A session the browser lost (restart, idle expiry) is renewed by the relay as for
 * `zenium --mcp`, the durable session moving over with the token.
 *
 *   zenium --agent tools                              list the tools
 *   zenium --agent zen_session action=start name="PR 741 review"
 *   zenium --agent browser_navigate '{"tabId":"tab_…","url":"https://example.com"}'
 *
 * Arguments are one JSON object, or `key=value` pairs whose values are read as JSON when they
 * parse (numbers, true/false, arrays) and as text otherwise. `--session=<name>` (or the
 * ZENIUM_AGENT_SESSION variable) keeps separate agents apart on one machine.
 */

export type AgentCommand =
  | { kind: 'help' }
  | { kind: 'tools'; session: string }
  | { kind: 'call'; session: string; tool: string; args: Record<string, unknown> }
  | { kind: 'error'; message: string }

export const AGENT_CLI_HELP = `Usage: zenium --agent <tool> [json | key=value ...]
       zenium --agent tools

Drives the running Zenium through its agent tools (Settings > AI Agents must be on).
Start with: zenium --agent zen_session action=start name="<what you are doing>"
Then e.g.:  zenium --agent browser_tabs action=new url=https://example.com
            zenium --agent browser_snapshot tabId=tab_...
Options:    --session=<name>  a separate session (default: ZENIUM_AGENT_SESSION or "default")`

/** Read the arguments that follow `--agent`. Pure. */
export function parseAgentArgs(
  argv: readonly string[],
  env: Record<string, string | undefined> = {}
): AgentCommand {
  const at = argv.indexOf('--agent')
  const rest = at >= 0 ? argv.slice(at + 1) : [...argv]
  let session = env.ZENIUM_AGENT_SESSION?.trim() || 'default'
  const words: string[] = []
  for (const word of rest) {
    if (word.startsWith('--session=')) session = word.slice('--session='.length).trim() || session
    else if (word === '--help') words.push('help')
    // Electron and Chromium switches (`--user-data-dir=…`, `--no-sandbox`) are the app's, not the tool's.
    else if (word.startsWith('--')) continue
    else words.push(word)
  }
  if (!/^[\w.-]{1,64}$/.test(session))
    return {
      kind: 'error',
      message: `--session must be letters, digits, ".", "-" or "_" (got ${JSON.stringify(session)})`
    }
  const [tool, ...params] = words
  if (!tool || tool === 'help' || tool === '--help' || tool === '-h') return { kind: 'help' }
  if (tool === 'tools' || tool === 'list') return { kind: 'tools', session }
  if (!/^[a-z][a-z0-9_]*$/i.test(tool))
    return {
      kind: 'error',
      message: `${JSON.stringify(tool)} is not a tool name. zenium --agent tools lists them.`
    }
  if (params.length === 1 && params[0].trim().startsWith('{')) {
    try {
      const parsed = JSON.parse(params[0]) as unknown
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed))
        return { kind: 'call', session, tool, args: parsed as Record<string, unknown> }
    } catch (error) {
      return {
        kind: 'error',
        message: `The arguments are not valid JSON: ${(error as Error).message}`
      }
    }
  }
  const args: Record<string, unknown> = {}
  for (const param of params) {
    const eq = param.indexOf('=')
    if (eq <= 0)
      return {
        kind: 'error',
        message: `Expected key=value or one JSON object, got ${JSON.stringify(param)}.`
      }
    const key = param.slice(0, eq)
    const raw = param.slice(eq + 1)
    args[key] = readValue(raw)
  }
  return { kind: 'call', session, tool, args }
}

/** `5` → 5, `true` → true, `["a"]` → ["a"], `hello` → "hello"; a quoted JSON string stays text. */
function readValue(raw: string): unknown {
  const t = raw.trim()
  if (/^(-?\d+(\.\d+)?|true|false|null|\[.*\]|\{.*\}|".*")$/s.test(t)) {
    try {
      return JSON.parse(t)
    } catch {
      /* not JSON after all */
    }
  }
  return raw
}

interface ToolResult {
  content?: Array<{
    type?: string
    text?: string
    data?: string
    mimeType?: string
    resource?: { text?: string; uri?: string }
  }>
  isError?: boolean
}

/**
 * Turn a `tools/call` response into what the shell shows: text as it is, an image saved to a file
 * whose path is printed (`saveImage`), exit code 1 for an error result or an RPC error.
 */
export function formatCallResult(
  response: unknown,
  saveImage: (data: string, mimeType: string) => string
): { out: string; code: number } {
  const msg = response as { result?: ToolResult; error?: { message?: string } } | null
  if (!msg || typeof msg !== 'object') return { out: 'Zenium gave no answer.', code: 1 }
  if (msg.error) return { out: `Error: ${msg.error.message ?? JSON.stringify(msg.error)}`, code: 1 }
  const result = msg.result ?? {}
  const lines: string[] = []
  for (const part of result.content ?? []) {
    if (part.type === 'text' && typeof part.text === 'string') lines.push(part.text)
    else if (part.type === 'image' && typeof part.data === 'string')
      lines.push(`Image saved: ${saveImage(part.data, part.mimeType ?? 'image/png')}`)
    else if (part.type === 'resource' && part.resource)
      lines.push(part.resource.text ?? part.resource.uri ?? '')
  }
  return { out: lines.join('\n'), code: result.isError ? 1 : 0 }
}

/** `tools/list` as one line per tool: its name and the first sentence of its description. */
export function formatToolList(response: unknown): { out: string; code: number } {
  const msg = response as {
    result?: { tools?: Array<{ name: string; description?: string }> }
    error?: { message?: string }
  }
  if (msg?.error) return { out: `Error: ${msg.error.message ?? ''}`, code: 1 }
  const tools = msg?.result?.tools ?? []
  const width = Math.max(0, ...tools.map((t) => t.name.length))
  const out = tools.map((t) => {
    const first = (t.description ?? '')
      .split(/(?<=\.)\s/)[0]
      .replace(/\s+/g, ' ')
      .trim()
    return `${t.name.padEnd(width)}  ${first}`
  })
  return { out: out.join('\n'), code: 0 }
}

export interface AgentCliIo {
  readEndpoint: () => RelayEndpoint | null
  loadState: (session: string) => RelayState | null
  saveState: (session: string, state: RelayState) => void
  out: (text: string) => void
  err: (text: string) => void
  saveImage: (data: string, mimeType: string) => string
  fetch?: typeof fetch
  version: string
}

/** One `zenium --agent` run. Returns the process's exit code. */
export async function runAgentCommand(cmd: AgentCommand, io: AgentCliIo): Promise<number> {
  if (cmd.kind === 'help') {
    io.out(AGENT_CLI_HELP)
    return 0
  }
  if (cmd.kind === 'error') {
    io.err(cmd.message)
    return 2
  }
  if (!io.readEndpoint()) {
    io.err(
      'Zenium is not running with its agent server on. Open Zenium and turn on Settings > AI Agents.'
    )
    return 3
  }
  const answers = new Map<unknown, unknown>()
  const relay = new StdioRelay({
    readEndpoint: io.readEndpoint,
    write: (message) => {
      const id = (message as { id?: unknown } | null)?.id
      answers.set(id, message)
    },
    log: (line) => io.err(`zenium --agent: ${line}`),
    fetch: io.fetch,
    restore: io.loadState(cmd.session)
  })
  if (!relay.session) {
    await relay.handleLine(
      JSON.stringify({
        jsonrpc: '2.0',
        id: 'init',
        method: 'initialize',
        params: {
          protocolVersion: '2025-06-18',
          capabilities: {},
          clientInfo: { name: 'zenium-cli', version: io.version }
        }
      })
    )
    const init = answers.get('init') as { error?: { message?: string } } | undefined
    if (!init || init.error || !relay.session) {
      io.err(`Could not connect to Zenium: ${init?.error?.message ?? 'no answer'}`)
      return 1
    }
    await relay.handleLine(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }))
  }
  const request =
    cmd.kind === 'tools'
      ? { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }
      : {
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name: cmd.tool, arguments: cmd.args }
        }
  await relay.handleLine(JSON.stringify(request))
  const state = relay.state()
  if (state) io.saveState(cmd.session, state)
  const response = answers.get(1)
  const shown =
    cmd.kind === 'tools' ? formatToolList(response) : formatCallResult(response, io.saveImage)
  if (shown.out) (shown.code === 0 ? io.out : io.err)(shown.out)
  return shown.code
}

/** The real files and streams behind `runAgentCommand`. */
export async function runAgentCli(
  userDataDir: string,
  argv: readonly string[],
  version: string
): Promise<number> {
  const dir = join(userDataDir, 'zen', 'agent-cli')
  const file = (session: string): string => join(dir, `${session}.json`)
  return runAgentCommand(parseAgentArgs(argv, process.env), {
    readEndpoint: () => readEndpoint(userDataDir),
    loadState: (session) => {
      try {
        return JSON.parse(readFileSync(file(session), 'utf8')) as RelayState
      } catch {
        return null
      }
    },
    saveState: (session, state) => {
      try {
        mkdirSync(dir, { recursive: true })
        writeFileSync(file(session), JSON.stringify(state), { mode: 0o600 })
      } catch {
        /* the next call opens a new connection and resumes by name */
      }
    },
    out: (text) => process.stdout.write(text.endsWith('\n') ? text : text + '\n'),
    err: (text) => process.stderr.write(text.endsWith('\n') ? text : text + '\n'),
    saveImage: (data, mimeType) => {
      const ext = mimeType.includes('jpeg') ? 'jpg' : 'png'
      const path = join(tmpdir(), `zenium-${Date.now()}.${ext}`)
      writeFileSync(path, Buffer.from(data, 'base64'))
      return path
    },
    version
  })
}
