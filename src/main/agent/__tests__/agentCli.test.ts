import { describe, expect, it } from 'vitest'
import {
  formatCallResult,
  formatToolList,
  parseAgentArgs,
  runAgentCommand,
  type AgentCliIo
} from '../agentCli'
import type { RelayState } from '../shim'

/**
 * `zenium --agent`: one process per tool call. What matters is that consecutive calls stay one
 * agent – the session is saved and reused, not re-opened – and that a session the browser lost
 * is renewed with the resume header so the agent's durable session carries over.
 */

describe('parseAgentArgs', () => {
  it('reads key=value pairs, JSON values and plain text', () => {
    expect(
      parseAgentArgs([
        '--agent',
        'browser_tabs',
        'action=new',
        'url=https://a.test/?q=1',
        'background=true',
        'index=2'
      ])
    ).toEqual({
      kind: 'call',
      session: 'default',
      tool: 'browser_tabs',
      args: { action: 'new', url: 'https://a.test/?q=1', background: true, index: 2 }
    })
    expect(
      parseAgentArgs(['--agent', 'zen_session', 'action=start', 'name=PR 741 review'])
    ).toMatchObject({
      args: { action: 'start', name: 'PR 741 review' }
    })
    expect(parseAgentArgs(['--agent', 'browser_select_option', 'values=["DE"]'])).toMatchObject({
      args: { values: ['DE'] }
    })
  })

  it('takes one JSON object as the arguments', () => {
    expect(
      parseAgentArgs(['--agent', 'browser_click', '{"tabId":"tab_1","target":"e3"}'])
    ).toMatchObject({
      tool: 'browser_click',
      args: { tabId: 'tab_1', target: 'e3' }
    })
    expect(parseAgentArgs(['--agent', 'browser_click', '{oops'])).toMatchObject({ kind: 'error' })
  })

  it('picks the session from --session or the environment, and skips the profile switch', () => {
    expect(
      parseAgentArgs(['--agent', '--session=grok', '--no-sandbox', 'tools', '--user-data-dir=/x'])
    ).toEqual({
      kind: 'tools',
      session: 'grok'
    })
    expect(parseAgentArgs(['--agent', 'tools'], { ZENIUM_AGENT_SESSION: 'claude' })).toEqual({
      kind: 'tools',
      session: 'claude'
    })
    expect(parseAgentArgs(['--agent', '--session=../x', 'tools'])).toMatchObject({ kind: 'error' })
  })

  it('answers help, and refuses what is not a tool or a pair', () => {
    expect(parseAgentArgs(['--agent'])).toEqual({ kind: 'help' })
    expect(parseAgentArgs(['--agent', '--help'])).toEqual({ kind: 'help' })
    expect(parseAgentArgs(['--agent', 'https://x.test'])).toMatchObject({ kind: 'error' })
    expect(parseAgentArgs(['--agent', 'zen_status', 'oops'])).toMatchObject({ kind: 'error' })
  })
})

describe('formatting', () => {
  it('prints text, saves images and fails on an error result', () => {
    const saved: string[] = []
    const r = formatCallResult(
      {
        jsonrpc: '2.0',
        id: 1,
        result: {
          content: [
            { type: 'text', text: 'Screenshot (viewport)' },
            { type: 'image', data: 'AAAA', mimeType: 'image/png' }
          ]
        }
      },
      (data) => {
        saved.push(data)
        return '/tmp/shot.png'
      }
    )
    expect(r).toEqual({ out: 'Screenshot (viewport)\nImage saved: /tmp/shot.png', code: 0 })
    expect(saved).toEqual(['AAAA'])
    expect(
      formatCallResult(
        { result: { content: [{ type: 'text', text: 'no' }], isError: true } },
        () => ''
      ).code
    ).toBe(1)
    expect(formatCallResult({ error: { message: 'Unknown tool' } }, () => '')).toEqual({
      out: 'Error: Unknown tool',
      code: 1
    })
  })

  it('lists each tool with the first sentence of its description', () => {
    const r = formatToolList({
      result: {
        tools: [
          { name: 'zen_status', description: 'Who you are. More here.' },
          { name: 'b', description: '' }
        ]
      }
    })
    expect(r.out.split('\n')).toEqual(['zen_status  Who you are.', 'b'.padEnd(10) + '  '])
  })
})

/** The browser's Streamable HTTP server, as far as the CLI sees it. */
class FakeBrowser {
  sessions = new Map<string, string | null>()
  calls: Array<{ method: string; session?: string; resume?: string; tool?: string }> = []
  private n = 0
  endpoint = { url: 'http://127.0.0.1:41000/mcp', token: 'tok' }

  fetch: typeof fetch = async (_input, init) => {
    const headers = init?.headers as Record<string, string>
    const body = init?.body
      ? (JSON.parse(String(init.body)) as {
          id?: unknown
          method: string
          params?: { name?: string }
        })
      : null
    const sid = headers['mcp-session-id']
    this.calls.push({
      method: init?.method === 'DELETE' ? 'DELETE' : (body?.method ?? ''),
      session: sid,
      resume: headers['mcp-resume-session'],
      tool: body?.params?.name
    })
    if (headers.authorization !== 'Bearer tok') return json(403, {})
    if (body?.method === 'initialize') {
      const id = `s${++this.n}`
      this.sessions.set(id, headers['mcp-resume-session'] ?? null)
      return json(
        200,
        { jsonrpc: '2.0', id: body.id, result: { protocolVersion: '2025-06-18' } },
        { 'mcp-session-id': id }
      )
    }
    if (!sid || !this.sessions.has(sid))
      return json(404, {
        jsonrpc: '2.0',
        id: body?.id ?? null,
        error: { code: -32600, message: 'Unknown session' }
      })
    if (body?.method?.startsWith('notifications/')) return new Response(null, { status: 202 })
    if (body?.method === 'tools/list')
      return json(200, {
        jsonrpc: '2.0',
        id: body.id,
        result: { tools: [{ name: 'zen_status', description: 'Status.' }] }
      })
    return json(200, {
      jsonrpc: '2.0',
      id: body?.id,
      result: { content: [{ type: 'text', text: `${body?.params?.name} via ${sid}` }] }
    })
  }
}

function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers }
  })
}

function harness(
  browser: FakeBrowser,
  running = true
): { io: AgentCliIo; out: string[]; err: string[]; store: Map<string, RelayState> } {
  const out: string[] = []
  const err: string[] = []
  const store = new Map<string, RelayState>()
  return {
    out,
    err,
    store,
    io: {
      readEndpoint: () => (running ? browser.endpoint : null),
      loadState: (s) => {
        const v = store.get(s)
        return v ? (JSON.parse(JSON.stringify(v)) as RelayState) : null
      },
      saveState: (s, state) => store.set(s, state),
      out: (t) => out.push(t),
      err: (t) => err.push(t),
      saveImage: () => '/tmp/x.png',
      fetch: browser.fetch,
      version: '0.0.0'
    }
  }
}

describe('runAgentCommand', () => {
  it('keeps one session across calls and never deletes it', async () => {
    const browser = new FakeBrowser()
    const h = harness(browser)
    expect(await runAgentCommand(parseAgentArgs(['--agent', 'zen_status']), h.io)).toBe(0)
    expect(
      await runAgentCommand(parseAgentArgs(['--agent', 'browser_tabs', 'action=list']), h.io)
    ).toBe(0)
    expect(h.out).toEqual(['zen_status via s1', 'browser_tabs via s1'])
    expect(browser.calls.filter((c) => c.method === 'initialize')).toHaveLength(1)
    expect(browser.calls.some((c) => c.method === 'DELETE')).toBe(false)
  })

  it('renews a session the browser lost, naming the lost one', async () => {
    const browser = new FakeBrowser()
    const h = harness(browser)
    await runAgentCommand(parseAgentArgs(['--agent', 'zen_status']), h.io)
    browser.sessions.clear() // the browser restarted
    expect(await runAgentCommand(parseAgentArgs(['--agent', 'zen_status']), h.io)).toBe(0)
    expect(h.out.at(-1)).toBe('zen_status via s2')
    expect(browser.sessions.get('s2')).toBe('s1')
    expect(h.store.get('default')?.sessionId).toBe('s2')
  })

  it('keeps separate sessions apart', async () => {
    const browser = new FakeBrowser()
    const h = harness(browser)
    await runAgentCommand(parseAgentArgs(['--agent', '--session=a', 'zen_status']), h.io)
    await runAgentCommand(parseAgentArgs(['--agent', '--session=b', 'zen_status']), h.io)
    expect(h.out).toEqual(['zen_status via s1', 'zen_status via s2'])
  })

  it('lists tools, and says plainly when the browser is not running', async () => {
    const browser = new FakeBrowser()
    const h = harness(browser)
    expect(await runAgentCommand(parseAgentArgs(['--agent', 'tools']), h.io)).toBe(0)
    expect(h.out).toEqual(['zen_status  Status.'])
    const down = harness(browser, false)
    expect(await runAgentCommand(parseAgentArgs(['--agent', 'zen_status']), down.io)).toBe(3)
    expect(down.err[0]).toMatch(/Settings > AI Agents/)
  })
})
