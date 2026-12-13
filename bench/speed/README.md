# Page-speed micro-benchmarks

Small, local, repeatable checks of what Zenium adds to every page it loads. They serve
synthetic pages from a local server (no network noise) and map made-up hosts to it with
`--host-resolver-rules`, so every `*.bench.test` host is its own site and gets its own process
under site isolation, as cross-site frames on real pages do. Needs Linux, Xvfb on `:99` and
Zenium built (`npx electron-vite build`); `ZENIUM_DIR` points them at another checkout.

## `frames.mjs`: a frame-heavy page

One top document with 120 sub-resources (images and small scripts, never cached) and 12
cross-site iframes. It opens the page in a fresh foreground tab `--loads` times and reports the
median load time (navigation start to the end of the load event, first load left out), the
memory the tab adds, and the browser process's CPU per load.

```sh
node bench/speed/frames.mjs --loads 8                 # one tab at a time
node bench/speed/frames.mjs --loads 8 --keep          # every tab kept open: what they add together
node bench/speed/frames.mjs --profile main.cpuprofile # CPU profile of the main process over the loads
node bench/speed/frames.mjs --trace trace.json        # Chromium trace of the last load
node bench/speed/frames.mjs --bg-tabs 150             # with 150 light tabs open behind
```

What it showed (Dec 2026, 4-core cloud VM): with the two per-frame preloads emptied, the page
loaded about 20 % faster and 8 tabs of it took ~50 MB less; the trace put the cost in each frame's
context set-up (the preloads' source, sent anew to every frame, compiled, and their synchronous
first ask of the main process). With no `webRequest` listeners at all, ~15 % faster: every
request's round trips through the main process. Load-time medians move ±30 ms between runs:
compare interleaved runs only.

## `history.mjs`: browsing within tabs

Each of `--tabs` tabs walks through `--steps` sites one after another and goes Back once. It
reports the memory after the walk and whether Back came from the back/forward cache. (It does
not: Electron leaves Chromium's back/forward cache off, so pages left behind hold no memory and
Back loads the page again.)
