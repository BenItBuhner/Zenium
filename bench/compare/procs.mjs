// What a browser's processes cost in memory, on Windows and Linux, counted the way Windows'
// Task Manager does by default: the *private working set* (memory in RAM that belongs to that
// process alone). Shared pages (the browser's own DLLs, fonts) are left out, so adding up the
// processes does not count them many times over.
//
// A browser's processes are found from two ends: every descendant of the process that was
// started, plus every process (and its descendants) whose command line names the run's profile
// folder. The second catches processes that are not children of the one we started: Firefox's
// launcher hands off to a new browser process on Windows, and Zenium can relaunch itself.
import { execFileSync } from 'node:child_process'
import { readFileSync, readdirSync, readlinkSync } from 'node:fs'
import { dirname } from 'node:path'

const WIN = process.platform === 'win32'

const PS_SCRIPT = `
$ErrorActionPreference = 'SilentlyContinue'
$perf = @{}
Get-CimInstance Win32_PerfRawData_PerfProc_Process | ForEach-Object {
  $perf[[int]$_.IDProcess] = @([int64]$_.WorkingSetPrivate, [int64]$_.PrivateBytes)
}
$out = Get-CimInstance Win32_Process | ForEach-Object {
  $p = $perf[[int]$_.ProcessId]
  [pscustomobject]@{
    pid = [int]$_.ProcessId; ppid = [int]$_.ParentProcessId; name = $_.Name
    cmd = $_.CommandLine; path = $_.ExecutablePath; ws = [int64]$_.WorkingSetSize
    created = if ($_.CreationDate) { $_.CreationDate.ToFileTimeUtc() } else { 0 }
    pws = if ($p) { $p[0] } else { 0 }; commit = if ($p) { $p[1] } else { 0 }
  }
}
$out | ConvertTo-Json -Compress -Depth 2
`

function listWindows() {
  const text = execFileSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', PS_SCRIPT],
    { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, windowsHide: true }
  )
  return JSON.parse(text)
}

function listLinux() {
  const out = []
  for (const name of readdirSync('/proc')) {
    if (!/^\d+$/.test(name)) continue
    try {
      const stat = readFileSync(`/proc/${name}/stat`, 'utf8')
      const rest = stat.slice(stat.lastIndexOf(')') + 2).split(' ')
      const cmd = readFileSync(`/proc/${name}/cmdline`, 'utf8').replace(/\0/g, ' ')
      let pws = 0
      let ws = 0
      try {
        const roll = readFileSync(`/proc/${name}/smaps_rollup`, 'utf8')
        const kb = (k) => Number(new RegExp(`^${k}:\\s+(\\d+) kB`, 'm').exec(roll)?.[1] ?? 0)
        pws = (kb('Private_Clean') + kb('Private_Dirty')) * 1024
        ws = kb('Rss') * 1024
      } catch {
        /* kernel thread or gone */
      }
      let path = null
      try {
        path = readlinkSync(`/proc/${name}/exe`)
      } catch {
        /* not ours to read */
      }
      // Field 22: start time in clock ticks since boot.
      const created = Number(rest[19])
      out.push({ pid: Number(name), ppid: Number(rest[1]), cmd, path, created, pws, ws, commit: 0 })
    } catch {
      /* exited meanwhile */
    }
  }
  return out
}

export function listProcesses() {
  return WIN ? listWindows() : listLinux()
}

/**
 * The processes that belong to one browser run, from a process list. Only processes started
 * from the browser's own folder count, and a child must be younger than its parent: Windows
 * reuses process ids, so an old system process whose long-gone parent had the id our browser
 * now has would otherwise look like one of its children.
 */
export function browserTree(procs, { rootPid, marker, exe }) {
  // Windows: the browser's install folder. Linux: the folder of the binary that runs (the one
  // given may be a wrapper script in /usr/bin that execs the real one elsewhere).
  const root = procs.find((p) => p.pid === rootPid)
  const folders = WIN
    ? exe
      ? [dirname(exe).toLowerCase()]
      : []
    : root?.path
      ? [dirname(root.path).toLowerCase()]
      : []
  const ours = (p) =>
    !folders.length || (p.path && folders.some((f) => p.path.toLowerCase().startsWith(f)))
  const children = new Map()
  for (const p of procs) {
    if (!children.has(p.ppid)) children.set(p.ppid, [])
    children.get(p.ppid).push(p)
  }
  const needle = marker?.toLowerCase()
  const roots = procs.filter(
    (p) =>
      ours(p) && (p.pid === rootPid || (needle && p.cmd && p.cmd.toLowerCase().includes(needle)))
  )
  const seen = new Map()
  const stack = [...roots]
  while (stack.length) {
    const p = stack.pop()
    if (seen.has(p.pid)) continue
    seen.set(p.pid, p)
    for (const c of children.get(p.pid) ?? [])
      if (ours(c) && Number(c.created) >= Number(p.created)) stack.push(c)
  }
  return [...seen.values()]
}

/** Memory of one browser run right now, in MB. */
export function sampleMemory(opts) {
  const tree = browserTree(listProcesses(), opts)
  const mb = (b) => Math.round(b / 1048576)
  return {
    processes: tree.length,
    privateMB: mb(tree.reduce((s, p) => s + Number(p.pws || 0), 0)),
    workingSetMB: mb(tree.reduce((s, p) => s + Number(p.ws || 0), 0)),
    commitMB: mb(tree.reduce((s, p) => s + Number(p.commit || 0), 0)),
    pids: tree.map((p) => p.pid)
  }
}

/** Stop every process of a run: a polite close first, then force. */
export async function killRun(opts, { graceMs = 8_000 } = {}) {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
  let pids = browserTree(listProcesses(), opts).map((p) => p.pid)
  if (!pids.length) return
  if (WIN) {
    // taskkill without /F posts WM_CLOSE to the windows: the browser quits as if closed.
    try {
      execFileSync(
        'taskkill',
        pids.flatMap((p) => ['/PID', String(p)]),
        { stdio: 'ignore' }
      )
    } catch {
      /* some already gone */
    }
  } else {
    for (const p of pids) {
      try {
        process.kill(p, 'SIGTERM')
      } catch {
        /* gone */
      }
    }
  }
  const until = Date.now() + graceMs
  while (Date.now() < until) {
    await sleep(500)
    pids = browserTree(listProcesses(), opts).map((p) => p.pid)
    if (!pids.length) return
  }
  for (const p of pids) {
    try {
      if (WIN) execFileSync('taskkill', ['/F', '/PID', String(p)], { stdio: 'ignore' })
      else process.kill(p, 'SIGKILL')
    } catch {
      /* gone */
    }
  }
  await sleep(1_000)
}
