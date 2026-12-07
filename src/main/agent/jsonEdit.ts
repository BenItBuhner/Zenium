import { findNodeAtLocation, parseTree } from 'jsonc-parser'
import type { Node, ParseError } from 'jsonc-parser'

/**
 * Smallest-possible edits to a JSON (or JSON-with-comments) settings file that belongs to
 * someone else: one property is added, replaced or taken out, and every other byte – the user's
 * comments, spacing, order, trailing commas – stays exactly where it was. `jsonc-parser` finds
 * the nodes; the text around them is spliced here, because its own `modify` re-formats the whole
 * object it touches.
 */

export type JsonPath = string[]

const PARSE = { allowTrailingComma: true, disallowComments: false }

export class JsonSyntaxError extends Error {}

export function parse(text: string): Node {
  const errors: ParseError[] = []
  const tree = parseTree(text, errors, PARSE)
  if (errors.length || !tree || tree.type !== 'object') throw new JsonSyntaxError('not JSON')
  return tree
}

export function find(text: string, path: JsonPath): Node | undefined {
  return findNodeAtLocation(parse(text), path)
}

function eolOf(text: string): string {
  return text.includes('\r\n') ? '\r\n' : '\n'
}

/** The indentation unit the file uses: a tab, or the smallest run of spaces before a key. */
function unitOf(text: string): string {
  if (/\n\t+"/.test(text)) return '\t'
  let best = 0
  for (const m of text.matchAll(/\n( +)"/g)) if (!best || m[1].length < best) best = m[1].length
  return ' '.repeat(best || 2)
}

/** The whitespace at the start of the line holding `offset`. */
function lineIndent(text: string, offset: number): string {
  const start = text.lastIndexOf('\n', offset - 1) + 1
  return /^[ \t]*/.exec(text.slice(start))![0]
}

/** `value` as JSON in the file's style, its first line at the cursor, the rest under `indent`. */
function render(value: unknown, indent: string, unit: string, eol: string): string {
  return JSON.stringify(value, null, unit)
    .split('\n')
    .map((line, i) => (i === 0 ? line : indent + line))
    .join(eol)
}

/** Nest `value` under the path's remaining keys: `['a','b'], v` → `{ a: { b: v } }`'s inside. */
function nest(keys: JsonPath, value: unknown): unknown {
  return keys.reduceRight<unknown>((v, k) => ({ [k]: v }), value)
}

/**
 * Set `path` to `value`. An existing value is replaced in place; a missing key is added as the
 * last property of the deepest object that exists, the objects in between created.
 */
export function setAt(text: string, path: JsonPath, value: unknown): string {
  const eol = eolOf(text)
  const unit = unitOf(text)
  const root = parse(text)
  const existing = findNodeAtLocation(root, path)
  if (existing) {
    const indent = lineIndent(text, existing.parent?.offset ?? existing.offset)
    const out = render(value, indent, unit, eol)
    return text.slice(0, existing.offset) + out + text.slice(existing.offset + existing.length)
  }
  // The deepest object on the path that exists.
  let depth = path.length - 1
  let container: Node | undefined
  for (; depth >= 0; depth--) {
    container = depth === 0 ? root : findNodeAtLocation(root, path.slice(0, depth))
    if (container) break
  }
  if (!container || container.type !== 'object')
    throw new JsonSyntaxError(`${path.slice(0, depth).join('.')} is not an object`)
  const key = path[depth]
  const inner = nest(path.slice(depth + 1), value)
  const props = container.children ?? []
  if (props.length) {
    const last = props[props.length - 1]
    const indent = lineIndent(text, props[0].offset)
    const sameLine = !text.slice(container.offset, props[0].offset).includes('\n')
    const lead = sameLine ? ' ' : eol + indent
    const prop = `,${lead}${JSON.stringify(key)}: ${render(inner, sameLine ? lineIndent(text, container.offset) : indent, unit, eol)}`
    const at = last.offset + last.length
    return text.slice(0, at) + prop + text.slice(at)
  }
  // An empty object: `{}` or `{ }` or `{\n}` (a comment inside is kept before the new key).
  const outer = lineIndent(text, container.offset)
  const indent = outer + unit
  const open = container.offset + 1
  const close = container.offset + container.length - 1
  const between = text.slice(open, close)
  const kept = between.trim() ? between.replace(/\s+$/, '') : ''
  const body = `${kept}${eol}${indent}${JSON.stringify(key)}: ${render(inner, indent, unit, eol)}${eol}${outer}`
  return text.slice(0, open) + body + text.slice(close)
}

/**
 * Take the property at `path` out, with the comma that joined it to its neighbour. The last
 * property of an object leaves `{}` behind (or the comments it held). Parents deeper than
 * `keepDepth` keys that are left empty go too – the objects Zenium created for the entry.
 */
export function removeAt(text: string, path: JsonPath, keepDepth = path.length): string {
  const node = find(text, path)
  if (!node || !node.parent || node.parent.type !== 'property') return text
  const prop = node.parent
  const obj = prop.parent!
  const props = obj.children ?? []
  const i = props.indexOf(prop)
  let out: string
  if (props.length === 1) {
    const open = obj.offset + 1
    const close = obj.offset + obj.length - 1
    const rest =
      text.slice(open, prop.offset) +
      text.slice(prop.offset + prop.length, close).replace(/^\s*,/, '')
    out = text.slice(0, open) + (rest.trim() ? rest : '') + text.slice(close)
  } else if (i > 0) {
    const prev = props[i - 1]
    out = text.slice(0, prev.offset + prev.length) + text.slice(prop.offset + prop.length)
  } else {
    out = text.slice(0, prop.offset) + text.slice(props[1].offset)
  }
  const parentPath = path.slice(0, -1)
  if (parentPath.length > keepDepth) {
    const parent = find(out, parentPath)
    if (parent?.type === 'object' && !(parent.children ?? []).length)
      return removeAt(out, parentPath, keepDepth)
  }
  return out
}

/** How many leading keys of `path` already exist as objects in `text` (0 to path.length - 1). */
export function existingDepth(text: string, path: JsonPath): number {
  const root = parse(text)
  let depth = 0
  for (let d = 1; d < path.length; d++) {
    const n = findNodeAtLocation(root, path.slice(0, d))
    if (!n || n.type !== 'object') break
    depth = d
  }
  return depth
}
