import { MemorySaver } from '@langchain/langgraph'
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
}
