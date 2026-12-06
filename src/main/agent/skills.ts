import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { displayPath } from './displayPath'
import type { AgentSkillStatus, AgentSkillTarget } from '../../shared/types'
import type { AgentSkillsHost, StoreIO } from '../../core/platform'
import skillMarkdown from '../../../resources/skills/zenium-browser/SKILL.md?raw'

/**
 * The `zenium-browser` Agent Skill (`resources/skills/zenium-browser/SKILL.md`, the open Agent
 * Skills format Claude Code, Cursor, Codex, Gemini CLI, Copilot CLI and OpenCode read) and its
 * one-click install into each coding harness's global skills directory. Desktop only: the
 * harnesses live on the same machine as the browser, and the Android host never sees this
 * module.
 *
 * Every install is a real directory `<skills dir>/zenium-browser/` with real files (Codex skips
 * symlinks), the skill's `metadata.version` stamped with the app's version. A manifest in the
 * profile (`zen/skills.json`) remembers what was written and its hashes, so an uninstall removes
 * only what is still Zenium's – a copy the user edited stays, and the status says so – and an
 * app update rewrites every installed copy once, at the next start.
 */

/** The skill directory's name; the spec requires it to equal the frontmatter `name`. */
export const SKILL_NAME = 'zenium-browser'
/** The manifest's document name under the profile's `zen/` directory. */
export const SKILLS_MANIFEST = 'skills.json'

/** One file of the skill as shipped: its path inside the skill directory and its text. */
export interface SkillFile {
  path: string
  text: string
}

/** The shipped skill: `SKILL.md` (and `references/…` when the body outgrows the file). */
export const SKILL_FILES: readonly SkillFile[] = [{ path: 'SKILL.md', text: skillMarkdown }]

/** Where a harness reads user-level skills from, relative to the home directory. */
export interface SkillTargetSpec {
  id: string
  label: string
  /** Path segments of the skills directory under `~`. */
  skillsDir: readonly string[]
  /** The harness is on this machine when any of these directories (under `~`) exists. */
  detect: readonly (readonly string[])[]
  /** Installed whether or not anything is detected: the shared folder every agent may read. */
  always?: boolean
}

/**
 * One skill, installed once where agents look for it (researched 2026-12-06 from each tool's
 * docs). `~/.agents/skills` is the open standard's shared folder: Codex, Cursor, Gemini CLI,
 * GitHub Copilot CLI, OpenCode, Windsurf/Devin and others read it, so the skill goes there
 * always. Two agents do not read it and get a copy in their own folder when they are on this
 * machine: Claude Code (`~/.claude/skills` only) and VS Code's Copilot agent
 * (`~/.copilot/skills`). Every copy is the same file, refreshed together.
 */
export const SKILL_TARGETS: readonly SkillTargetSpec[] = [
  {
    id: 'agents',
    label: 'Shared skills folder',
    skillsDir: ['.agents', 'skills'],
    detect: [['.agents']],
    always: true
  },
  {
    id: 'claude',
    label: 'Claude Code',
    skillsDir: ['.claude', 'skills'],
    // `~/.claude.json` alone is enough: Claude Code makes `~/.claude/` only once it needs it.
    detect: [['.claude'], ['.claude.json']]
  },
  {
    id: 'copilot',
    label: 'VS Code (Copilot)',
    skillsDir: ['.copilot', 'skills'],
    detect: [
      ['.config', 'Code'],
      ['AppData', 'Roaming', 'Code'],
      ['Library', 'Application Support', 'Code'],
      ['.vscode']
    ]
  }
]

/**
 * Folders earlier versions also wrote a copy into, one per agent. Those agents read the shared
 * folder now, so a copy there would only show the skill twice: an install or an update takes
 * Zenium's copy out of them (an edited copy stays).
 */
export const RETIRED_SKILL_TARGETS: readonly SkillTargetSpec[] = [
  { id: 'cursor', label: 'Cursor', skillsDir: ['.cursor', 'skills'], detect: [] },
  { id: 'codex', label: 'Codex', skillsDir: ['.codex', 'skills'], detect: [] },
  {
    id: 'opencode',
    label: 'OpenCode',
    skillsDir: ['.config', 'opencode', 'skills'],
    detect: []
  },
  { id: 'gemini', label: 'Gemini CLI', skillsDir: ['.gemini', 'skills'], detect: [] }
]

interface ManifestFile {
  path: string
  sha256: string
}

interface ManifestEntry {
  target: string
  dir: string
  files: ManifestFile[]
}

/** `zen/skills.json`: which app version wrote the installed copies, and what it wrote where. */
export interface SkillsManifest {
  version: string
  installed: ManifestEntry[]
}

export interface SkillInstallerOptions {
  /** The home directory the harnesses' folders are under (`os.homedir()`; a test's temp dir). */
  home?: string
  /** The app's version, stamped into every installed copy and recorded in the manifest. */
  version: string
  /** The profile's document store, for the manifest. */
  io: StoreIO
  /** The skill's files; the shipped ones unless a test brings its own. */
  files?: readonly SkillFile[]
  targets?: readonly SkillTargetSpec[]
  /** Folders earlier versions wrote to and this one takes its copies out of. */
  retired?: readonly SkillTargetSpec[]
}

/** Vite's `?raw` on the main bundle: the skill's text, for the tests that read what ships. */
export function shippedSkill(): string {
  return skillMarkdown
}

/**
 * Stamp the frontmatter's `metadata.version` with the app's version, so an installed copy says
 * which Zenium wrote it (the file in the repository carries the version of its last release).
 */
export function stampVersion(text: string, version: string): string {
  const end = frontmatterEnd(text)
  if (end < 0) return text
  const head = text.slice(0, end)
  const stamped = head.replace(/^(\s+version:\s*).*$/m, `$1${version}`)
  return stamped + text.slice(end)
}

/** Index just past the frontmatter's closing `---` line; -1 when the text has none. */
function frontmatterEnd(text: string): number {
  if (!text.startsWith('---\n')) return -1
  const close = text.indexOf('\n---\n', 4)
  return close < 0 ? -1 : close + '\n---\n'.length
}

/** The `metadata.version` of an installed copy, or null when the file has none. */
export function versionOf(text: string): string | null {
  const end = frontmatterEnd(text)
  if (end < 0) return null
  const m = /^\s+version:\s*(\S+)\s*$/m.exec(text.slice(0, end))
  return m ? m[1] : null
}

export function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

export { displayPath } from './displayPath'

/** The operation a failure sentence opens with: `Could not install: …`. */
export type SkillOperation = 'install' | 'remove' | 'refresh'

/** The Node error's `code` (`EACCES`), or null when the error carries none. */
function errorCode(error: unknown): string | null {
  const e = error as { code?: unknown } | null
  return e && typeof e.code === 'string' && e.code ? e.code : null
}

/**
 * Why a folder could not be written, in the words a row carries. `at` says whether the folder
 * follows an "at"; `code` is appended in brackets only when the words do not already say it.
 */
function reasonOf(
  error: unknown,
  operation: SkillOperation
): { text: string; at: boolean; code: string | null } {
  const code = errorCode(error)
  switch (code) {
    case 'EACCES':
    case 'EPERM':
      return {
        text: operation === 'remove' ? 'no permission to change' : 'no permission to write',
        at: false,
        code: null
      }
    case 'EROFS':
      return { text: 'the disk is read-only', at: true, code: null }
    case 'ENOSPC':
      return { text: 'the disk is full', at: true, code: null }
    case 'ENOTDIR':
    case 'EEXIST':
      return { text: 'something else is in the way', at: true, code: null }
    default:
      return {
        text: operation === 'remove' ? 'it could not be changed' : 'it could not be written',
        at: true,
        code
      }
  }
}

/**
 * The sentence a failed target shows – on its row and, as the first failure, on the status
 * line: `Could not install: no permission to write ~/.codex/skills/zenium-browser`. It names the
 * folder the row already names, never a temp file or an absolute path.
 */
export function failedAt(operation: SkillOperation, error: unknown, folder: string): string {
  const reason = reasonOf(error, operation)
  const where = `${reason.text}${reason.at ? ' at' : ''} ${folder}`
  return `Could not ${operation}: ${where}${reason.code ? ` (${reason.code})` : ''}`
}

/**
 * The sentence for the manifest that could not be written: the copies an install or refresh
 * wrote went again, so the folders and Zenium's record agree; a removal's copies are gone
 * already and only the record lags.
 */
export function failedToRecord(operation: SkillOperation, error: unknown): string {
  const reason = reasonOf(error, operation)
  const why = reason.code ?? reason.text
  const tail = operation === 'remove' ? '.' : '; the copies were removed again.'
  return `Could not ${operation}: Zenium could not save its record in its profile folder (${why})${tail}`
}

/** What one operation has to say: a note per target, and the first failure as the status line. */
class Outcome {
  readonly notes = new Map<string, string>()
  error: string | null = null

  fail(target: string, sentence: string): void {
    this.notes.set(target, sentence)
    this.error ??= sentence
  }
}

function sameFiles(a: readonly ManifestFile[], b: readonly ManifestFile[]): boolean {
  return (
    a.length === b.length && a.every((f, i) => f.path === b[i].path && f.sha256 === b[i].sha256)
  )
}

/**
 * The installer behind Settings → AI Agents → Agent skill. Every operation ends with a fresh
 * status; failures land in `status.error` (the first one, also a target's) and in that target's
 * `note` rather than being thrown, since the startup refresh runs unattended. When the manifest
 * cannot be written after copies were, those copies go again: the folders and Zenium's record
 * never disagree about what is installed.
 */
export class SkillInstaller implements AgentSkillsHost {
  private readonly home: string
  private readonly version: string
  private readonly io: StoreIO
  private readonly files: readonly SkillFile[]
  private readonly targets: readonly SkillTargetSpec[]
  private readonly retired: readonly SkillTargetSpec[]
  /** Operations run one after the other: a switch flipped twice must not race itself. */
  private chain: Promise<unknown> = Promise.resolve()

  constructor(options: SkillInstallerOptions) {
    this.home = options.home ?? homedir()
    this.version = options.version
    this.io = options.io
    this.files = options.files ?? SKILL_FILES
    this.targets = options.targets ?? SKILL_TARGETS
    this.retired = options.retired ?? (options.targets ? [] : RETIRED_SKILL_TARGETS)
  }

  status(options: { sync?: boolean } = {}): Promise<AgentSkillStatus> {
    return this.serial(async () => {
      const manifest = await this.readManifest()
      if (!(options.sync && manifest.installed.length && manifest.version !== this.version))
        return this.describe(manifest)
      // An update: every installed copy is rewritten once, then the manifest follows.
      const outcome = new Outcome()
      const written: ManifestEntry[] = []
      await this.retire(manifest)
      for (const entry of manifest.installed) {
        const spec = this.targets.find((t) => t.id === entry.target)
        if (!spec) continue
        try {
          const fresh = await this.writeSkill(this.skillDir(spec))
          if (!sameFiles(entry.files, fresh.files)) written.push({ ...entry, ...fresh })
          entry.dir = fresh.dir
          entry.files = fresh.files
        } catch (error) {
          outcome.fail(entry.target, failedAt('refresh', error, this.shownDir(spec)))
        }
      }
      manifest.version = this.version
      return this.record('refresh', manifest, written, outcome)
    })
  }

  install(targets?: readonly string[]): Promise<AgentSkillStatus> {
    return this.serial(async () => {
      const manifest = await this.readManifest()
      await this.retire(manifest)
      const outcome = new Outcome()
      const written: ManifestEntry[] = []
      for (const spec of await this.chosen(targets)) {
        try {
          const entry: ManifestEntry = {
            target: spec.id,
            ...(await this.writeSkill(this.skillDir(spec)))
          }
          const at = manifest.installed.findIndex((e) => e.target === spec.id)
          // What this operation changed on disk: a copy rewritten with the same bytes is already
          // in the record as it is.
          if (at < 0 || !sameFiles(manifest.installed[at].files, entry.files)) written.push(entry)
          if (at >= 0) manifest.installed[at] = entry
          else manifest.installed.push(entry)
        } catch (error) {
          outcome.fail(spec.id, failedAt('install', error, this.shownDir(spec)))
        }
      }
      manifest.version = this.version
      return this.record('install', manifest, written, outcome)
    })
  }

  uninstall(targets?: readonly string[]): Promise<AgentSkillStatus> {
    return this.serial(async () => {
      const manifest = await this.readManifest()
      const outcome = new Outcome()
      // None named: everything Zenium installed, a retired folder's copy too.
      const wanted =
        targets && targets.length ? new Set((await this.chosen(targets)).map((t) => t.id)) : null
      const keep: ManifestEntry[] = []
      for (const entry of manifest.installed) {
        if (wanted && !wanted.has(entry.target)) {
          keep.push(entry)
          continue
        }
        try {
          const left = await this.removeSkill(entry)
          if (left.length)
            outcome.notes.set(
              entry.target,
              `Left in place: ${left.join(', ')} – it was edited since Zenium installed it`
            )
        } catch (error) {
          outcome.fail(entry.target, failedAt('remove', error, displayPath(this.home, entry.dir)))
          keep.push(entry)
        }
      }
      manifest.installed = keep
      try {
        await this.writeManifest(manifest)
      } catch (error) {
        // The copies are gone and only the record lags: the rows read them as not installed
        // from the disk itself, so no note is needed – the status line says what is left.
        return this.describe(manifest, outcome.notes, failedToRecord('remove', error))
      }
      return this.describe(manifest, outcome.notes, outcome.error)
    })
  }

  // ---------------------------------------------------------------------------

  /**
   * Take Zenium's copies out of the folders it no longer writes (`RETIRED_SKILL_TARGETS`), when
   * they are still as Zenium wrote them; an edited copy stays and leaves the record.
   */
  private async retire(manifest: SkillsManifest): Promise<void> {
    if (!this.retired.length) return
    const ids = new Set(this.retired.map((t) => t.id))
    const keep: ManifestEntry[] = []
    for (const entry of manifest.installed) {
      if (!ids.has(entry.target) || this.targets.some((t) => t.id === entry.target)) {
        keep.push(entry)
        continue
      }
      await this.removeSkill(entry).catch(() => undefined)
    }
    manifest.installed = keep
  }

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.chain.then(fn, fn)
    this.chain = next.catch(() => undefined)
    return next
  }

  private skillDir(spec: SkillTargetSpec): string {
    return join(this.home, ...spec.skillsDir, SKILL_NAME)
  }

  /** The folder as the row shows it (`~/.codex/skills/zenium-browser`). */
  private shownDir(spec: SkillTargetSpec): string {
    return displayPath(this.home, this.skillDir(spec))
  }

  /**
   * Write the manifest after copies were written. When that fails, the copies this operation
   * changed go again – hash-matched, so one edited meanwhile stays – and the status reads from
   * the record still on disk with the reason on its status line; every rolled-back target is
   * simply not installed, with nothing else to say.
   */
  private async record(
    operation: 'install' | 'refresh',
    manifest: SkillsManifest,
    written: readonly ManifestEntry[],
    outcome: Outcome
  ): Promise<AgentSkillStatus> {
    try {
      await this.writeManifest(manifest)
    } catch (error) {
      for (const entry of written) await this.removeSkill(entry).catch(() => undefined)
      return this.describe(
        await this.readManifest(),
        outcome.notes,
        failedToRecord(operation, error)
      )
    }
    return this.describe(manifest, outcome.notes, outcome.error)
  }

  /** The named targets, or every detected one when none are named. */
  private async chosen(ids?: readonly string[]): Promise<SkillTargetSpec[]> {
    if (ids && ids.length) {
      const set = new Set(ids)
      return this.targets.filter((t) => set.has(t.id))
    }
    const out: SkillTargetSpec[] = []
    for (const spec of this.targets) if (spec.always || (await this.detected(spec))) out.push(spec)
    return out
  }

  private async detected(spec: SkillTargetSpec): Promise<boolean> {
    for (const segments of spec.detect) if (await exists(join(this.home, ...segments))) return true
    return false
  }

  /** Write every skill file under `dir` (real files, the version stamped) and hash what was written. */
  private async writeSkill(dir: string): Promise<{ dir: string; files: ManifestFile[] }> {
    const files: ManifestFile[] = []
    for (const file of this.files) {
      const text = stampVersion(file.text, this.version)
      const path = join(dir, ...file.path.split('/'))
      await fs.mkdir(dirname(path), { recursive: true })
      // A temp file renamed into place: a harness never reads a half-written skill.
      const tmp = `${path}.${process.pid}.tmp`
      await fs.writeFile(tmp, text, 'utf8')
      await fs.rename(tmp, path)
      files.push({ path: file.path, sha256: sha256(text) })
    }
    return { dir, files }
  }

  /**
   * Remove the files the manifest recorded, as long as their hash still matches – an edited
   * copy is the user's now and stays – then the directories they leave empty. Resolves with the
   * paths left behind.
   */
  private async removeSkill(entry: ManifestEntry): Promise<string[]> {
    const left: string[] = []
    for (const file of entry.files) {
      const path = join(entry.dir, ...file.path.split('/'))
      let current: string | null
      try {
        current = await fs.readFile(path, 'utf8')
      } catch {
        current = null
      }
      if (current === null) continue
      if (sha256(current) !== file.sha256) {
        left.push(file.path)
        continue
      }
      await fs.rm(path, { force: true })
    }
    // Deepest first, so `references/` goes before the skill directory; a directory that still
    // holds something (an edited copy, a user's file) is not ours to remove.
    const dirs = new Set<string>()
    for (const file of entry.files) {
      let d = dirname(join(entry.dir, ...file.path.split('/')))
      while (d.startsWith(entry.dir)) {
        dirs.add(d)
        if (d === entry.dir) break
        d = dirname(d)
      }
    }
    for (const d of [...dirs].sort((a, b) => b.length - a.length)) {
      await fs.rmdir(d).catch(() => undefined)
    }
    return left
  }

  private async describe(
    manifest: SkillsManifest,
    notes: Map<string, string> = new Map(),
    error: string | null = null
  ): Promise<AgentSkillStatus> {
    const targets: AgentSkillTarget[] = []
    for (const spec of this.targets) {
      const dir = this.skillDir(spec)
      const entry = manifest.installed.find((e) => e.target === spec.id)
      const skillPath = join(dir, 'SKILL.md')
      let onDisk: string | null
      try {
        onDisk = await fs.readFile(skillPath, 'utf8')
      } catch {
        onDisk = null
      }
      const installed = entry !== undefined && onDisk !== null
      let note = notes.get(spec.id) ?? null
      if (!note && !entry && onDisk !== null)
        note = 'A copy Zenium did not install is there; installing replaces it'
      targets.push({
        id: spec.id,
        label: spec.label,
        dir: displayPath(this.home, dir),
        detected: await this.detected(spec),
        installed,
        installedVersion: installed && onDisk !== null ? versionOf(onDisk) : null,
        note
      })
    }
    return { version: this.version, targets, error }
  }

  private async readManifest(): Promise<SkillsManifest> {
    try {
      const raw = this.io.read
        ? await this.io.read(SKILLS_MANIFEST)
        : this.io.readSync(SKILLS_MANIFEST)
      if (!raw) return { version: this.version, installed: [] }
      const parsed = JSON.parse(raw) as Partial<SkillsManifest>
      const installed = Array.isArray(parsed.installed)
        ? parsed.installed.filter(
            (e): e is ManifestEntry =>
              typeof e === 'object' &&
              e !== null &&
              typeof e.target === 'string' &&
              typeof e.dir === 'string' &&
              Array.isArray(e.files)
          )
        : []
      return { version: typeof parsed.version === 'string' ? parsed.version : '', installed }
    } catch {
      return { version: this.version, installed: [] }
    }
  }

  private async writeManifest(manifest: SkillsManifest): Promise<void> {
    if (!manifest.installed.length) {
      if (this.io.remove) await this.io.remove(SKILLS_MANIFEST)
      else
        await this.io.write(
          SKILLS_MANIFEST,
          JSON.stringify({ version: manifest.version, installed: [] })
        )
      return
    }
    await this.io.write(SKILLS_MANIFEST, JSON.stringify(manifest, null, 2))
  }
}

async function exists(path: string): Promise<boolean> {
  try {
    await fs.stat(path)
    return true
  } catch {
    return false
  }
}
