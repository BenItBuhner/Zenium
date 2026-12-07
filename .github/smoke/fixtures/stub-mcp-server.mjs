// A stand-in for `zenium --mcp` in the agent-clients check: the smallest stdio MCP server
// (newline-delimited JSON-RPC) that answers initialize, tools/list and ping, so each real agent
// CLI's health check can report the entry Zenium wrote as connected. It ignores its arguments.
import { createInterface } from 'node:readline'

const send = (message) => process.stdout.write(JSON.stringify(message) + '\n')
createInterface({ input: process.stdin }).on('line', (line) => {
  let msg
  try {
    msg = JSON.parse(line)
  } catch {
    return
  }
  if (msg.id === undefined || msg.id === null) return
  switch (msg.method) {
    case 'initialize':
      send({
        jsonrpc: '2.0',
        id: msg.id,
        result: {
          protocolVersion: msg.params?.protocolVersion ?? '2025-06-18',
          capabilities: { tools: {} },
          serverInfo: { name: 'zenium', version: 'check' }
        }
      })
      break
    case 'tools/list':
      send({
        jsonrpc: '2.0',
        id: msg.id,
        result: {
          tools: [
            {
              name: 'zen_status',
              description: 'Who you are and what you hold.',
              inputSchema: { type: 'object', properties: {} }
            }
          ]
        }
      })
      break
    case 'ping':
      send({ jsonrpc: '2.0', id: msg.id, result: {} })
      break
    default:
      send({ jsonrpc: '2.0', id: msg.id, result: {} })
  }
})
