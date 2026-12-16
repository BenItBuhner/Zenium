import { isAbsolute, relative, sep } from 'node:path'

/** `~/.claude/skills/zenium-browser` for the rows, whatever the OS's separator. */
export function displayPath(home: string, dir: string): string {
  const rel = relative(home, dir)
  // Outside home – or on another drive, where `relative` answers the absolute path itself.
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) return dir
  return `~/${rel.split(sep).join('/')}`
}
