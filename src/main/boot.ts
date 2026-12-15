/**
 * The main process's entry: it turns on Node's compile cache, then loads the bundle
 * (`index.js`). V8 then reads the bundle's compiled code from disk instead of parsing and
 * compiling its 4 MB of source on every launch, and Node skips sniffing whether the bundle is
 * CommonJS or an ES module (a `.js` file loaded by Electron's ES module loader is parsed once
 * just to tell). Together about a tenth off the time from launch to the first page painted.
 * The cache lives in the OS's temp folder: shared by every profile, rebuilt on its own when the
 * bundle or Electron changes, and nothing is lost when the OS clears it.
 */
import { createRequire, enableCompileCache, flushCompileCache } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

try {
  enableCompileCache?.(join(tmpdir(), 'zenium-code-cache'))
} catch {
  // A read-only or missing temp folder: start without the cache.
}

createRequire(__filename)('./index.js')

// Node writes new cache entries when the process exits normally, and Electron's quit does not
// always get there; write them once the launch has settled instead.
setTimeout(() => {
  try {
    flushCompileCache?.()
  } catch {
    // Nothing to keep this time.
  }
}, 15_000).unref()
