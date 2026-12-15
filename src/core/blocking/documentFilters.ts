/**
 * The filters of the enabled lists that apply to top-level documents, decided the way uBlock
 * Origin does: a network filter without a type option never blocks the document itself; only
 * `$document` (`$doc`) and `$all` filters do, `$important` blocks beat exceptions, and an
 * `@@…$document` exception whitelists the page and every request it makes. Ghostery's engine
 * folds `$all` into "any type", so the desktop decides navigations here and asks it only about
 * subresources; the Kotlin engine (`NetworkFilter.kt`) applies the same rule natively.
 *
 * Two forms. {@link DocumentFilters.parse} reads filter-list text; {@link DocumentFilters.serialize}
 * writes the accepted filters out as they were read – each line once, with what its parse
 * decided (its flags, where its pattern ends, the host it is anchored to, its domain options) –
 * and {@link DocumentFilters.deserialize} reads that back without parsing a line again, so a
 * host can parse the lists once off its main thread and adopt the result in milliseconds. A
 * pattern's predicate is compiled on first use in either form: a `||host…` pattern waits in the
 * host map for a navigation to its host, so a deserialise compiles nothing and a navigation
 * compiles only its own host's few patterns.
 */

import { hostnameOf } from './domain'
import { isCosmeticFilter } from './lists'
import { compileRegexFilter, compileUrlFilter, type UrlPredicate } from './urlFilter'

export interface DocumentMatch {
  action: 'block' | 'allow'
  /** The filter line that decided. */
  filter: string
}

interface DocumentFilter {
  line: string
  /** Index in `line` of the `$` that starts the options: the pattern is what comes before it. */
  patternEnd: number
  exception: boolean
  important: boolean
  /** `$match-case`: the pattern is matched case-sensitively. */
  caseSensitive: boolean
  /** `$domain=` / `$to=` hosts the filter is limited to, lowercased. */
  domains: string[] | null
  /** `$domain=~x` / `$denyallow=` hosts it never applies to. */
  excludedDomains: string[] | null
  /**
   * The hostname a `||host…` pattern is anchored to, lowercased – its bucket in the host map,
   * where a navigation finds it by the hostname's suffixes – or null for every other pattern.
   */
  host: string | null
  /**
   * The pattern the URL is tested against: a `urlFilter` or a `/regex/`. Null for a plain
   * `||host^` filter, which its host decides alone.
   */
  pattern: string | null
  /** `pattern` compiled, on first use ({@link testOf}). */
  test: UrlPredicate | null
}

/**
 * The serialised form's format number, in its header ({@link DocumentFilters.serialize}).
 * Bumped when the form's shape changes, so a blob an older build wrote is refused by
 * {@link DocumentFilters.deserialize} (the caller then parses the text) rather than read wrong.
 * 1: JSON, the lines and their columns; read back, the host index was sorted again on every
 * start (some 200 ms of the main process for the default lists). 2: binary, the index included.
 */
export const DOCUMENT_FILTERS_FORMAT = 2

/** The first four bytes of a binary serialised form: `ZDFB`. */
const FORM_MAGIC = 0x4246445a
/** Header: magic, format, filter count, host-anchored count, text bytes, domain-list bytes. */
const FORM_HEADER = 24

/** The flag bits of a serialised filter. */
const FLAG_EXCEPTION = 1
const FLAG_IMPORTANT = 2
const FLAG_CASE_SENSITIVE = 4
/** A plain `||host^` filter: its host decides alone, it has no pattern to test. */
const FLAG_HOST_ONLY = 8

const OPTIONS_RE = /^[~a-z0-9_-]+(=[^,]*)?(,\s*[~a-z0-9_-]+(=[^,]*)?)*$/i
const HOST_ONLY_RE = /^\|\|([a-z0-9](?:[a-z0-9.-]*[a-z0-9])?)\^?$/i
/**
 * A `||host` anchor with more pattern after the hostname – `||host/path`, `||host^x`,
 * `||host|`, `||host?q`, `||host:8080` – where the character after the hostname cannot be part
 * of one, so a URL the pattern matches has that hostname or one under it. `||host*` is not one
 * (`||example.com*` matches `example.community`), nor is `||host` cut short before a separator.
 */
const HOST_ANCHOR_RE = /^\|\|([a-z0-9](?:[a-z0-9.-]*[a-z0-9])?)(?=[/^|?:])/i
const DOCUMENT_TYPES = new Set(['document', 'doc', 'all'])
/** Options that make a line something other than a plain block or exception. */
const NOT_A_BLOCK = new Set([
  'csp',
  'removeparam',
  'queryprune',
  'redirect',
  'redirect-rule',
  'rewrite',
  'replace',
  'header',
  'permissions',
  'urltransform',
  'uritransform',
  'urlskip',
  'elemhide',
  'ehide',
  'generichide',
  'ghide',
  'specifichide',
  'shide',
  'genericblock',
  'popup',
  'popunder',
  'inline-script',
  'inline-font',
  'cname',
  'ipaddress'
])
const THIRD_PARTY = new Set(['third-party', '3p', 'strict3p'])
const FIRST_PARTY = new Set(['first-party', '1p', 'strict1p'])

/** Index of the `$` that starts the options, or -1 (a `$` inside a regular expression is skipped). */
export function optionsIndex(line: string): number {
  let i = line.lastIndexOf('$')
  while (i > 0) {
    if (i < line.length - 1 && OPTIONS_RE.test(line.slice(i + 1))) return i
    i = line.lastIndexOf('$', i - 1)
  }
  return -1
}

function hostMatches(host: string, domains: string[]): boolean {
  for (const d of domains) {
    if (
      host === d ||
      (host.length > d.length && host.endsWith(d) && host[host.length - d.length - 1] === '.')
    )
      return true
  }
  return false
}

function isRegexPattern(pattern: string): boolean {
  return pattern.length > 2 && pattern.startsWith('/') && pattern.endsWith('/')
}

function parseLine(raw: string): DocumentFilter | null {
  let line = raw.trim()
  if (!line || line.startsWith('!') || line.startsWith('[') || line.startsWith('#')) return null
  if (isCosmeticFilter(line)) return null
  const at = optionsIndex(line)
  if (at === -1) return null
  let exception = false
  if (line.startsWith('@@')) {
    exception = true
    line = line.slice(2)
  }
  const dollar = at - (exception ? 2 : 0)
  const pattern = line.slice(0, dollar)
  let forDocuments = false
  let important = false
  let caseSensitive = false
  let domains: string[] | null = null
  let excludedDomains: string[] | null = null
  for (const rawOption of line.slice(dollar + 1).split(',')) {
    let option = rawOption.trim()
    if (!option) continue
    const negated = option.startsWith('~')
    if (negated) option = option.slice(1)
    const eq = option.indexOf('=')
    const name = (eq === -1 ? option : option.slice(0, eq)).toLowerCase()
    const value = eq === -1 ? '' : option.slice(eq + 1)
    if (DOCUMENT_TYPES.has(name)) {
      if (negated) return null
      forDocuments = true
    } else if (name === 'badfilter' || NOT_A_BLOCK.has(name)) {
      return null
    } else if (THIRD_PARTY.has(name)) {
      // A document is its own initiator, so a third-party filter can never match it.
      if (!negated) return null
    } else if (FIRST_PARTY.has(name)) {
      if (negated) return null
    } else if (name === 'important') {
      important = true
    } else if (name === 'match-case') {
      caseSensitive = true
    } else if (name === 'domain' || name === 'from' || name === 'to') {
      for (const entry of value.split('|')) {
        const d = entry.trim().toLowerCase()
        if (!d) continue
        if (d.startsWith('~')) (excludedDomains ??= []).push(d.slice(1))
        else (domains ??= []).push(d)
      }
    } else if (name === 'denyallow') {
      for (const entry of value.split('|')) {
        const d = entry.trim().toLowerCase()
        if (d) (excludedDomains ??= []).push(d)
      }
    }
    // Other types (`script`, …) and method options neither add nor remove a document match.
  }
  if (!forDocuments) return null
  const hostOnly = HOST_ONLY_RE.exec(pattern)
  let host: string | null = null
  let kept: string | null = pattern
  let test: UrlPredicate | null = null
  if (hostOnly) {
    host = (hostOnly[1] ?? '').toLowerCase()
    kept = null
  } else if (isRegexPattern(pattern)) {
    // Compiled now: a regular expression that does not compile is not a filter.
    const re = compileRegexFilter(pattern.slice(1, -1), caseSensitive)
    if (!re) return null
    test = (url) => re.test(url)
  } else {
    const anchored = HOST_ANCHOR_RE.exec(pattern)
    if (anchored) host = (anchored[1] ?? '').toLowerCase()
  }
  return {
    line: raw.trim(),
    patternEnd: at,
    exception,
    important,
    caseSensitive,
    domains,
    excludedDomains,
    host,
    pattern: kept,
    test
  }
}

/**
 * The serialised form, little-endian like every machine Zenium runs on (a cache never moves
 * between machines): the {@link FORM_HEADER}, then the 32-bit columns – where each line starts
 * in the text (one more than there are lines), per line its pattern end and flag bits, the
 * host-anchored lines in host order – then the 16-bit column of anchor host lengths (padded to
 * four bytes), then every line in UTF-8 joined by newlines, then the few `$domain=`-style
 * option lists as JSON (`[index, domains, excludedDomains]`). Reading it back copies the
 * columns and decodes the text; nothing is parsed or sorted. The same filters always give the
 * same bytes.
 */
type SerialisedDomains = [index: number, domains: string[] | null, excludedDomains: string[] | null]

function isStringList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === 'string')
}

const isIndex = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0

/** The domain lists of a serialised form by filter index, or null when an entry is malformed. */
function domainsOf(
  entries: unknown,
  count: number
): Map<number, [string[] | null, string[] | null]> | null {
  if (!Array.isArray(entries)) return null
  const out = new Map<number, [string[] | null, string[] | null]>()
  for (const entry of entries as unknown[]) {
    if (!Array.isArray(entry) || entry.length !== 3) return null
    const [index, domains, excludedDomains] = entry as unknown[]
    if (!isIndex(index) || index >= count) return null
    if (domains !== null && !isStringList(domains)) return null
    if (excludedDomains !== null && !isStringList(excludedDomains)) return null
    out.set(index, [domains, excludedDomains])
  }
  return out
}

/** The most a filter's pattern may run to: where it ends shares a 32-bit word with the flags. */
const MAX_PATTERN_END = 0xffffff
/** The longest anchor host a filter may carry (a hostname is at most 253 characters). */
const MAX_HOST_LENGTH = 0xffff

/**
 * Two characters as a {@link DocumentFilters} rest key: both case folded, or 0 when either is
 * not plain – past ASCII, or one a pattern reads specially (`*`, `^`, `|`).
 */
function restKeyOf(a: number, b: number): number {
  const plain = (c: number): boolean => c > 0 && c < 128 && c !== 42 && c !== 94 && c !== 124
  if (!plain(a) || !plain(b)) return 0
  const fold = (c: number): number => (c >= 65 && c <= 90 ? c + 32 : c)
  return (fold(a) << 8) | fold(b)
}

/** `^`: any character but a letter, a digit, `_`, `-`, `.` and `%`. */
function isSeparator(c: number): boolean {
  return !(
    (c >= 48 && c <= 57) ||
    (c >= 65 && c <= 90) ||
    (c >= 97 && c <= 122) ||
    c === 95 ||
    c === 45 ||
    c === 46 ||
    c === 37
  )
}

/**
 * Where `host` (the URL's hostname, lowercase) ends in `url`, or -1 when the URL does not
 * spell it right after its `scheme://` (the compiled predicates decide then).
 */
function hostEndIn(url: string, host: string): number {
  const scheme = url.indexOf('://')
  if (scheme === -1) return -1
  const start = scheme + 3
  let end = url.length
  for (let i = start; i < url.length; i++) {
    const c = url.charCodeAt(i)
    if (c === 47 || c === 63 || c === 35) {
      end = i
      break
    }
  }
  // User info (`user@host`): the compiled expression reads such a URL its own way; leave it to it.
  const at = url.indexOf('@', start)
  if (at !== -1 && at < end) return -1
  if (start + host.length > end) return -1
  if (url.slice(start, start + host.length).toLowerCase() !== host) return -1
  return start + host.length
}

/** The filters' columns while a parse or a read collects them, before they are packed. */
class Collector {
  readonly lines: string[] = []
  readonly meta: number[] = []
  readonly hostLengths: number[] = []
  readonly domains = new Map<number, [string[] | null, string[] | null]>()
  readonly tests = new Map<number, UrlPredicate>()

  /** Add one filter by its line and what its parse decided; false when it cannot be packed. */
  add(
    line: string,
    flags: number,
    patternEnd: number,
    hostLength: number,
    domains: string[] | null,
    excludedDomains: string[] | null,
    test: UrlPredicate | null
  ): boolean {
    if (patternEnd > MAX_PATTERN_END || hostLength > MAX_HOST_LENGTH || line.includes('\n'))
      return false
    const index = this.lines.length
    this.lines.push(line)
    this.meta.push(patternEnd | (flags << 24))
    this.hostLengths.push(hostLength)
    if (domains || excludedDomains) this.domains.set(index, [domains, excludedDomains])
    if (test) this.tests.set(index, test)
    return true
  }
}

/** What a {@link DocumentFilters} is built from: a parse's collection or a serialised form. */
interface Packed {
  all: string
  starts: Uint32Array
  meta: Uint32Array
  hostLengths: Uint16Array
  /** The host index, when the form carries it; sorted from the lines otherwise. */
  hostOrder: Uint32Array | null
  domains: Map<number, [string[] | null, string[] | null]>
  tests: Map<number, UrlPredicate>
}

/**
 * The filters of the enabled lists that apply to top-level documents (see the module comment).
 *
 * Held packed: the default lists carry some 200,000 of them (URLhaus alone is most), and one
 * object per filter – its line, its pattern and host strings, a host-map entry – came to some
 * 60 MB of the main process's heap. Here every accepted line sits in ONE string, a filter is
 * its index, and the rest is typed arrays: where each line starts, its flags and where its
 * pattern ends, the length of the host its `||` anchors to, and the host-anchored filters'
 * indices sorted by that host, which a navigation searches by its hostname's suffixes. The
 * host, the pattern and the line are cut out of the one string when a navigation needs them;
 * a pattern's predicate is compiled on first use and kept.
 */
export class DocumentFilters {
  /** Every accepted line, in the order it was read, joined by newlines. */
  private readonly all: string
  /** Where line `i` starts in {@link all}; one more entry than there are lines. */
  private readonly starts: Uint32Array
  /** Per line: where its pattern ends (low 24 bits) and its flag bits (above them). */
  private readonly meta: Uint32Array
  /** Per line: the length of the hostname its `||` anchors to, 0 for none. */
  private readonly hostLengths: Uint16Array
  /** The host-anchored lines, sorted by their host, then by line order. */
  private readonly hostOrder: Uint32Array
  /**
   * Per host-anchored line: the first two characters after its host, case folded, as one
   * number – 0 when they are not two plain ASCII characters, or the line is `$match-case`. A
   * navigation skips at once every line of its host's bucket whose two differ from the URL's.
   */
  private readonly restKeys: Uint16Array
  /** The lines no hostname anchors, in line order: tested against every navigation. */
  private readonly patterns: Uint32Array
  /** `$domain=`-style lists of the few filters that have them, by line. */
  private readonly domains: Map<number, [string[] | null, string[] | null]>
  /** Compiled pattern predicates, by line. */
  private readonly tests: Map<number, UrlPredicate>

  static readonly EMPTY: DocumentFilters = DocumentFilters.collected(new Collector())

  /** The packed form of what a parse collected; the host index is sorted here. */
  private static collected(c: Collector): DocumentFilters {
    const count = c.lines.length
    const starts = new Uint32Array(count + 1)
    let at = 0
    for (let i = 0; i < count; i++) {
      starts[i] = at
      at += (c.lines[i] ?? '').length + 1
    }
    starts[count] = at
    return new DocumentFilters({
      all: c.lines.join('\n'),
      starts,
      meta: Uint32Array.from(c.meta),
      hostLengths: Uint16Array.from(c.hostLengths),
      hostOrder: null,
      domains: c.domains,
      tests: c.tests
    })
  }

  private constructor(p: Packed) {
    const count = p.meta.length
    this.all = p.all
    this.starts = p.starts
    this.meta = p.meta
    this.hostLengths = p.hostLengths
    this.domains = p.domains
    this.tests = p.tests
    this.restKeys = new Uint16Array(count)
    let anchored = 0
    for (let i = 0; i < count; i++) {
      if (this.hostLengths[i] === 0) continue
      anchored++
      if ((this.flags(i) & (FLAG_HOST_ONLY | FLAG_CASE_SENSITIVE)) !== 0) continue
      const from = this.bodyStart(i) + 2 + (this.hostLengths[i] ?? 0)
      if (from + 2 > (this.starts[i] ?? 0) + this.patternEnd(i)) continue
      this.restKeys[i] = restKeyOf(this.all.charCodeAt(from), this.all.charCodeAt(from + 1))
    }
    this.patterns = new Uint32Array(count - anchored)
    for (let i = 0, k = 0; i < count; i++) if (this.hostLengths[i] === 0) this.patterns[k++] = i
    if (p.hostOrder) {
      this.hostOrder = p.hostOrder
    } else {
      const keys: string[] = []
      const order: number[] = []
      for (let i = 0; i < count; i++) {
        keys.push(this.hostLengths[i] === 0 ? '' : this.hostAt(i))
        if (this.hostLengths[i] !== 0) order.push(i)
      }
      order.sort((a, b) => {
        const ka = keys[a] ?? ''
        const kb = keys[b] ?? ''
        return ka < kb ? -1 : ka > kb ? 1 : a - b
      })
      this.hostOrder = Uint32Array.from(order)
    }
  }

  private flags(i: number): number {
    return (this.meta[i] ?? 0) >>> 24
  }

  private patternEnd(i: number): number {
    return (this.meta[i] ?? 0) & MAX_PATTERN_END
  }

  /** Line `i` as it was read. */
  private lineAt(i: number): string {
    return this.all.slice(this.starts[i] ?? 0, (this.starts[i + 1] ?? 1) - 1)
  }

  /** Where line `i`'s pattern starts: after the `@@` of an exception. */
  private bodyStart(i: number): number {
    return (this.starts[i] ?? 0) + ((this.flags(i) & FLAG_EXCEPTION) !== 0 ? 2 : 0)
  }

  /** The hostname line `i`'s `||` anchors to, lowercased (the line must have one). */
  private hostAt(i: number): string {
    const from = this.bodyStart(i) + 2
    return this.all.slice(from, from + (this.hostLengths[i] ?? 0)).toLowerCase()
  }

  private applies(i: number, host: string): boolean {
    const options = this.domains.get(i)
    if (!options) return true
    const [domains, excludedDomains] = options
    if (excludedDomains && hostMatches(host, excludedDomains)) return false
    if (domains && !hostMatches(host, domains)) return false
    return true
  }

  /**
   * Whether the rest of host-anchored line `i`'s pattern – what follows its `||host` – matches
   * `url` from `at`, where the URL's hostname ends; null when the rest is not one this walk
   * reads (a `*`, a character past ASCII), and the compiled predicate decides instead. It reads
   * the pattern the way {@link compileUrlFilter}'s expression does: characters literal (case
   * folded unless `$match-case`), `^` a separator character or the end, a final `|` the end, and
   * nothing more needed once the pattern runs out. The URL's host already matched the anchor (its
   * bucket is the hostname or one of its parents), so the pattern goes on right after it: no
   * expression to compile or keep for each of a big bucket's thousands of paths.
   */
  private restMatches(i: number, url: string, at: number): boolean | null {
    const caseSensitive = (this.flags(i) & FLAG_CASE_SENSITIVE) !== 0
    const end = (this.starts[i] ?? 0) + this.patternEnd(i)
    if (caseSensitive) {
      // `$match-case` holds for the host too: it must be spelled as the URL spells it.
      const hostLength = this.hostLengths[i] ?? 0
      const from = this.bodyStart(i) + 2
      for (let k = 0; k < hostLength; k++)
        if (this.all.charCodeAt(from + k) !== url.charCodeAt(at - hostLength + k)) return false
    }
    let p = at
    for (let k = this.bodyStart(i) + 2 + (this.hostLengths[i] ?? 0); k < end; k++) {
      let c = this.all.charCodeAt(k)
      if (c === 42 || c > 127) return null // `*`, or past ASCII
      if (c === 94) {
        // `^`: a separator, or the end of the URL (which every later `^` also matches).
        if (p >= url.length) continue
        if (!isSeparator(url.charCodeAt(p))) return false
        p++
        continue
      }
      if (c === 124 && k === end - 1) return p >= url.length // a final `|`
      if (p >= url.length) return false
      let u = url.charCodeAt(p)
      if (!caseSensitive) {
        if (c >= 65 && c <= 90) c += 32
        if (u >= 65 && u <= 90) u += 32
      }
      if (c !== u) return false
      p++
    }
    return true
  }

  /**
   * Whether line `i`, found by its host or among the patterns, matches `url` (its host already
   * did). A host-anchored pattern is walked in place where it can be ({@link restMatches});
   * otherwise its predicate is compiled the first time it is asked for and kept. A `/regex/` a
   * serialised form carries that does not compile matches nothing rather than throwing into a
   * navigation.
   */
  private matches(i: number, url: string, restAt: number): boolean {
    const flags = this.flags(i)
    if ((flags & FLAG_HOST_ONLY) !== 0) return true
    if (restAt >= 0 && (this.hostLengths[i] ?? 0) !== 0) {
      const walked = this.restMatches(i, url, restAt)
      if (walked !== null) return walked
    }
    let test = this.tests.get(i)
    if (!test) {
      const pattern = this.all.slice(this.bodyStart(i), (this.starts[i] ?? 0) + this.patternEnd(i))
      const caseSensitive = (flags & FLAG_CASE_SENSITIVE) !== 0
      if (isRegexPattern(pattern)) {
        const re = compileRegexFilter(pattern.slice(1, -1), caseSensitive)
        test = re ? (u: string) => re.test(u) : () => false
      } else {
        test = compileUrlFilter(pattern, caseSensitive)
      }
      this.tests.set(i, test)
    }
    return test(url)
  }

  /** The first entry of {@link hostOrder} whose host is not below `key`. */
  private lowerBound(key: string): number {
    let lo = 0
    let hi = this.hostOrder.length
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if (this.hostAt(this.hostOrder[mid] ?? 0) < key) lo = mid + 1
      else hi = mid
    }
    return lo
  }

  /**
   * The accepted filters as bytes (the binary form described at {@link FORM_HEADER}'s layout
   * note, `SerialisedDomains`), for {@link deserialize}. The same lines give the same bytes, so
   * a digest can name the result; a parse and the form it was read back from write the same
   * bytes.
   */
  serialize(): Uint8Array {
    const count = this.size
    const anchored = this.hostOrder.length
    const encoder = new TextEncoder()
    const text = encoder.encode(this.all)
    const entries: SerialisedDomains[] = [...this.domains.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([i, [domains, excluded]]) => [i, domains, excluded])
    const domains = encoder.encode(JSON.stringify(entries))
    const words = 2 * count + 1 + anchored
    const halves = count + (count % 2)
    const size = FORM_HEADER + 4 * words + 2 * halves + text.length + domains.length
    const out = new Uint8Array(size)
    const view = new DataView(out.buffer)
    ;[FORM_MAGIC, DOCUMENT_FILTERS_FORMAT, count, anchored, text.length, domains.length].forEach(
      (v, k) => view.setUint32(4 * k, v, true)
    )
    let at = FORM_HEADER
    for (const column of [this.starts, this.meta, this.hostOrder]) {
      for (let i = 0; i < column.length; i++) view.setUint32(at + 4 * i, column[i] ?? 0, true)
      at += 4 * column.length
    }
    for (let i = 0; i < count; i++) view.setUint16(at + 2 * i, this.hostLengths[i] ?? 0, true)
    at += 2 * halves
    out.set(text, at)
    out.set(domains, at + text.length)
    return out
  }

  /**
   * The filters {@link serialize} wrote, read back without parsing a line or sorting the host
   * index: the same lines in the same order, deciding the same. Throws on bytes that are not a
   * serialised form, on another {@link DOCUMENT_FILTERS_FORMAT} (a blob another build wrote,
   * format 1's JSON included), and on a form whose columns do not describe filters: the caller
   * falls back to {@link parse} of the text it keeps beside the bytes.
   */
  static deserialize(bytes: Uint8Array): DocumentFilters {
    const refuse = (format: unknown): Error =>
      new Error(
        `document filters: format ${JSON.stringify(format)}, this build reads ${DOCUMENT_FILTERS_FORMAT}`
      )
    if (bytes[0] === 0x5b) {
      // Format 1 was a JSON array headed by its format number.
      const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes))
      if (!Array.isArray(parsed) || parsed.length === 0)
        throw new Error('document filters: not a serialised form')
      throw refuse(parsed[0])
    }
    if (bytes.length < FORM_HEADER) throw new Error('document filters: not a serialised form')
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    const header = (k: number): number => view.getUint32(4 * k, true)
    if (header(0) !== FORM_MAGIC) throw new Error('document filters: not a serialised form')
    if (header(1) !== DOCUMENT_FILTERS_FORMAT) throw refuse(header(1))
    const malformed = (): Error => new Error('document filters: malformed form')
    const [count, anchored, textLength, domainsLength] = [
      header(2),
      header(3),
      header(4),
      header(5)
    ]
    const halves = count + (count % 2)
    const words = 2 * count + 1 + anchored
    if (bytes.length !== FORM_HEADER + 4 * words + 2 * halves + textLength + domainsLength)
      throw malformed()
    // Copies, not views: the bytes can go once they are read.
    const column32 = (at: number, n: number): Uint32Array =>
      new Uint32Array(bytes.buffer.slice(bytes.byteOffset + at, bytes.byteOffset + at + 4 * n))
    let at = FORM_HEADER
    const starts = column32(at, count + 1)
    const meta = column32((at += 4 * (count + 1)), count)
    const hostOrder = column32((at += 4 * count), anchored)
    at += 4 * anchored
    const hostLengths = new Uint16Array(
      bytes.buffer.slice(bytes.byteOffset + at, bytes.byteOffset + at + 2 * count)
    )
    at += 2 * halves
    let all: string
    let entries: unknown
    try {
      const decoder = new TextDecoder('utf-8', { fatal: true })
      all = decoder.decode(bytes.subarray(at, at + textLength))
      entries = JSON.parse(decoder.decode(bytes.subarray(at + textLength)))
    } catch {
      throw malformed()
    }
    // The columns must describe filters: lines that end where the next starts, with no newline
    // inside; flags and offsets that fit the line; a host index of distinct anchored lines.
    if (starts[0] !== 0 || starts[count] !== (count === 0 ? 0 : all.length + 1)) throw malformed()
    let newlines = 0
    for (let k = all.indexOf('\n'); k !== -1; k = all.indexOf('\n', k + 1)) newlines++
    if (newlines !== Math.max(0, count - 1)) throw malformed()
    let hosts = 0
    for (let i = 0; i < count; i++) {
      const from = starts[i] ?? 0
      const length = (starts[i + 1] ?? 0) - from - 1
      if (length < 0 || (i < count - 1 && all.charCodeAt(from + length) !== 10)) throw malformed()
      const flag = (meta[i] ?? 0) >>> 24
      const patternEnd = (meta[i] ?? 0) & MAX_PATTERN_END
      const hostLength = hostLengths[i] ?? 0
      const start = (flag & FLAG_EXCEPTION) !== 0 ? 2 : 0
      if (flag > 15 || patternEnd < start || patternEnd > length) throw malformed()
      // A host sits after the `||`; a pattern without one may be as short as `a`, `*` or nothing.
      if (hostLength !== 0 && 2 + hostLength > patternEnd - start) throw malformed()
      if ((flag & FLAG_HOST_ONLY) !== 0 && hostLength === 0) throw malformed()
      if (hostLength !== 0) hosts++
    }
    if (hosts !== anchored) throw malformed()
    const seen = new Uint8Array(count)
    for (const i of hostOrder) {
      if (i >= count || hostLengths[i] === 0 || seen[i]) throw malformed()
      seen[i] = 1
    }
    const domains = domainsOf(entries, count)
    if (!domains) throw malformed()
    return new DocumentFilters({
      all,
      starts,
      meta,
      hostLengths,
      hostOrder,
      domains,
      tests: new Map()
    })
  }

  /** Parse the document-level filters out of filter-list text (one or more lists). */
  static parse(texts: Iterable<string>): DocumentFilters {
    const list = [...texts]
    const badfilters = new Set<string>()
    for (const text of list) {
      if (!text.includes('badfilter')) continue
      for (const line of text.split('\n')) {
        const t = line.trim()
        if (!t.includes('badfilter')) continue
        const at = optionsIndex(t)
        if (at === -1) continue
        const kept = t
          .slice(at + 1)
          .split(',')
          .filter((o) => o.trim() !== 'badfilter')
        badfilters.add(kept.length ? `${t.slice(0, at + 1)}${kept.join(',')}` : t.slice(0, at))
      }
    }
    const c = new Collector()
    for (const text of list) {
      for (const line of text.split('\n')) {
        const t = line.trim()
        // Document filters always carry options.
        if (!t.includes('$') || (badfilters.size && badfilters.has(t))) continue
        const f = parseLine(t)
        if (!f) continue
        const flags =
          (f.exception ? FLAG_EXCEPTION : 0) |
          (f.important ? FLAG_IMPORTANT : 0) |
          (f.caseSensitive ? FLAG_CASE_SENSITIVE : 0) |
          (f.pattern === null ? FLAG_HOST_ONLY : 0)
        c.add(
          f.line,
          flags,
          f.patternEnd,
          f.host === null ? 0 : f.host.length,
          f.domains,
          f.excludedDomains,
          f.test
        )
      }
    }
    return DocumentFilters.collected(c)
  }

  get size(): number {
    return this.meta.length
  }

  /** The accepted lines, in the order they were read, so a host can cache them. */
  get lines(): string[] {
    return this.size === 0 ? [] : this.all.split('\n')
  }

  /** {@link lines} joined by newlines: what a host caches beside the serialised form. */
  get text(): string {
    return this.all
  }

  /** Every filter that applies to `url`, host matches first (the longest suffix first). */
  private matching(url: string, exceptionsOnly: boolean): number[] {
    const host = hostnameOf(url) ?? ''
    const found: number[] = []
    const restAt = host ? hostEndIn(url, host) : -1
    const urlKey =
      restAt >= 0 && restAt + 2 <= url.length
        ? restKeyOf(url.charCodeAt(restAt), url.charCodeAt(restAt + 1))
        : 0
    const take = (i: number): void => {
      if (exceptionsOnly && (this.flags(i) & FLAG_EXCEPTION) === 0) return
      if (this.applies(i, host) && this.matches(i, url, restAt)) found.push(i)
    }
    if (host && this.hostOrder.length) {
      let start = 0
      for (;;) {
        const key = start === 0 ? host : host.slice(start)
        // The entries whose host is `key`: from the first not below it to the first not below
        // `key` + U+0000, the least string above it (a longer host sorts after its prefix).
        const first = this.lowerBound(key)
        const after = first < this.hostOrder.length ? this.lowerBound(`${key}\u0000`) : first
        for (let k = first; k < after; k++) {
          const i = this.hostOrder[k] ?? 0
          // Two plain characters must be the URL's two (a key of 0 cannot be told apart).
          const key2 = this.restKeys[i] ?? 0
          if (key2 !== 0 && restAt >= 0 && key2 !== urlKey) continue
          take(i)
        }
        const dot = host.indexOf('.', start)
        if (dot === -1) break
        start = dot + 1
      }
    }
    for (const i of this.patterns) take(i)
    return found
  }

  /** The verdict for a navigation to `url`, or null when no document filter applies. */
  decide(url: string): DocumentMatch | null {
    if (this.size === 0) return null
    const found = this.matching(url, false)
    if (found.length === 0) return null
    const blocking = (i: number): boolean => (this.flags(i) & FLAG_EXCEPTION) === 0
    const important = found.find((i) => blocking(i) && (this.flags(i) & FLAG_IMPORTANT) !== 0)
    if (important !== undefined) return { action: 'block', filter: this.lineAt(important) }
    const exception = found.find((i) => !blocking(i))
    if (exception !== undefined) return { action: 'allow', filter: this.lineAt(exception) }
    const block = found[0]
    return block === undefined ? null : { action: 'block', filter: this.lineAt(block) }
  }

  /** The `@@…$document` exception that whitelists the page at `documentUrl`, or null. */
  exception(documentUrl: string): string | null {
    if (this.size === 0) return null
    const found = this.matching(documentUrl, true)
    return found[0] === undefined ? null : this.lineAt(found[0])
  }
}
