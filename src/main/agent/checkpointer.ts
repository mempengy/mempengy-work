import { MemorySaver, type BaseCheckpointSaver } from '@langchain/langgraph';
import type { DatabaseSync } from 'node:sqlite';
import { and, asc, desc, eq, sql } from 'drizzle-orm';
import { orm } from '../migrations';
import { lgCheckpoints, lgWrites } from '../schema';
import { textOf } from './messages';

type CheckpointRow = typeof lgCheckpoints.$inferSelect;
type WriteRow = typeof lgWrites.$inferSelect;
const buf = (bytes: Uint8Array) => Buffer.from(bytes);
const u8 = (bytes: Uint8Array) => new Uint8Array(bytes);

type MsgLike = { getType?: () => string; _getType?: () => string; content?: unknown };

const typeOf = (message: MsgLike | undefined) => message?.getType?.() ?? message?._getType?.();

const isCompactHuman = (message: MsgLike | undefined) => typeOf(message) === 'human' && textOf(message?.content).startsWith('[Mempengy] ');

/** Whether the last turn in these messages is a manual compaction: its note, or the reply to it. */
function endsInCompactTurn(msgs: MsgLike[] | undefined): boolean {
  if (!Array.isArray(msgs) || !msgs.length) {
    return false;
  }

  const last = msgs[msgs.length - 1];

  return isCompactHuman(last) || (typeOf(last) === 'ai' && isCompactHuman(msgs[msgs.length - 2]));
}

/**
 * LangGraph checkpointer that survives restarts. It subclasses MemorySaver (so every read path and
 * the serializer stay upstream's) and writes each checkpoint / pending write through to SQLite,
 * then rebuilds the in-memory maps on startup. Uses the built-in node:sqlite, so no native module.
 */
export class SqliteSaver extends MemorySaver {
  private orm;
  constructor(db: DatabaseSync) {
    super();
    this.orm = orm(db);
    this.hydrate();
  }

  private hydrate() {
    for (const row of this.orm.select().from(lgCheckpoints).all()) {
      this.remember(row);
    }

    for (const row of this.orm.select().from(lgWrites).all()) {
      this.rememberWrite(row);
    }
  }

  private remember(row: Pick<CheckpointRow, 'thread' | 'ns' | 'id' | 'checkpoint' | 'metadata' | 'parent'>) {
    this.storage[row.thread] ??= Object.create(null);
    const threadStorage = this.storage[row.thread];
    threadStorage[row.ns] ??= Object.create(null);
    const namespaceStorage = threadStorage[row.ns];
    namespaceStorage[row.id] = [u8(row.checkpoint), u8(row.metadata), row.parent ?? undefined];
  }

  private rememberWrite(row: WriteRow) {
    const key = JSON.stringify([row.thread, row.ns, row.checkpointId]);
    this.writes[key] ??= Object.create(null);
    const checkpointWrites = this.writes[key];
    checkpointWrites[`${row.taskId},${row.idx}`] = [row.taskId, row.channel, u8(row.value), row.path];
  }

  override async put(...[config, checkpoint, metadata]: Parameters<MemorySaver['put']>) {
    const out = await super.put(config, checkpoint, metadata);
    const thread = config.configurable!.thread_id as string;
    const ns = (config.configurable!.checkpoint_ns ?? '') as string;
    const [checkpointBytes, metadataBytes, parent] = this.storage[thread][ns][checkpoint.id] as [Uint8Array, Uint8Array, string | undefined];
    this.saveCheckpoint(this.orm, { thread, ns, id: checkpoint.id, checkpoint: buf(checkpointBytes), metadata: buf(metadataBytes), parent: parent ?? null });

    return out;
  }

  private saveCheckpoint(tx: Pick<typeof this.orm, 'insert'>, row: CheckpointRow) {
    tx.insert(lgCheckpoints)
      .values(row)
      .onConflictDoUpdate({
        target: [lgCheckpoints.thread, lgCheckpoints.ns, lgCheckpoints.id],
        set: { checkpoint: row.checkpoint, metadata: row.metadata, parent: row.parent }
      })
      .run();
  }

  override async putWrites(
    config: Parameters<MemorySaver['putWrites']>[0],
    writes: Parameters<MemorySaver['putWrites']>[1],
    taskId: string,
    taskPath?: string
  ) {
    await super.putWrites(config, writes, taskId, taskPath);
    const thread = config.configurable!.thread_id as string;
    const ns = (config.configurable!.checkpoint_ns ?? '') as string;
    const cid = config.configurable!.checkpoint_id as string;
    const stored = this.writes[JSON.stringify([thread, ns, cid])] ?? {};
    for (const [writeKey, [taskId, channel, value, path]] of Object.entries(stored) as [string, [string, string, Uint8Array, string]][]) {
      this.orm
        .insert(lgWrites)
        .values({
          thread,
          ns,
          checkpointId: cid,
          taskId,
          idx: Number(writeKey.slice(writeKey.lastIndexOf(',') + 1)),
          channel,
          value: buf(value),
          path: path ?? ''
        })
        .onConflictDoNothing()
        .run();
    }
  }

  override async deleteThread(threadId: string) {
    await super.deleteThread(threadId);
    this.orm.delete(lgCheckpoints).where(eq(lgCheckpoints.thread, threadId)).run();
    this.orm.delete(lgWrites).where(eq(lgWrites.thread, threadId)).run();
  }

  /** Latest root checkpoint id for a thread, or null if the thread has no saved graph state yet. */
  latestCheckpointId(threadId: string): string | null {
    const row = this.orm
      .select({ id: lgCheckpoints.id })
      .from(lgCheckpoints)
      .where(and(eq(lgCheckpoints.thread, threadId), eq(lgCheckpoints.ns, '')))
      .orderBy(desc(sql`rowid`))
      .limit(1)
      .get();

    return row?.id ?? null;
  }

  /** Walk back from the latest root checkpoint past any trailing manual-compaction (`[Mempengy]`) turns. */
  async checkpointBeforeCompact(threadId: string): Promise<string | null> {
    const root = this.storage[threadId]?.[''];
    let cur = this.latestCheckpointId(threadId);
    if (!root || !cur) {
      return cur;
    }

    const seen = new Set<string>();
    while (cur && !seen.has(cur) && root[cur]) {
      seen.add(cur);
      const [raw, , parent] = root[cur] as [Uint8Array, Uint8Array, string | undefined];
      const cp = (await this.serde.loadsTyped('json', raw)) as { channel_values?: { messages?: MsgLike[] } };
      if (!endsInCompactTurn(cp?.channel_values?.messages)) {
        return cur;
      }

      cur = parent ?? null;
    }

    return cur;
  }

  private pruneStorage(threadId: string, keep: Set<string>): void {
    const namespaces = this.storage[threadId];
    if (!namespaces) {
      return;
    }

    for (const ns of Object.keys(namespaces)) {
      if (ns !== '') {
        delete namespaces[ns];
        continue;
      }

      for (const id of Object.keys(namespaces[ns])) {
        if (!keep.has(id)) {
          delete namespaces[ns][id];
        }
      }
    }
  }

  /** Collect checkpointId and all of its ancestors in the root namespace. */
  private ancestors(threadId: string, checkpointId: string): Set<string> {
    const keep = new Set<string>();
    const root = this.storage[threadId]?.[''];
    if (!root || !root[checkpointId]) {
      return keep;
    }

    let cur: string | undefined = checkpointId;
    while (cur && !keep.has(cur) && root[cur]) {
      keep.add(cur);
      cur = root[cur][2] as string | undefined;
    }

    return keep;
  }

  /** Rewind a thread's graph state to the exact checkpoint (or clear it when null). */
  async truncateTo(threadId: string, checkpointId: string | null) {
    if (!checkpointId) {
      await this.deleteThread(threadId);

      return;
    }

    const keep = this.ancestors(threadId, checkpointId);
    if (!keep.size) {
      throw new Error(`Checkpoint ${checkpointId} was not found for this conversation.`);
    }

    // Prune SQLite rows inside a transaction.
    this.orm.transaction((tx) => {
      const rows = tx.select({ ns: lgCheckpoints.ns, id: lgCheckpoints.id }).from(lgCheckpoints).where(eq(lgCheckpoints.thread, threadId)).all();
      for (const row of rows) {
        if (row.ns !== '' || !keep.has(row.id)) {
          tx.delete(lgCheckpoints)
            .where(and(eq(lgCheckpoints.thread, threadId), eq(lgCheckpoints.ns, row.ns), eq(lgCheckpoints.id, row.id)))
            .run();
        }
      }

      const wrows = tx.selectDistinct({ ns: lgWrites.ns, checkpointId: lgWrites.checkpointId }).from(lgWrites).where(eq(lgWrites.thread, threadId)).all();
      for (const row of wrows) {
        if (row.ns !== '' || !keep.has(row.checkpointId)) {
          tx.delete(lgWrites)
            .where(and(eq(lgWrites.thread, threadId), eq(lgWrites.ns, row.ns), eq(lgWrites.checkpointId, row.checkpointId)))
            .run();
        }
      }
    });
    // Prune in-memory MemorySaver maps to match.
    this.pruneStorage(threadId, keep);

    const prefix = `${JSON.stringify([threadId]).slice(0, -1)},`;
    for (const key of Object.keys(this.writes)) {
      if (!key.startsWith(prefix)) {
        continue;
      }

      const [, ns, cid] = JSON.parse(key) as [string, string, string];
      if (ns !== '' || !keep.has(cid)) {
        delete this.writes[key];
      }
    }
  }

  /**
   * Copy a thread's graph state into a new thread.
   * When upToCheckpointId is a string, copies only its ancestor chain in the root namespace.
   * When null, copies nothing. When undefined, copies all checkpoints and writes.
   */
  async copyThread(fromThreadId: string, toThreadId: string, upToCheckpointId?: string | null) {
    if (upToCheckpointId === null) {
      return;
    }

    const keep = upToCheckpointId !== undefined ? this.ancestors(fromThreadId, upToCheckpointId) : null;
    if (keep && !keep.size) {
      throw new Error(`Checkpoint ${upToCheckpointId} was not found for this conversation.`);
    }

    const cpRows = this.orm
      .select()
      .from(lgCheckpoints)
      .where(eq(lgCheckpoints.thread, fromThreadId))
      .orderBy(asc(sql`rowid`))
      .all()
      .filter((row) => !keep || (row.ns === '' && keep.has(row.id)));
    const wRows = this.orm
      .select()
      .from(lgWrites)
      .where(eq(lgWrites.thread, fromThreadId))
      .all()
      .filter((row) => !keep || (row.ns === '' && keep.has(row.checkpointId)));
    this.orm.transaction((tx) => {
      for (const row of cpRows) {
        this.saveCheckpoint(tx, { ...row, thread: toThreadId });
      }

      for (const row of wRows) {
        tx.insert(lgWrites)
          .values({ ...row, thread: toThreadId })
          .onConflictDoNothing()
          .run();
      }
    });
    for (const row of cpRows) {
      this.remember({ ...row, thread: toThreadId });
    }

    for (const row of wRows) {
      this.rememberWrite({ ...row, thread: toThreadId });
    }
  }
}

/**
 * What the app asks of a checkpointer beyond what LangGraph needs: a chat's saved graph state can be found, cut back, copied and removed.
 * `SqliteSaver` is the one that provides it, in memory and on disk.
 */
export interface ThreadCheckpointer extends BaseCheckpointSaver {
  /** The newest root checkpoint of a chat, or null before it has any. */
  latestCheckpointId(threadId: string): string | null;
  /** Walk back past any trailing manual-compaction turns in the root checkpoint chain. */
  checkpointBeforeCompact?(threadId: string): Promise<string | null>;
  /** Back to exactly that checkpoint, or to nothing when null. */
  truncateTo(threadId: string, checkpointId: string | null): Promise<void>;
  /** A copy of a chat's state in a new chat: up to a checkpoint, nothing (null), or everything (undefined). */
  copyThread(fromThreadId: string, toThreadId: string, upToCheckpointId?: string | null): Promise<void>;
  deleteThread(threadId: string): Promise<void>;
}
