/**
 * `zenium --mcp` on Windows, run by the app's own executable as plain Node
 * (`ELECTRON_RUN_AS_NODE=1 zenium.exe out/main/stdioNode.js <userData>`). Electron's main process
 * on Windows never reads the stdin pipe an agent client hands it – the relay saw end-of-input at
 * once and exited – while Node does, as VS Code's `code.cmd` relies on. `index.ts` starts this
 * with the client's pipes inherited and exits with its code. No Electron API here.
 */
import { runStdioShim } from './agent/shim'

const userDataDir = process.argv[2]
if (!userDataDir) {
  process.stderr.write('zenium --mcp: no profile directory given\n')
  process.exit(2)
}
void runStdioShim(userDataDir).then(
  (code) => process.exit(code),
  (error: unknown) => {
    process.stderr.write(`zenium --mcp: ${(error as Error).message}\n`)
    process.exit(1)
  }
)
