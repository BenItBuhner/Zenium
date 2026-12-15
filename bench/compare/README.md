# Head-to-head browser benchmark

Zenium against Chrome, Edge, Brave and Firefox on the same Windows machine, every browser as it
ships (only first-run screens skipped). Run by `.github/workflows/browser-bench.yml` on GitHub's
Windows runners; it also runs on Linux for development.

## What it measures

| Part       | What                                                                                                                                                                                                                                                                                                                       |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pageload` | Each of the 40 popular sites in [`sites.txt`](sites.txt) opened in a new tab in front, twice: **cold** (first visit, nothing cached) and **warm** (straight after, from cache). The page's own timings: server response (TTFB), first paint of content (FCP), largest content painted (LCP), load event. 2.5 s after load. |
| `suites`   | Speedometer 3.1 (web app responsiveness), JetStream 3.0 (JavaScript and WebAssembly), MotionMark 1.3.2 (graphics), from browserbench.org.                                                                                                                                                                                  |
| `startup`  | From starting the program to a local page it was given being loaded and painted (it pings a local server). No debugging connection during these launches. Six launches, the first left out.                                                                                                                                |
| `memory`   | Memory of all the browser's processes with one tab (idle) and after opening 30 of the sites behind the front tab and waiting a minute: the _private working set_, what Task Manager shows by default.                                                                                                                      |

Before measuring, each browser starts once on a fresh profile and sits for a minute (first-run
work: component downloads, Zenium's blocking lists), and every test then starts from a copy of
that profile. Browsers take turns test by test, and the order rotates every round.

Ad and tracker blocking is each browser's own default: on in Zenium and Brave, Firefox's
tracking protection, nothing in Chrome and Edge. That is part of what a person gets.

## Running it

```sh
node bench/compare/run.mjs --tests seed,pageload,suites,startup,memory \
  --browsers zenium,chrome,edge,brave,firefox --round 1 --out results/round-1.json
node bench/compare/report.mjs results     # Markdown on stdout, results/summary.json
```

Other options: `--sites <file>`, `--max-sites N`, `--memory-tabs N`, `--startup-runs N`,
`--suites speedometer,jetstream,motionmark`, `--work <dir>` (profiles). Binaries come from
`CHROME_BIN`, `EDGE_BIN`, `BRAVE_BIN`, `FIREFOX_BIN`, `ZENIUM_EXE` (Windows defaults are the
standard install paths and `dist/win-unpacked/zenium.exe`). Behind a TLS-intercepting proxy,
`FIREFOX_EXTRA_CA` adds the proxy's CA to Firefox's profile.

## Caveats

- GitHub's Windows runners are 4-core virtual machines with no graphics card: every browser
  draws in software. MotionMark scores are far below a real PC's; the comparison still holds.
- Real sites change and some answer data-centre machines with consent or bot checks; the page
  averages count only sites every browser loaded, and medians are taken over three machines.
