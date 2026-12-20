import { MemorySaver, type BaseCheckpointSaver } from '@langchain/langgraph'
import type { DatabaseSync } from 'node:sqlite'

type Row = Record<string, any>
const buf = (b: Uint8Array) => Buffer.from(b)
const u8 = (b: Uint8Array) => new Uint8Array(b)

/**
 * LangGraph checkpointer that survives restarts. It subclasses MemorySaver (so every read path and
 * the serializer stay upstream's) and writes each checkpoint / pending write through to SQLite,
 * then rebuilds the in-memory maps on startup. Uses the built-in node:sqlite, so no native module.
 */
export class SqliteSaver extends MemorySaver {
  constructor(private db: DatabaseSync) {
    super()
    db.exec(`
      CREATE TABLE IF NOT EXISTS lg_checkpoints (
        thread TEXT NOT NULL, ns TEXT NOT NULL, id TEXT NOT NULL,
        checkpoint BLOB NOT NULL, metadata BLOB NOT NULL, parent TEXT,
        PRIMARY KEY (thread, ns, id)
      );
      CREATE TABLE IF NOT EXISTS lg_writes (
        thread TEXT NOT NULL, ns TEXT NOT NULL, checkpoint_id TEXT NOT NULL,
        task_id TEXT NOT NULL, idx INTEGER NOT NULL, channel TEXT NOT NULL, value BLOB NOT NULL, path TEXT NOT NULL,
        PRIMARY KEY (thread, ns, checkpoint_id, task_id, idx)
      );
    `)
    this.hydrate()
  }

  private hydrate() {
    for (const r of this.db.prepare('SELECT * FROM lg_checkpoints').all() as Row[]) {
      const t = (this.storage[r.thread] ??= Object.create(null))
      const n = (t[r.ns] ??= Object.create(null))
      n[r.id] = [u8(r.checkpoint), u8(r.metadata), r.parent ?? undefined]
    }
    for (const r of this.db.prepare('SELECT * FROM lg_writes').all() as Row[]) {
      const key = JSON.stringify([r.thread, r.ns, r.checkpoint_id])
      const w = (this.writes[key] ??= Object.create(null))
      w[`${r.task_id},${r.idx}`] = [r.task_id, r.channel, u8(r.value), r.path]
    }
  }

  override async put(config: any, checkpoint: any, metadata: any) {
    const out = await super.put(config, checkpoint, metadata)
    const thread = config.configurable.thread_id as string
    const ns = (config.configurable.checkpoint_ns ?? '') as string
    const [c, m, parent] = this.storage[thread][ns][checkpoint.id] as [Uint8Array, Uint8Array, string | undefined]
    this.db.prepare('INSERT OR REPLACE INTO lg_checkpoints (thread, ns, id, checkpoint, metadata, parent) VALUES (?,?,?,?,?,?)').run(thread, ns, checkpoint.id, buf(c), buf(m), parent ?? null)
    return out
  }

  override async putWrites(config: any, writes: any, taskId: string, taskPath?: string) {
    await super.putWrites(config, writes, taskId, taskPath)
    const thread = config.configurable.thread_id as string
    const ns = (config.configurable.checkpoint_ns ?? '') as string
    const cid = config.configurable.checkpoint_id as string
    const stored = this.writes[JSON.stringify([thread, ns, cid])] ?? {}
    const ins = this.db.prepare('INSERT OR IGNORE INTO lg_writes (thread, ns, checkpoint_id, task_id, idx, channel, value, path) VALUES (?,?,?,?,?,?,?,?)')
    for (const [k, [tid, channel, value, path]] of Object.entries(stored) as [string, [string, string, Uint8Array, string]][]) {
      ins.run(thread, ns, cid, tid, Number(k.slice(k.lastIndexOf(',') + 1)), channel, buf(value), path ?? '')
    }
  }

  override async deleteThread(threadId: string) {
    await super.deleteThread(threadId)
    this.db.prepare('DELETE FROM lg_checkpoints WHERE thread = ?').run(threadId)
    this.db.prepare('DELETE FROM lg_writes WHERE thread = ?').run(threadId)
  }

  /** Latest root checkpoint id for a thread, or null if the thread has no saved graph state yet. */
  latestCheckpointId(threadId: string): string | null {
    const row = this.db.prepare("SELECT id FROM lg_checkpoints WHERE thread = ? AND ns = '' ORDER BY rowid DESC LIMIT 1").get(threadId) as { id: string } | undefined
    return row?.id ?? null
  }

  /** Collect checkpointId and all of its ancestors in the root namespace. */
  private ancestors(threadId: string, checkpointId: string): Set<string> {
    const keep = new Set<string>()
    const root = this.storage[threadId]?.['']
    if (!root || !root[checkpointId]) return keep
    let cur: string | undefined = checkpointId
    while (cur && !keep.has(cur) && root[cur]) {
      keep.add(cur)
      cur = root[cur][2] as string | undefined
    }
    return keep
  }

  /** Rewind a thread's graph state to the exact checkpoint (or clear it when null). */
  async truncateTo(threadId: string, checkpointId: string | null) {
    if (!checkpointId) {
      await this.deleteThread(threadId)
      return
    }
    const keep = this.ancestors(threadId, checkpointId)
    if (!keep.size) throw new Error(`Checkpoint ${checkpointId} was not found for this conversation.`)
    // Prune SQLite rows inside a transaction.
    this.db.exec('BEGIN')
    try {
      const delCp = this.db.prepare('DELETE FROM lg_checkpoints WHERE thread = ? AND ns = ? AND id = ?')
      const rows = this.db.prepare('SELECT ns, id FROM lg_checkpoints WHERE thread = ?').all(threadId) as { ns: string; id: string }[]
      for (const r of rows) {
        if (r.ns !== '' || !keep.has(r.id)) delCp.run(threadId, r.ns, r.id)
      }
      const delW = this.db.prepare('DELETE FROM lg_writes WHERE thread = ? AND ns = ? AND checkpoint_id = ?')
      const wrows = this.db.prepare('SELECT DISTINCT ns, checkpoint_id FROM lg_writes WHERE thread = ?').all(threadId) as { ns: string; checkpoint_id: string }[]
      for (const r of wrows) {
        if (r.ns !== '' || !keep.has(r.checkpoint_id)) delW.run(threadId, r.ns, r.checkpoint_id)
      }
      this.db.exec('COMMIT')
    } catch (e) {
      this.db.exec('ROLLBACK')
      throw e
    }
    // Prune in-memory MemorySaver maps to match.
    const t = this.storage[threadId]
    if (t) {
      for (const ns of Object.keys(t)) {
        if (ns !== '') delete t[ns]
        else {
          for (const id of Object.keys(t[ns])) {
            if (!keep.has(id)) delete t[ns][id]
          }
        }
      }
    }
    const prefix = JSON.stringify([threadId]).slice(0, -1) + ','
    for (const key of Object.keys(this.writes)) {
      if (!key.startsWith(prefix)) continue
      const [, ns, cid] = JSON.parse(key) as [string, string, string]
      if (ns !== '' || !keep.has(cid)) delete this.writes[key]
    }
  }

  /**
   * Copy a thread's graph state into a new thread.
   * When upToCheckpointId is a string, copies only its ancestor chain in the root namespace.
   * When null, copies nothing. When undefined, copies all checkpoints and writes.
   */
  async copyThread(fromThreadId: string, toThreadId: string, upToCheckpointId?: string | null) {
    if (upToCheckpointId === null) return
    const keep = upToCheckpointId !== undefined ? this.ancestors(fromThreadId, upToCheckpointId) : null
    if (keep && !keep.size) throw new Error(`Checkpoint ${upToCheckpointId} was not found for this conversation.`)
    const cpRows = (this.db.prepare('SELECT ns, id, checkpoint, metadata, parent FROM lg_checkpoints WHERE thread = ? ORDER BY rowid').all(fromThreadId) as Row[]).filter(
      (r) => !keep || (r.ns === '' && keep.has(r.id))
    )
    const wRows = (this.db.prepare('SELECT ns, checkpoint_id, task_id, idx, channel, value, path FROM lg_writes WHERE thread = ?').all(fromThreadId) as Row[]).filter(
      (r) => !keep || (r.ns === '' && keep.has(r.checkpoint_id))
    )
    this.db.exec('BEGIN')
    try {
      const insCp = this.db.prepare('INSERT OR REPLACE INTO lg_checkpoints (thread, ns, id, checkpoint, metadata, parent) VALUES (?,?,?,?,?,?)')
      for (const r of cpRows) insCp.run(toThreadId, r.ns, r.id, r.checkpoint, r.metadata, r.parent)
      const insW = this.db.prepare('INSERT OR IGNORE INTO lg_writes (thread, ns, checkpoint_id, task_id, idx, channel, value, path) VALUES (?,?,?,?,?,?,?,?)')
      for (const r of wRows) insW.run(toThreadId, r.ns, r.checkpoint_id, r.task_id, r.idx, r.channel, r.value, r.path)
      this.db.exec('COMMIT')
    } catch (e) {
      this.db.exec('ROLLBACK')
      throw e
    }
    for (const r of cpRows) {
      const t = (this.storage[toThreadId] ??= Object.create(null))
      const n = (t[r.ns] ??= Object.create(null))
      n[r.id] = [u8(r.checkpoint), u8(r.metadata), r.parent ?? undefined]
    }
    for (const r of wRows) {
      const key = JSON.stringify([toThreadId, r.ns, r.checkpoint_id])
      const w = (this.writes[key] ??= Object.create(null))
      w[`${r.task_id},${r.idx}`] = [r.task_id, r.channel, u8(r.value), r.path]
    }
  }
}

/**
 * What the app asks of a checkpointer beyond what LangGraph needs: a chat's saved graph state can be found, cut back, copied and removed.
 * `SqliteSaver` is the one that provides it, in memory and on disk.
 */
export interface ThreadCheckpointer extends BaseCheckpointSaver {
  /** The newest root checkpoint of a chat, or null before it has any. */
  latestCheckpointId(threadId: string): string | null
  /** Back to exactly that checkpoint, or to nothing when null. */
  truncateTo(threadId: string, checkpointId: string | null): Promise<void>
  /** A copy of a chat's state in a new chat: up to a checkpoint, nothing (null), or everything (undefined). */
  copyThread(fromThreadId: string, toThreadId: string, upToCheckpointId?: string | null): Promise<void>
  deleteThread(threadId: string): Promise<void>
}
