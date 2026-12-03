import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  HEADROOM_MINUTES,
  MANIFEST_DIR,
  NEEDS,
  REPO_ROOT,
  SETUP_STEPS,
  SHARDS_FILE,
  SHARED_SCRIPT,
  SKIP_FILE,
  checkManifest,
  classesOf,
  driverFiles,
  driversOf,
  environmentOf,
  estimate,
  headroomLine,
  headroomWarnings,
  imageOf,
  matrix,
  readManifest,
  readResults,
  runnerKeysOf,
  setupSteps,
  shardMinutes,
  shardNames,
  sourceDriverClasses,
  summarize,
  writePlan
} from './android-nightly-drivers.mjs'

const SCRIPT = join(REPO_ROOT, '.github', 'scripts', 'android-nightly-drivers.mjs')

const manifest = readManifest()
const runner = readFileSync(
  join(REPO_ROOT, '.github', 'scripts', 'android-nightly-drivers.sh'),
  'utf8'
)
const workflow = readFileSync(
  join(REPO_ROOT, '.github', 'workflows', 'android-nightly-drivers.yml'),
  'utf8'
)
const nightly = workflow
const recipe = readFileSync(
  join(REPO_ROOT, '.github', 'workflows', 'android-emulator-demo.yml'),
  'utf8'
)
const share = readFileSync(
  join(REPO_ROOT, '.github', 'workflows', 'android-share-demo.yml'),
  'utf8'
)
// The pins of android-webview-google.sh (the current Google WebView for the API 33 image), as the
// script declares them: NAME=value lines at its top.
const WEBVIEW_GOOGLE = (() => {
  const script = readFileSync(
    join(REPO_ROOT, '.github', 'scripts', 'android-webview-google.sh'),
    'utf8'
  )
  const pin = (name) => {
    const match = script.match(new RegExp(`^${name}=(.+)$`, 'm'))
    if (!match) throw new Error(`android-webview-google.sh pins no ${name}`)
    return match[1]
  }
  return {
    package: pin('WEBVIEW_PACKAGE'),
    version: pin('WEBVIEW_VERSION'),
    source: pin('ZIP_URL'),
    sha1: pin('ZIP_SHA1'),
    apkSha256: pin('APK_SHA256')
  }
})()

const temps = []
const temp = () => {
  const dir = mkdtempSync(join(tmpdir(), 'nightly-drivers-'))
  temps.push(dir)
  return dir
}
afterEach(() => {
  for (const dir of temps.splice(0))
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

describe('the manifest directory', () => {
  it('holds the shards, one file per driver named after its id and the skips, read as one manifest', () => {
    const files = readdirSync(MANIFEST_DIR).sort()
    expect(files).toContain(SHARDS_FILE)
    expect(files).toContain(SKIP_FILE)
    expect(files.filter((f) => !f.endsWith('.json'))).toEqual([])
    expect(driverFiles()).toEqual(manifest.drivers.map((d) => `${d.id}.json`).sort())
    expect(manifest.drivers.length).toBe(files.length - 2)
    expect(manifest.skip.length).toBeGreaterThan(0)
    expect(typeof manifest.$comment).toBe('string')
    expect(manifest.$comment).toContain('one <id>.json per driver')
  })

  it('refuses a driver file not named after its id, and a shards or skip file without its object', () => {
    const dir = temp()
    writeFileSync(join(dir, SHARDS_FILE), JSON.stringify({ shards: manifest.shards }))
    writeFileSync(join(dir, SKIP_FILE), JSON.stringify({ skip: [] }))
    writeFileSync(join(dir, 'other.json'), JSON.stringify({ id: 'gesture', shard: 'phone-a' }))
    expect(() => readManifest(dir)).toThrow(
      "other.json: the driver file is not named after its id 'gesture'"
    )
    rmSync(join(dir, 'other.json'))
    writeFileSync(join(dir, SKIP_FILE), JSON.stringify([]))
    expect(() => readManifest(dir)).toThrow(`${SKIP_FILE}: no 'skip' array`)
    writeFileSync(join(dir, SKIP_FILE), JSON.stringify({ skip: [] }))
    writeFileSync(join(dir, SHARDS_FILE), JSON.stringify(manifest.shards))
    expect(() => readManifest(dir)).toThrow(`${SHARDS_FILE}: no 'shards' object`)
  })

  it('runs the drivers by order, ties by id, a driver without an order last (no number needed for a new one)', () => {
    const dir = temp()
    writeFileSync(
      join(dir, SHARDS_FILE),
      JSON.stringify({ $comment: 'c', shards: manifest.shards })
    )
    writeFileSync(join(dir, SKIP_FILE), JSON.stringify({ skip: manifest.skip }))
    const drivers = {
      'b-late': { shard: 'phone-a', order: 2 },
      'a-late': { shard: 'phone-a', order: 2 },
      first: { shard: 'phone-a', order: 1 },
      'z-new': { shard: 'phone-a' },
      'm-new': { shard: 'phone-a' }
    }
    for (const [id, driver] of Object.entries(drivers))
      writeFileSync(join(dir, `${id}.json`), JSON.stringify({ id, ...driver }))
    const read = readManifest(dir)
    expect(read.$comment).toBe('c')
    expect(read.skip).toEqual(manifest.skip)
    expect(read.drivers.map((d) => d.id)).toEqual(['first', 'a-late', 'b-late', 'm-new', 'z-new'])
    // The checked-in drivers: every order a positive integer, ascending, the numbered ones first.
    const orders = manifest.drivers.map((d) => d.order)
    const numbered = orders.filter((o) => o !== undefined)
    expect(numbered.every((o) => Number.isInteger(o) && o > 0)).toBe(true)
    expect([...numbered].sort((a, b) => a - b)).toEqual(numbered)
    expect(orders.slice(numbered.length).every((o) => o === undefined)).toBe(true)
    expect(
      checkManifest(
        { shards: manifest.shards, drivers: [{ ...manifest.drivers[0], order: 0 }], skip: [] },
        sourceDriverClasses()
      ).join('\n')
    ).toContain('order 0 is not a positive integer')
  })

  it('generates the matrix main generated from the one-file manifest, byte for byte (the golden)', () => {
    // .github/scripts/fixtures/android-nightly-drivers-matrix.json is `node
    // .github/scripts/android-nightly-drivers.mjs matrix` from .github/nightly-drivers.json at
    // 0abc7784 (the file this directory replaced; the same bytes at b360293e, v0.4.82, and at
    // bd47e39a, v0.4.83, where the file last stood - the matrix is the shards' alone, and the
    // driver #523 added there changed no shard), regenerated once since for the seventh phone
    // shard (phone-g, W6-H: one row more, the rows before it byte for byte the same), once
    // for the eighth (phone-h, W6-S24c-b: one row more after phone-g's, the rows around it byte
    // for byte the same) and once for the second API 35 and snapshot-WebView phone shards
    // (api35-b after api35's row, webview-b after webview's; services pass 17, seed #36: two rows
    // more, the rows around them byte for byte the same). A shard change regenerates it, on
    // purpose.
    const golden = readFileSync(
      join(REPO_ROOT, '.github', 'scripts', 'fixtures', 'android-nightly-drivers-matrix.json'),
      'utf8'
    )
    expect(JSON.stringify(matrix(manifest)) + '\n').toBe(golden)
  })
})

describe('the manifest against the sources', () => {
  it('names every concrete *Demo class under androidTest as a driver or a skip with a reason', () => {
    expect(checkManifest(manifest)).toEqual([])
  })

  it('reads the driver classes from the sources, abstract bases left out', () => {
    const classes = sourceDriverClasses()
    expect(classes.size).toBeGreaterThan(80)
    expect(classes.get('GestureDemo')).toBe('GestureDemo.kt')
    for (const name of classes.keys()) expect(name).toMatch(/Demo$/)
  })

  it('reports a class the manifest forgot, a skip without a reason and a landed absent class', () => {
    const sources = new Map([
      ['GestureDemo', 'GestureDemo.kt'],
      ['ForgottenDemo', 'ForgottenDemo.kt'],
      ['LandedDemo', 'LandedDemo.kt']
    ])
    const problems = checkManifest(
      {
        shards: { phone: { 'budget-minutes': 10, 'timeout-minutes': 20 } },
        drivers: [
          {
            id: 'gesture',
            class: 'GestureDemo',
            shard: 'phone',
            mirrors: 'x.yml',
            dir: 'gesture-demo',
            estimate: 2
          }
        ],
        skip: [{ class: 'NoReasonDemo' }, { class: 'LandedDemo', absent: true, reason: 'not yet' }]
      },
      sources
    )
    expect(problems.join('\n')).toContain('ForgottenDemo (ForgottenDemo.kt) is neither a driver')
    expect(problems.join('\n')).toContain('gives no reason')
    expect(problems.join('\n')).toContain('LandedDemo has landed')
    expect(problems.join('\n')).toContain("shard phone: image '' is not the recipe's")
    expect(problems.join('\n')).toContain('shard phone: names no webview')
  })

  it('names the image the recipe boots and the WebView provider for every shard', () => {
    for (const name of shardNames(manifest)) {
      const shard = manifest.shards[name]
      expect(shard.image, `${name}: image`).toBe(imageOf(shard))
      expect(shard.webview, `${name}: webview`).toMatch(/^com\.(google\.)?android\.webview\b/)
    }
    expect(imageOf({ 'api-level': '34', target: 'default' })).toBe(
      'system-images;android-34;default;x86_64'
    )
    const problems = checkManifest(
      {
        shards: {
          phone: {
            'api-level': '34',
            target: 'google_apis',
            image: 'system-images;android-35;google_apis;x86_64',
            webview: ' ',
            'budget-minutes': 10,
            'timeout-minutes': 20
          }
        },
        drivers: [],
        skip: []
      },
      new Map()
    )
    expect(problems).toContain(
      "shard phone: image 'system-images;android-35;google_apis;x86_64' is not the recipe's system-images;android-34;google_apis;x86_64"
    )
    expect(problems).toContain('shard phone: names no webview (the provider its drivers run on)')
    // Printed in every run's header, the device's own word beside them.
    expect(runner).toContain(
      'echo "   image ${NIGHTLY_IMAGE:-unnamed}; webview ${NIGHTLY_WEBVIEW:-unnamed}"'
    )
    expect(runner).toContain('dumpsys webviewupdate')
  })

  it('keeps the shards the workflow offers as its shard choice in step with the manifest', () => {
    const block = workflow.match(/\n\s+shard:\n(?:\s+\S.*\n)*?\s+options:\n((?:\s+- .*\n)+)/)
    expect(block, 'the shard input has an options list').not.toBeNull()
    const options = block[1]
      .split('\n')
      .map((line) => line.trim().replace(/^- /, ''))
      .filter(Boolean)
    expect(options).toEqual(['all', ...shardNames(manifest)])
  })

  it('has the runner script know every setup step and every need the manifest may name', () => {
    for (const step of SETUP_STEPS) {
      expect(runner, `setup step ${step}`).toContain(`${step}) setup_${step.replace(/-/g, '_')} ;;`)
    }
    for (const need of NEEDS)
      expect(runner, `need ${need}`).toMatch(new RegExp(`^\\s+${need}\\)`, 'm'))
  })

  it('splits the drivers into shards of about an hour each, every shard under its budget', () => {
    for (const name of shardNames(manifest)) {
      const shard = manifest.shards[name]
      const minutes = shardMinutes(manifest, name)
      expect(minutes, `${name}: ${minutes} min of drivers`).toBeLessThanOrEqual(
        shard['budget-minutes']
      )
    }
  })

  it('warns of a shard past its headroom line (60 minutes on a phone shard) by name, and says nothing of one under it', () => {
    // The cap stays the budget (68 on a phone shard; the test above): the warning is the early
    // word, so a driver of three to five minutes still finds room without a move by hand.
    expect(HEADROOM_MINUTES).toBe(8)
    expect(headroomLine(manifest.shards['phone-a'])).toBe(60)
    expect(headroomLine(manifest.shards.tablet)).toBe(37)
    for (const name of shardNames(manifest))
      expect(headroomLine(manifest.shards[name]), name).toBeGreaterThan(0)
    const shard = (extra = {}) => ({
      ...manifest.shards['phone-a'],
      'budget-minutes': 68,
      'timeout-minutes': 90,
      ...extra
    })
    const driver = (id, where, estimate) => ({
      id,
      class: 'GestureDemo',
      shard: where,
      mirrors: 'x.yml',
      dir: 'gesture-demo',
      estimate
    })
    const synthetic = {
      shards: {
        full: shard(),
        line: shard(),
        roomy: shard(),
        small: shard({ 'budget-minutes': 45, 'timeout-minutes': 60 })
      },
      drivers: [
        driver('a', 'full', 40),
        driver('b', 'full', 21),
        driver('c', 'line', 60),
        driver('d', 'roomy', 58),
        driver('e', 'small', 37.5)
      ],
      skip: []
    }
    expect(shardMinutes(synthetic, 'full')).toBe(61)
    // Past the line by a minute, and the small shard past its own (45 - 8 = 37) by half of one;
    // exactly on the line is not past it.
    expect(headroomWarnings(synthetic)).toEqual([
      'shard full: 61.0 min of drivers, past the 60-minute headroom line (7.0 min left of its 68)',
      'shard small: 37.5 min of drivers, past the 37-minute headroom line (7.5 min left of its 45)'
    ])
    expect(headroomWarnings(synthetic, 10)).toEqual([
      'shard full: 61.0 min of drivers, past the 58-minute headroom line (7.0 min left of its 68)',
      'shard line: 60.0 min of drivers, past the 58-minute headroom line (8.0 min left of its 68)',
      'shard small: 37.5 min of drivers, past the 35-minute headroom line (7.5 min left of its 45)'
    ])
    expect(headroomWarnings(synthetic, 7.5)).toEqual([
      'shard full: 61.0 min of drivers, past the 60.5-minute headroom line (7.0 min left of its 68)'
    ])
    expect(headroomWarnings(synthetic, 0)).toEqual([])
    // The checked-in manifest: every shard past its line is named, none under it is, and the
    // lines are printed here so the test run shows them (a warning, not a failure).
    const past = shardNames(manifest).filter(
      (name) => shardMinutes(manifest, name) > headroomLine(manifest.shards[name])
    )
    const warnings = headroomWarnings(manifest)
    expect(warnings.map((line) => line.match(/^shard (\S+):/)[1])).toEqual(past)
    for (const name of past)
      expect(warnings.join('\n')).toContain(
        `shard ${name}: ${shardMinutes(manifest, name).toFixed(1)} min of drivers, past the ${headroomLine(manifest.shards[name])}-minute headroom line`
      )
    for (const line of warnings) console.warn(`headroom: ${line}`)
  })

  it('prints the headroom warnings from check (as annotations of the plan job) and under estimate', () => {
    const warnings = headroomWarnings(manifest)
    const check = spawnSync(process.execPath, [SCRIPT, 'check'], { encoding: 'utf8' })
    expect(check.status, check.stderr).toBe(0)
    expect(check.stdout).toMatch(/^\d+ drivers cover \d+ classes; \d+ skipped with a reason$/m)
    const annotated = check.stdout
      .split('\n')
      .filter((line) => line.startsWith('::warning::'))
      .map((line) => line.slice('::warning::'.length))
    expect(annotated).toEqual(warnings)
    const markdown = estimate(manifest)
    expect(markdown).toContain('| **all** |')
    if (warnings.length) {
      expect(markdown).toContain(`**Headroom:**`)
      for (const line of warnings) expect(markdown).toContain(`- ${line}`)
    } else expect(markdown).not.toContain('**Headroom:**')
    // With no shard past the line there is nothing to say.
    const quiet = { shards: { one: manifest.shards['phone-a'] }, drivers: [], skip: [] }
    expect(headroomWarnings(quiet)).toEqual([])
    expect(estimate(quiet)).not.toContain('Headroom')
  })
})

describe('the plan', () => {
  it('lays out one matrix row per shard, or the one asked for, with the recipe inputs', () => {
    const all = matrix(manifest)
    expect(all.include.map((row) => row.shard)).toEqual(shardNames(manifest))
    for (const row of all.include) {
      expect(row['api-level']).toMatch(/^\d+/)
      expect(row['emulator-options']).not.toContain('-gpu ')
      expect(typeof row['timeout-minutes']).toBe('number')
    }
    expect(matrix(manifest, 'tablet').include).toHaveLength(1)
    expect(() => matrix(manifest, 'moon')).toThrow(/no shard 'moon'/)
  })

  it('hands a shard cache (a pinned fetch kept between runs) to the recipe, and nothing for the others', () => {
    // The api33 shard's current Google WebView (seed 69): the key names the pinned version.
    const [api33] = matrix(manifest, 'api33').include
    expect(api33['setup-cache-path']).toBe('artifacts/webview-google')
    expect(api33['setup-cache-key']).toBe(
      `webview-google-${WEBVIEW_GOOGLE.package}-${WEBVIEW_GOOGLE.version}`
    )
    expect(manifest.shards.api33.env.WEBVIEW_GOOGLE_DIR).toBe(api33['setup-cache-path'])
    expect(setupSteps(manifest, 'api33')).toEqual(['webview-google'])
    const [phoneA] = matrix(manifest, 'phone-a').include
    expect(phoneA['setup-cache-path']).toBe('')
    expect(phoneA['setup-cache-key']).toBe('')
    // The nightly workflow passes both through to the recipe, which restores and saves them.
    expect(nightly).toContain('setup-cache-path: ${{ matrix.setup-cache-path }}')
    expect(nightly).toContain('setup-cache-key: ${{ matrix.setup-cache-key }}')
    // Actions are pinned to a commit SHA (with the tag as a trailing comment).
    expect(recipe).toMatch(/uses: actions\/cache\/restore@(v6|[0-9a-f]{40})/)
    expect(recipe).toMatch(/uses: actions\/cache\/save@(v6|[0-9a-f]{40})/)
    const halfCache = checkManifest(
      {
        shards: {
          phone: {
            'api-level': '33',
            target: 'google_apis',
            image: 'system-images;android-33;google_apis;x86_64',
            webview: 'com.google.android.webview 145',
            'budget-minutes': 10,
            'timeout-minutes': 20,
            setup: ['webview-google'],
            cache: { path: 'artifacts/webview-google' }
          }
        },
        drivers: [],
        skip: []
      },
      new Map()
    )
    expect(halfCache).toContain(
      'shard phone: a cache needs both a path and a key ({"path":"artifacts/webview-google"})'
    )
    const noCache = checkManifest(
      {
        shards: {
          phone: {
            'api-level': '33',
            target: 'google_apis',
            image: 'system-images;android-33;google_apis;x86_64',
            webview: 'com.google.android.webview 145',
            'budget-minutes': 10,
            'timeout-minutes': 20,
            setup: ['webview-google']
          }
        },
        drivers: [],
        skip: []
      },
      new Map()
    )
    expect(noCache).toContain(
      "shard phone: the webview-google step wants the shard's cache (a 2.2 GB fetch otherwise, every run)"
    )
  })

  it('pins the current Google WebView once, the fetch helper and the manifest agreeing', () => {
    // The share demo's API 33 job carries the same pin, the manifest's webview names the version.
    expect(manifest.shards.api33.webview).toContain(WEBVIEW_GOOGLE.version)
    expect(share).toContain('WEBVIEW_GOOGLE_DIR=artifacts/webview-google')
    expect(share).toContain(
      `setup-cache-key: webview-google-${WEBVIEW_GOOGLE.package}-${WEBVIEW_GOOGLE.version}`
    )
    expect(share).toContain(
      'setup-script: bash .github/scripts/android-webview-google.sh fetch artifacts/webview-google'
    )
    expect(WEBVIEW_GOOGLE.source).toMatch(
      /^https:\/\/dl\.google\.com\/android\/repository\/sys-img\/google_apis\/x86_64-37\.0_r06\.zip$/
    )
    expect(WEBVIEW_GOOGLE.sha1).toMatch(/^[0-9a-f]{40}$/)
    expect(WEBVIEW_GOOGLE.apkSha256).toMatch(/^[0-9a-f]{64}$/)
  })

  it('gives each driver its own workflow environment over the shard baseline', () => {
    const byId = new Map(manifest.drivers.map((d) => [d.id, d]))
    const qr = environmentOf(manifest, byId.get('qr'))
    expect(qr.DEMO_CLASS).toBe('app.zen.chromium.QrDemo')
    expect(qr.DEMO_REVOKE).toBe('android.permission.CAMERA')
    expect(qr.JANK_GATE).toBe('soft')
    expect(qr.DEMO_DISPLAY).toBe('720x1600@280')
    expect(qr.DEMO_VIDEO).toBe('qr.mp4')
    expect(environmentOf(manifest, byId.get('tablet')).DEMO_DISPLAY).toBe('1280x800@160')
    expect(environmentOf(manifest, byId.get('private')).WEBVIEW_APK).toBe(
      'artifacts/webview/SystemWebView.apk'
    )
    expect(environmentOf(manifest, byId.get('ntp-morph-private')).WEBVIEW_APK).toBe('')
    expect(environmentOf(manifest, byId.get('menu-perf')).DEMO_RECORD).toBe('0')
    expect(environmentOf(manifest, byId.get('a11y-chrome-private')).DEMO_SCENES).toBe('private')
    const keys = runnerKeysOf(byId.get('firstrun'))
    expect(keys.NIGHTLY_SCRIPT).toBe('.github/scripts/android-firstrun-demo.sh')
    expect(keys.NIGHTLY_RELOCATE).toBe('artifacts/android-firstrun-demo')
    expect(keys.NIGHTLY_NEEDS).toBe('browser-role')
    expect(runnerKeysOf(byId.get('gesture')).NIGHTLY_SCRIPT).toBe(SHARED_SCRIPT)
  })

  it('writes the shard plan as numbered env files in the manifest order', () => {
    const dir = temp()
    const ids = writePlan(manifest, 'tablet', dir)
    expect(ids).toEqual(driversOf(manifest, 'tablet').map((d) => d.id))
    const files = readdirSync(dir).sort()
    expect(files[0]).toBe('01-tablet.env')
    expect(files).toContain('shard.env')
    const env = readFileSync(join(dir, '01-tablet.env'), 'utf8')
    expect(env).toContain('NIGHTLY_ID=tablet\n')
    expect(env).toContain('DEMO_CLASS=app.zen.chromium.TabletLayoutDemo\n')
    const shardEnv = readFileSync(join(dir, 'shard.env'), 'utf8')
    expect(shardEnv).toContain('NIGHTLY_BUDGET_S=2700\n')
    expect(shardEnv).toContain('NIGHTLY_IMAGE=system-images;android-34;google_apis;x86_64\n')
    expect(shardEnv).toContain(
      "NIGHTLY_WEBVIEW=com.google.android.webview 113.0.5672.136, the image's\n"
    )
  })

  it('collects the setup steps a shard needs, each once', () => {
    expect(setupSteps(manifest, 'webview')).toEqual(['webview-snapshot'])
    expect(setupSteps(manifest, 'webview-b')).toEqual(['webview-snapshot'])
    expect(setupSteps(manifest, 'api35')).toEqual(['ffmpeg', 'perfetto-python'])
    expect(setupSteps(manifest, 'api35-b')).toEqual(['ffmpeg', 'perfetto-python'])
    const phoneA = setupSteps(manifest, 'phone-a')
    expect(new Set(phoneA).size).toBe(phoneA.length)
  })

  it("boots a second shard of an image on the first one's recipe, the drivers split between the two", () => {
    // api35-b and webview-b (services pass 17, seed #36) took half of api35's and webview's
    // drivers, both past the headroom line and both bound to their images: the same image,
    // options, GPU, display, budget, setup steps and shard environment, so a driver reads the
    // same on either; only the title and the note differ. Every driver of the pair's image sits
    // on one of the two, and each of the two has drivers.
    for (const [first, second] of [
      ['api35', 'api35-b'],
      ['webview', 'webview-b']
    ]) {
      const recipe = (shard) =>
        Object.fromEntries(
          Object.entries(shard).filter(([key]) => key !== 'title' && key !== 'note')
        )
      expect(recipe(manifest.shards[second]), second).toEqual(recipe(manifest.shards[first]))
      expect(manifest.shards[second].title).not.toBe(manifest.shards[first].title)
      expect(driversOf(manifest, first).length, first).toBeGreaterThan(0)
      expect(driversOf(manifest, second).length, second).toBeGreaterThan(0)
      for (const name of [first, second])
        expect(shardMinutes(manifest, name), name).toBeLessThanOrEqual(
          headroomLine(manifest.shards[name])
        )
    }
    // The split by the estimates: the two profiling drivers alone on api35-b, the media drivers
    // and the accessibility demo's private scene on webview-b.
    expect(driversOf(manifest, 'api35-b').map((d) => d.id)).toEqual(['motion-perf', 'menu-perf'])
    expect(driversOf(manifest, 'webview-b').map((d) => d.id)).toEqual([
      'media',
      'media-ui',
      'pip',
      'fullscreen',
      'a11y-chrome-private'
    ])
  })

  it('swaps the snapshot WebView in through the first driver of every shard that runs on it', () => {
    // The swap is the shared script's prepare step on the first driver of the boot (DEMO_PREPARED
    // unset, WEBVIEW_APK from the shard's env); a driver that blanks WEBVIEW_APK for itself
    // (ntp-morph-private: its wrapper would swap again) must therefore never run first.
    const snapshotShards = shardNames(manifest).filter(
      (name) => manifest.shards[name].env?.WEBVIEW_APK
    )
    expect(snapshotShards).toEqual(['webview', 'webview-b', 'tablet-webview'])
    for (const name of snapshotShards) {
      const [first] = driversOf(manifest, name)
      expect(environmentOf(manifest, first).WEBVIEW_APK, `${name}: ${first.id} runs first`).toBe(
        'artifacts/webview/SystemWebView.apk'
      )
    }
  })
})

describe('the table', () => {
  const shardResult = (root, shard, records, info = {}) => {
    mkdirSync(root, { recursive: true })
    writeFileSync(
      join(root, 'results.jsonl'),
      records.map((r) => JSON.stringify({ shard, ...r })).join('\n') + '\n'
    )
    writeFileSync(
      join(root, 'shard.json'),
      JSON.stringify({ shard, seconds: 1800, attempt: 1, ...info })
    )
  }
  const row = (id, result, extra = {}) => ({
    id,
    classes: classesOf(manifest.drivers.find((d) => d.id === id)),
    result,
    seconds: 120,
    reason: '',
    scenes: 0,
    touches: 3,
    touchFaults: 0,
    shots: 4,
    videos: 1,
    ...extra
  })

  it('fails the run on a failed driver, a driver without a result and a shard without results', () => {
    const dir = temp()
    const tablet = driversOf(manifest, 'tablet').map((d) => row(d.id, 'PASS'))
    shardResult(join(dir, 'nightly-drivers-shard-tablet-r1'), 'tablet', tablet)
    const [first, second] = driversOf(manifest, 'webview')
    shardResult(join(dir, 'nightly-drivers-shard-webview-r1'), 'webview', [
      row(first.id, 'PASS'),
      row(second.id, 'FAIL', { reason: '2 check(s) failed' })
    ])
    const { markdown, failed, counts } = summarize(manifest, readResults(dir), {
      artifactUrl: 'https://example.test/artifact',
      artifactName: 'nightly-drivers-2026-09-22'
    })
    expect(markdown).toContain(
      '| driver | result | scenes / checks | duration | jank verdict | artifact |'
    )
    expect(markdown).toContain(`| ${classesOf(second).join(', ')} | **FAIL** |`)
    expect(markdown).toContain('[webview/private/](https://example.test/artifact)')
    expect(markdown).toContain('`nightly-drivers-shard-tablet-r1/`')
    expect(failed.join('\n')).toContain('2 check(s) failed')
    expect(failed.join('\n')).toContain('no result: the shard stopped before it')
    expect(failed.join('\n')).toContain('the shard job left no results')
    expect(counts.PASS).toBe(tablet.length + 1)
    expect(counts.SKIP).toBe(manifest.skip.length)
    for (const skip of manifest.skip) expect(markdown).toContain(skip.reason.slice(0, 40))
  })

  it('is green when every driver of the shard asked for passed', () => {
    const dir = temp()
    shardResult(
      join(dir, 'nightly-drivers-shard-tablet-r1'),
      'tablet',
      driversOf(manifest, 'tablet').map((d) => row(d.id, 'PASS'))
    )
    const { failed, markdown } = summarize(manifest, readResults(dir), { shard: 'tablet' })
    expect(failed).toEqual([])
    expect(markdown).toMatch(
      new RegExp(`^\\*\\*${driversOf(manifest, 'tablet').length} passed, 0 failed`)
    )
  })

  it('keeps the latest attempt of a shard that was re-run', () => {
    const dir = temp()
    const drivers = driversOf(manifest, 'tablet')
    const [driver, ...rest] = drivers
    shardResult(
      join(dir, 'nightly-drivers-shard-tablet-r1'),
      'tablet',
      [row(driver.id, 'FAIL', { reason: 'cut' }), ...rest.map((d) => row(d.id, 'PASS'))],
      {
        attempt: 1
      }
    )
    shardResult(
      join(dir, 'nightly-drivers-shard-tablet-r2'),
      'tablet',
      drivers.map((d) => row(d.id, 'PASS')),
      {
        attempt: 2
      }
    )
    const results = readResults(dir)
    expect(results.get('tablet').dirName).toBe('nightly-drivers-shard-tablet-r2')
    expect(summarize(manifest, results, { shard: 'tablet' }).failed).toEqual([])
  })

  it('tells a budget skip and an emulator death from a driver failure', () => {
    const dir = temp()
    const [a, b, c] = driversOf(manifest, 'webview')
    shardResult(
      join(dir, 'nightly-drivers-shard-webview-r1'),
      'webview',
      [
        row(a.id, 'FAIL', { reason: 'the emulator went away under the driver' }),
        row(b.id, 'SKIP', { reason: 'the emulator went away earlier on this shard' }),
        row(c.id, 'SKIP', { reason: 'shard budget: 2 min left, the driver takes about 5 min' })
      ],
      { emulatorDied: true }
    )
    const { markdown, failed, notRun, counts } = summarize(manifest, readResults(dir), {
      shard: 'webview'
    })
    expect(markdown).toContain('**the emulator went away**')
    expect(markdown).toContain('### Not run')
    expect(markdown).toMatch(
      new RegExp(`^\\*\\*0 passed, \\d+ failed, 2 not run, ${manifest.skip.length} skipped\\*\\*`)
    )
    expect(failed).toHaveLength(1 + driversOf(manifest, 'webview').length - 3)
    expect(notRun).toHaveLength(2)
    expect(counts.NOT_RUN).toBe(2)
  })
})
