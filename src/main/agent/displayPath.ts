import { relative, sep } from 'node:path'

/** `~/.claude/skills/zenium-browser` for the rows, whatever the OS's separator. */
export function displayPath(home: string, dir: string): string {
  const rel = relative(home, dir)
  if (!rel || rel.startsWith('..')) return dir
  return `~/${rel.split(sep).join('/')}`
}
