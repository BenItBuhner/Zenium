/**
 * Just enough TOML to own one table in somebody else's file: Codex's `~/.codex/config.toml`
 * holds the user's whole Codex setup, comments and all, and Zenium may only touch its own
 * `[mcp_servers.zenium]` table (and any `[mcp_servers.zenium.<sub>]` tables under it). Every
 * other byte of the file is kept as it was – no parse and re-print, which would drop comments
 * and reorder keys.
 *
 * The scan is line based: a table header is a line that starts with `[` outside a multi-line
 * string; a table runs until the next header. Dotted keys are compared after unquoting each
 * part, so `[mcp_servers."zenium"]` is the same table.
 */

export interface TomlTable {
  /** The header's key, unquoted parts joined with `.`; null for the root (before any header). */
  key: string | null
  /** First line (the header) and one past the last line of the table, in `lines` indices. */
  start: number
  end: number
  /** `[[…]]`: one element of an array of tables. */
  array: boolean
}

/** Split a dotted TOML key into its parts, unquoting `"…"` and `'…'` parts. */
export function splitKey(raw: string): string[] {
  const parts: string[] = []
  let i = 0
  const s = raw.trim()
  while (i < s.length) {
    while (s[i] === ' ' || s[i] === '\t') i++
    let part = ''
    if (s[i] === '"') {
      i++
      while (i < s.length && s[i] !== '"') {
        if (s[i] === '\\' && i + 1 < s.length) {
          part += s[i + 1]
          i += 2
          continue
        }
        part += s[i++]
      }
      i++
    } else if (s[i] === "'") {
      i++
      while (i < s.length && s[i] !== "'") part += s[i++]
      i++
    } else {
      while (i < s.length && s[i] !== '.' && s[i] !== ' ' && s[i] !== '\t') part += s[i++]
    }
    parts.push(part)
    while (s[i] === ' ' || s[i] === '\t') i++
    if (s[i] === '.') i++
  }
  return parts
}

const HEADER = /^\s*(\[\[?)\s*(.+?)\s*(\]\]?)\s*(#.*)?$/

/** The file's tables in order, the root first (its `key` null). */
export function scanTables(lines: readonly string[]): TomlTable[] {
  const tables: TomlTable[] = [{ key: null, start: 0, end: lines.length, array: false }]
  let inMulti: '"""' | "'''" | null = null
  for (let n = 0; n < lines.length; n++) {
    const line = lines[n]
    if (inMulti) {
      if (count(line, inMulti) % 2 === 1) inMulti = null
      continue
    }
    const m = HEADER.exec(line)
    if (m && (m[1] === '[' || m[1] === '[[') && m[1].length === m[3].length) {
      tables[tables.length - 1].end = n
      tables.push({
        key: splitKey(m[2]).join('.'),
        start: n,
        end: lines.length,
        array: m[1] === '[['
      })
      continue
    }
    for (const q of ['"""', "'''"] as const) {
      if (count(line, q) % 2 === 1) {
        inMulti = q
        break
      }
    }
  }
  return tables
}

function count(line: string, needle: string): number {
  let c = 0
  for (let i = line.indexOf(needle); i >= 0; i = line.indexOf(needle, i + needle.length)) c++
  return c
}

/** Whether `key` is `table` or a table under it (`mcp_servers.zenium.env`). */
function owned(key: string | null, table: string): boolean {
  return key !== null && (key === table || key.startsWith(`${table}.`))
}

function eolOf(text: string): string {
  return text.includes('\r\n') ? '\r\n' : '\n'
}

/**
 * The text of `table` and its sub-tables as they stand, trimmed and with `\n` line ends; null
 * when the file has none of them. What Zenium compares against what it wrote.
 */
export function readTable(text: string, table: string): string | null {
  const lines = text.split(/\r?\n/)
  const blocks = scanTables(lines)
    .filter((t) => owned(t.key, table))
    .map((t) => lines.slice(t.start, t.end).join('\n').trim())
  return blocks.length ? blocks.join('\n\n') : null
}

/**
 * Whether the file defines `table` some other way than by its own header: an inline table
 * (`zenium = { … }` under `[mcp_servers]`) or dotted keys (`mcp_servers.zenium.command = …`).
 * Zenium will not add a second definition beside it – TOML forbids it and Codex would refuse
 * the whole file.
 */
export function definedInline(text: string, table: string): boolean {
  const lines = text.split(/\r?\n/)
  const parts = splitKey(table)
  for (const t of scanTables(lines)) {
    if (t.array || owned(t.key, table)) continue
    const prefix = t.key === null ? [] : splitKey(t.key)
    // Only tables that are ancestors of `table` can name it with a relative key.
    if (prefix.length >= parts.length || prefix.some((p, i) => p !== parts[i])) continue
    const rest = parts.slice(prefix.length)
    for (let n = t.key === null ? t.start : t.start + 1; n < t.end; n++) {
      const m = /^\s*([^=#[]+?)\s*=/.exec(lines[n])
      if (!m) continue
      const key = splitKey(m[1])
      if (key.length >= rest.length && rest.every((p, i) => p === key[i])) return true
    }
  }
  return false
}

/**
 * Replace `table` (and its sub-tables) with `block`, or add `block` at the end when the file has
 * none. The first owned table's place is kept, so the entry does not move on every update.
 * Line ends follow the file's own.
 */
export function writeTable(text: string, table: string, block: string): string {
  const eol = eolOf(text)
  const lines = text.split(/\r?\n/)
  const tables = scanTables(lines).filter((t) => owned(t.key, table))
  const blockLines = block.trim().split('\n')
  if (!tables.length) {
    const body = text.replace(/(\r?\n)*$/, '')
    const sep = body.length ? `${eol}${eol}` : ''
    return `${body}${sep}${blockLines.join(eol)}${eol}`
  }
  const out: string[] = []
  let n = 0
  tables.forEach((t, i) => {
    out.push(...lines.slice(n, t.start))
    if (i === 0) {
      out.push(...blockLines)
      // Keep the blank line that separated the old table from the next one.
      const tail = lines.slice(t.start, t.end)
      let blanks = 0
      for (let k = tail.length - 1; k > 0 && tail[k].trim() === ''; k--) blanks++
      for (let k = 0; k < blanks; k++) out.push('')
    }
    n = t.end
  })
  out.push(...lines.slice(n))
  return out.join(eol)
}

/** Take `table` and its sub-tables out, with the blank lines that led into them. */
export function removeTable(text: string, table: string): string {
  const eol = eolOf(text)
  const lines = text.split(/\r?\n/)
  const tables = scanTables(lines).filter((t) => owned(t.key, table))
  if (!tables.length) return text
  const drop = new Set<number>()
  for (const t of tables) for (let n = t.start; n < t.end; n++) drop.add(n)
  // The blank lines just before a removed table go with it.
  for (const t of tables)
    for (let n = t.start - 1; n >= 0 && lines[n].trim() === ''; n--) drop.add(n)
  const kept = lines.filter((_, n) => !drop.has(n))
  const body = kept.join(eol).replace(/(\r?\n)*$/, '')
  return body.length ? `${body}${eol}` : ''
}

/** A TOML basic string: `"C:\\Users\\me\\Zenium.exe"`. */
export function tomlString(value: string): string {
  let out = '"'
  for (const ch of value) {
    const c = ch.codePointAt(0) ?? 0
    if (ch === '"') out += '\\"'
    else if (ch === '\\') out += '\\\\'
    else if (ch === '\n') out += '\\n'
    else if (ch === '\r') out += '\\r'
    else if (ch === '\t') out += '\\t'
    else if (c < 0x20 || c === 0x7f) out += `\\u${c.toString(16).padStart(4, '0')}`
    else out += ch
  }
  return `${out}"`
}
