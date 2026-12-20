import { statSync } from 'node:fs'

/**
 * What each file looked like when the agent last read or wrote it. Before it edits a file, the tools compare this with the file
 * now: if the user (or a command) changed it in between, the edit is refused and the agent must read it again, so a change
 * made while the agent was working is never overwritten with text based on the old version.
 */
const stamps = new Map<string, string>()

const stampOf = (abs: string): string | null => {
  try {
    const s = statSync(abs)
    return s.isFile() ? `${s.mtimeMs}:${s.size}` : null
  } catch {
    return null
  }
}

export const noteFile = (abs: string) => {
  const s = stampOf(abs)
  if (s) stamps.set(abs, s)
  else stamps.delete(abs)
}

/** A message for the agent when the file changed since it last saw it, or null when it is fine to edit. A file it never read has no stamp and passes. */
export function staleMessage(abs: string, shown: string): string | null {
  const before = stamps.get(abs)
  if (before === undefined) return null
  const now = stampOf(abs)
  if (now === before) return null
  return `Error: '${shown}' changed since you last read it (someone else edited it). Read it again with read_file, then redo your edit.`
}

export const forgetStamps = () => stamps.clear()
