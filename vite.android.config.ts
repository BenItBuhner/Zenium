import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs'
import { resolve } from 'path'
import { transformSync } from 'esbuild'
import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { inlineScriptPlugin } from './scripts/inline-script'
import { licencesPlugin } from './scripts/licences'
import { pdfViewerAssetMime } from './src/shared/pdfPage'
import { isPreviewPdfVariant, PREVIEW_PDF_SLOW_MS, previewPdf } from './src/android/previewPdf'

/** Where the preview host's `view.loadHtml` documents are kept and served (see `src/android/preview.ts`). */
const PREVIEW_PAGE_ROUTE = '/__zen/page/'
/** Documents kept; the oldest goes when a new one arrives. */
const PREVIEW_PAGE_LIMIT = 32
/**
 * Where the preview host has the PDF viewer's files and its sample documents served from
 * (`preview.ts` points a viewer page's URLs here in place of the viewer's origin, which only
 * the Kotlin host answers).
 */
const PREVIEW_PDF_ROUTE = '/__zen/pdf/'

/**
 * `PUT /__zen/page/<id>` keeps a document the preview host was handed for a tab's frame and
 * `GET /__zen/page/<id>` serves it, so the frame shows it as a document of its own, the way the
 * WebView's `loadDataWithBaseURL` does. As `srcdoc` the document would inherit the chrome's
 * Content Security Policy (`script-src 'self'`), which blocks the inline script and handlers a
 * zen:// page runs; a document the dev server serves carries no policy, like the WebView's.
 */
function previewPages(): Plugin {
  const pages = new Map<string, string>()
  return {
    name: 'zen-preview-pages',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use(PREVIEW_PAGE_ROUTE, (req, res, next) => {
        // Mounted: `req.url` is what follows the route.
        const id = req.url?.slice(1) ?? ''
        if (!/^\d+$/.test(id)) return next()
        if (req.method === 'PUT') {
          const chunks: Buffer[] = []
          req.on('data', (chunk: Buffer) => chunks.push(chunk))
          req.on('end', () => {
            pages.set(id, Buffer.concat(chunks).toString('utf8'))
            for (const key of pages.keys()) {
              if (pages.size <= PREVIEW_PAGE_LIMIT) break
              pages.delete(key)
            }
            res.statusCode = 204
            res.end()
          })
          return
        }
        const html = req.method === 'GET' ? pages.get(id) : undefined
        if (html === undefined) return next()
        res.setHeader('content-type', 'text/html; charset=utf-8')
        res.setHeader('cache-control', 'no-store')
        res.end(html)
      })
    }
  }
}

/**
 * The PDF viewer under the preview host: `GET /__zen/pdf/viewer/pdf.worker.mjs` is pdf.js's
 * worker straight from the package (the desktop browser needs none of the polyfills the build
 * writes ahead of it), `GET /__zen/pdf/viewer/<cmaps|standard_fonts|wasm|iccs>/<file>` the data
 * the worker asks for beside it, and `GET /__zen/pdf/document/<variant>` a sample document
 * (`previewPdf.ts`; the `slow` one is held back for the viewer's loading state). The viewer's
 * own script is not here: the dev server serves `src/android/pdfViewer.ts` as a module already,
 * and the preview host points the page at that.
 */
function previewPdfViewer(): Plugin {
  const dist = resolve('node_modules/pdfjs-dist')
  return {
    name: 'zen-preview-pdf-viewer',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use(PREVIEW_PDF_ROUTE, (req, res, next) => {
        if (req.method !== 'GET') return next()
        const path = (req.url ?? '').split(/[?#]/, 1)[0]
        if (path.startsWith('/viewer/')) {
          const name = path.slice('/viewer/'.length)
          const file =
            name === 'pdf.worker.mjs'
              ? resolve(dist, 'legacy/build/pdf.worker.min.mjs')
              : /^(?:cmaps|standard_fonts|wasm|iccs)\/[A-Za-z0-9_-][A-Za-z0-9_.-]*$/.test(name)
                ? resolve(dist, name)
                : null
          if (!file || !existsSync(file)) return next()
          res.setHeader('content-type', pdfViewerAssetMime(name))
          res.setHeader('cache-control', 'no-store')
          res.end(readFileSync(file))
          return
        }
        if (path.startsWith('/document/')) {
          const variant = path.slice('/document/'.length)
          if (!isPreviewPdfVariant(variant)) return next()
          const send = (): void => {
            res.setHeader('content-type', 'application/pdf')
            res.setHeader('cache-control', 'no-store')
            res.end(Buffer.from(previewPdf(variant)))
          }
          if (variant === 'slow') setTimeout(send, PREVIEW_PDF_SLOW_MS)
          else send()
          return
        }
        next()
      })
    }
  }
}

/** Where the PDF viewer's files go (`shared/pdfPage.ts` names them; `PdfViewer.kt` serves them). */
const PDF_ASSETS_DIR = resolve('android/app/src/main/assets/pdf')

/**
 * The parts of pdf.js the viewer needs beside its own script: the worker, and the data the
 * worker asks for as documents need it (CJK character maps, the fourteen standard fonts,
 * the JPEG 2000 / JBIG2 / colour-management decoders as WebAssembly, the default ICC profile).
 * Copied from the package once the viewer bundle is written. The worker runs on a global of
 * its own, so it gets the viewer's polyfills (`pdfViewerPolyfills.ts`) written ahead of it.
 */
function pdfViewerFiles(): Plugin {
  const dist = resolve('node_modules/pdfjs-dist')
  return {
    name: 'zen-pdf-viewer-files',
    apply: 'build',
    closeBundle() {
      mkdirSync(PDF_ASSETS_DIR, { recursive: true })
      const polyfills = transformSync(
        readFileSync(resolve('src/android/pdfViewerPolyfills.ts'), 'utf8'),
        { loader: 'ts', target: 'es2020', minify: true }
      ).code
      const worker = readFileSync(resolve(dist, 'legacy/build/pdf.worker.min.mjs'), 'utf8')
      writeFileSync(resolve(PDF_ASSETS_DIR, 'pdf.worker.mjs'), `${polyfills}\n${worker}`)
      for (const dir of ['cmaps', 'standard_fonts', 'wasm', 'iccs'])
        cpSync(resolve(dist, dir), resolve(PDF_ASSETS_DIR, dir), { recursive: true })
    }
  }
}

/** Where the preview host's `net.fetch` goes out through the dev server (see `src/android/preview.ts`). */
const PREVIEW_FETCH_ROUTE = '/__zen/fetch'
/** A body longer than this is cut off, as the host's inline reply is bounded too. */
const PREVIEW_FETCH_LIMIT = 4 * 1024 * 1024
const PREVIEW_FETCH_TIMEOUT_MS = 10_000

/**
 * `GET /__zen/fetch?url=<http(s) URL>` fetches that URL from the dev server and answers with its
 * status and body text, the way the Kotlin host's `net.fetch` reaches a site for the chrome: the
 * engines' suggest endpoints and OpenSearch descriptions send no CORS headers, so the chrome's
 * own `fetch` to them is refused by the browser and the preview would never list a query
 * suggestion. Only what the preview asks for the chrome (`accept` is passed on); dev server only.
 */
function previewFetch(): Plugin {
  return {
    name: 'zen-preview-fetch',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use(PREVIEW_FETCH_ROUTE, (req, res, next) => {
        if (req.method !== 'GET') return next()
        const target = new URL(req.url ?? '', 'http://localhost').searchParams.get('url') ?? ''
        if (!/^https?:\/\//i.test(target)) {
          res.statusCode = 400
          res.end()
          return
        }
        const accept = req.headers.accept
        void fetch(target, {
          headers: accept ? { accept } : {},
          redirect: 'follow',
          signal: AbortSignal.timeout(PREVIEW_FETCH_TIMEOUT_MS)
        })
          .then(async (upstream) => {
            const text = (await upstream.text()).slice(0, PREVIEW_FETCH_LIMIT)
            res.statusCode = upstream.status
            res.setHeader('content-type', 'text/plain; charset=utf-8')
            res.setHeader('cache-control', 'no-store')
            res.end(text)
          })
          .catch(() => {
            res.statusCode = 502
            res.end()
          })
      })
    }
  }
}

/**
 * `POST /__zen/sync-fetch` with `{ url, method, headers, body }`: sync's WebDAV request made from
 * the dev server, answered `{ status, headers, body }` – what `SyncFetch.kt` does through OkHttp
 * on a device (the chrome's own fetch knows no PROPFIND and is bound by CORS). Dev server only.
 */
function previewSyncFetch(): Plugin {
  return {
    name: 'zen-preview-sync-fetch',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use('/__zen/sync-fetch', (req, res, next) => {
        if (req.method !== 'POST') return next()
        const chunks: Buffer[] = []
        req.on('data', (c: Buffer) => chunks.push(c))
        req.on('end', () => {
          let call: {
            url?: string
            method?: string
            headers?: Record<string, string>
            body?: string
          }
          try {
            call = JSON.parse(Buffer.concat(chunks).toString('utf8'))
          } catch {
            res.statusCode = 400
            res.end()
            return
          }
          if (!call.url || !/^https?:\/\//i.test(call.url)) {
            res.statusCode = 400
            res.end()
            return
          }
          void fetch(call.url, {
            method: call.method ?? 'GET',
            headers: call.headers ?? {},
            body: call.body,
            redirect: 'manual',
            signal: AbortSignal.timeout(PREVIEW_FETCH_TIMEOUT_MS)
          })
            .then(async (upstream) => {
              const headers: Record<string, string> = {}
              upstream.headers.forEach((value, name) => (headers[name] = value))
              res.setHeader('content-type', 'application/json')
              res.end(
                JSON.stringify({ status: upstream.status, headers, body: await upstream.text() })
              )
            })
            .catch(() => {
              res.statusCode = 502
              res.end()
            })
        })
      })
    }
  }
}

/**
 * Builds the Android chrome: the React renderer plus the browser core, bundled for the chrome
 * WebView. Output lands in the Android app's assets so Gradle can package it.
 *
 *   vite build  -c vite.android.config.ts                 → android/app/src/main/assets/www
 *   vite build  -c vite.android.config.ts --mode page     → android/app/src/main/assets/page.js
 *   vite build  -c vite.android.config.ts --mode webapp   → android/app/src/main/assets/webapp.js
 *   vite build  -c vite.android.config.ts --mode ext      → android/app/src/main/assets/ext.js
 *   vite build  -c vite.android.config.ts --mode pdf      → android/app/src/main/assets/pdf/
 *   vite        -c vite.android.config.ts                 → dev server with the iframe preview host
 */
const aliases = {
  '@renderer': resolve('src/renderer/src'),
  '@shared': resolve('src/shared'),
  '@core': resolve('src/core'),
  '@android': resolve('src/android')
}

export default defineConfig(({ mode }) => {
  if (mode === 'ext' || mode === 'ext-janitor') {
    // The extension bootstrap (content scripts and extension pages) and the main-world transport
    // janitor; Kotlin wraps each with its per-install config (and, for the bootstrap, the
    // sources), so they must stay plain IIFEs over the `__zenExtBoot` global.
    const janitor = mode === 'ext-janitor'
    return {
      resolve: { alias: aliases },
      define: { 'process.env.NODE_ENV': JSON.stringify('production') },
      build: {
        outDir: resolve('android/app/src/main/assets'),
        emptyOutDir: false,
        minify: true,
        lib: {
          entry: resolve(
            janitor ? 'src/android/extensionTransport.ts' : 'src/android/extensionBootstrap.ts'
          ),
          name: janitor ? 'zenExtJanitor' : 'zenExt',
          formats: ['iife'],
          fileName: () => (janitor ? 'ext-janitor.js' : 'ext.js')
        }
      }
    }
  }
  if (mode === 'pdf') {
    // The PDF viewer document's script (`src/android/pdfViewer.ts`), an ES module the shell
    // loads from the viewer's origin, with pdf.js bundled in; the worker and data ride along.
    return {
      resolve: { alias: aliases },
      define: { 'process.env.NODE_ENV': JSON.stringify('production') },
      plugins: [pdfViewerFiles()],
      build: {
        outDir: PDF_ASSETS_DIR,
        emptyOutDir: true,
        minify: true,
        target: 'es2020',
        lib: {
          entry: resolve('src/android/pdfViewer.ts'),
          formats: ['es'],
          fileName: () => 'viewer.mjs'
        },
        rollupOptions: { output: { inlineDynamicImports: true } }
      }
    }
  }
  if (mode === 'page' || mode === 'webapp') {
    // The browser's page script, and the installed web app window's cut of it
    // (`src/android/webAppScript.ts`: the same bridge, `Notification` alone).
    const webapp = mode === 'webapp'
    return {
      resolve: { alias: aliases },
      define: { 'process.env.NODE_ENV': JSON.stringify('production') },
      build: {
        outDir: resolve('android/app/src/main/assets'),
        emptyOutDir: false,
        minify: true,
        lib: {
          entry: resolve(webapp ? 'src/android/webAppScript.ts' : 'src/android/pageScript.ts'),
          name: webapp ? 'zenWebApp' : 'zenPage',
          formats: ['iife'],
          fileName: () => (webapp ? 'webapp.js' : 'page.js')
        }
      }
    }
  }
  return {
    root: resolve('src/android'),
    base: './',
    resolve: { alias: aliases },
    // The Zenium account deployment the phone's sync engine talks to
    // (`core/sync/accountEndpoints.ts`): `dev` for the development one, anything else production.
    define: {
      __ZENIUM_ACCOUNTS_ENV__: JSON.stringify(process.env.ZENIUM_ACCOUNTS_ENV ?? 'prod'),
      // Whether Settings › Sync offers the Zenium account (`accountsEnabled`): off until the
      // account service is deployed; `ZENIUM_ACCOUNTS=on` builds it in.
      __ZENIUM_ACCOUNTS__: JSON.stringify(process.env.ZENIUM_ACCOUNTS ?? 'off')
    },
    // The open-source licences list (`virtual:zenium-licences`, Settings › About), collected
    // from the installed tree at build time: the chrome's bundle carries the shared tree's
    // packages, Electron left out (the device's WebView is the engine). The inlined scripts
    // (`virtual:zenium-*`, `scripts/inline-script.ts`): the chrome serves the internal documents
    // (`views.ts` → `shared/zenPages.ts`), and the two that carry Roll embed its runtime.
    plugins: [
      react(),
      tailwindcss(),
      previewPages(),
      previewFetch(),
      previewSyncFetch(),
      previewPdfViewer(),
      licencesPlugin({ electron: false }),
      inlineScriptPlugin()
    ],
    build: {
      outDir: resolve('android/app/src/main/assets/www'),
      emptyOutDir: true,
      // The chrome runs on the local WebView; one bundle keeps startup simple.
      modulePreload: false,
      target: 'es2020'
    },
    // The viewer document's script (`pdfViewer.ts`, served as a module by the dev server) is not
    // reachable from the chrome's entry: its pdf.js build is pre-bundled here, or the first
    // viewer page would have the dev server discover it and reload the chrome mid-capture.
    optimizeDeps: { include: ['pdfjs-dist/legacy/build/pdf.mjs'] },
    server: {
      port: 41734,
      strictPort: true
    }
  }
})
