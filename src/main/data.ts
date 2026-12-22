import { existsSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const MARKER = 'clear-data.pending'

/** Everything derived from chats: the database, the files chats made, and what sits beside them. Settings, keys, memory, skills and plugins are not in here. */
const chatData = (dir: string) => ({
  history: [join(dir, 'pengy.db'), join(dir, 'pengy.db-wal'), join(dir, 'pengy.db-shm'), join(dir, 'attachments'), join(dir, 'shown'), join(dir, 'snapshots'), join(dir, 'spill'), join(dir, 'rejected-requests')],
  workspaces: [`${dir}-workspaces`]
})

function sizeOf(path: string): number {
  try {
    const st = statSync(path)
    if (!st.isDirectory()) return st.size
    return readdirSync(path).reduce((n, name) => n + sizeOf(join(path, name)), 0)
  } catch {
    return 0
  }
}

export function dataSizes(dir: string): { history: number; workspaces: number } {
  const d = chatData(dir)
  return { history: d.history.reduce((n, p) => n + sizeOf(p), 0), workspaces: d.workspaces.reduce((n, p) => n + sizeOf(p), 0) }
}

/** The database is open now, so the wipe waits for the next launch: this leaves a note, and `applyPendingClear` does the deleting before anything opens a file. */
export function scheduleClear(dir: string) {
  writeFileSync(join(dir, MARKER), String(Date.now()))
}

/** Call first thing at startup. Empties the workspaces folder but keeps the folder itself; folders the user linked live elsewhere and are never touched. */
export function applyPendingClear(dir: string): boolean {
  const marker = join(dir, MARKER)
  if (!existsSync(marker)) return false
  const d = chatData(dir)
  for (const p of d.history) rmSync(p, { recursive: true, force: true })
  for (const root of d.workspaces) {
    if (!existsSync(root)) continue
    for (const name of readdirSync(root)) rmSync(join(root, name), { recursive: true, force: true })
  }
  rmSync(marker, { force: true })
  return true
}
