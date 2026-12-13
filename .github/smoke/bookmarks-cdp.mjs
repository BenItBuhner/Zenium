// Opens a real Chrome or Edge on a copy of its profile (remote debugging refuses the default
// profile folder), checks the bookmarks Zenium wrote are loaded – through `chrome.bookmarks` on
// the browser's own bookmarks page – adds one of its own, closes the browser cleanly and copies
// the browser's Bookmarks file back over the real profile's.
//
//   node bookmarks-cdp.mjs <browser.exe> "<User Data dir>" <expected url> <url to add>
import { spawn } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const [exe, userData, expected, toAdd] = process.argv.slice(2)
const copy = mkdtempSync(join(tmpdir(), 'zenium-cdp-'))
copyFileSync(join(userData, 'Local State'), join(copy, 'Local State'))
mkdirSync(join(copy, 'Default'), { recursive: true })
copyFileSync(join(userData, 'Default', 'Bookmarks'), join(copy, 'Default', 'Bookmarks'))
const port = 9300 + Math.floor(Math.random() * 300)
const child = spawn(
  exe,
  [
    `--user-data-dir=${copy}`,
    `--remote-debugging-port=${port}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--headless=new',
    'about:blank'
  ],
  { stdio: 'ignore' }
)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let version
for (let i = 0; i < 60 && !version; i++) {
  await sleep(500)
  version = await fetch(`http://127.0.0.1:${port}/json/version`)
    .then((r) => r.json())
    .catch(() => null)
}
if (!version) throw new Error('the browser did not open its debugging port')
console.log(version.Browser)

let seq = 0
function session(wsUrl) {
  const ws = new WebSocket(wsUrl)
  const pending = new Map()
  ws.onmessage = (e) => {
    const msg = JSON.parse(e.data)
    if (msg.id && pending.has(msg.id)) {
      pending.get(msg.id)(msg)
      pending.delete(msg.id)
    }
  }
  const ready = new Promise((r) => (ws.onopen = r))
  return {
    ready,
    send: (method, params = {}) =>
      new Promise((resolve) => {
        const id = ++seq
        pending.set(id, resolve)
        ws.send(JSON.stringify({ id, method, params }))
      }),
    close: () => ws.close()
  }
}

const page = await fetch(`http://127.0.0.1:${port}/json/new?chrome://bookmarks/`, {
  method: 'PUT'
}).then((r) => r.json())
const s = session(page.webSocketDebuggerUrl)
await s.ready
await sleep(3000)
const evaluate = async (expression) => {
  const out = await s.send('Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true
  })
  if (out.result?.exceptionDetails) throw new Error(JSON.stringify(out.result.exceptionDetails))
  return out.result?.result?.value
}
const tree = await evaluate(
  `new Promise((res) => chrome.bookmarks.getTree((t) => res(JSON.stringify(t))))`
)
if (!tree || !tree.includes(expected)) {
  console.log(tree)
  throw new Error(`the browser did not load ${expected}`)
}
console.log(`loaded: ${expected}`)
await evaluate(
  `new Promise((res) => chrome.bookmarks.create({ parentId: '1', title: 'From the browser', url: ${JSON.stringify(toAdd)} }, (n) => res(n.id)))`
)
console.log(`added: ${toAdd}`)
await sleep(3000) // the bookmark model writes its file after a short delay
s.close()
const browserWs = session(version.webSocketDebuggerUrl)
await browserWs.ready
void browserWs.send('Browser.close')
await new Promise((r) => {
  child.on('exit', r)
  setTimeout(r, 20000)
})
const written = readFileSync(join(copy, 'Default', 'Bookmarks'), 'utf8')
if (!written.includes(toAdd) || !written.includes(expected))
  throw new Error('the browser did not write both bookmarks back')
copyFileSync(join(copy, 'Default', 'Bookmarks'), join(userData, 'Default', 'Bookmarks'))
rmSync(copy, { recursive: true, force: true })
console.log('ok')
process.exit(0)
