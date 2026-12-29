import type { SavedThread } from '../workspace/remote/turns';
import { fenced } from '../run-leases';
import { MemorySaver, type BaseCheckpointSaver } from '@langchain/langgraph';
import type { Selectable, Transaction } from 'kysely';
import type { AppDatabase, AppDb, LgCheckpointsTable, LgWritesTable } from '../domains';
import { isCompactionNote, typeOf } from './internal-messages';

type CheckpointRow = Selectable<LgCheckpointsTable>;
type WriteRow = Selectable<LgWritesTable>;
const writeIndex = (index: string) => ({ idx: Number(index.slice(index.lastIndexOf(',') + 1)) });
const buf = (bytes: Uint8Array) => Buffer.from(bytes);
const u8 = (bytes: Uint8Array) => new Uint8Array(bytes);

type MsgLike = NonNullable<Parameters<typeof isCompactionNote>[0]>;

/** Whether the last turn in these messages is a manual compaction: its note, or the reply to it. */
function endsInCompactTurn(msgs: MsgLike[] | undefined): boolean {
  if (!Array.isArray(msgs) || !msgs.length) {
    return false;
  }

  const last = msgs[msgs.length - 1];

  return isCompactionNote(last) || (typeOf(last) === 'ai' && isCompactionNote(msgs[msgs.length - 2]));
}

/** `checkpointId` and its ancestors in a thread's root namespace; empty when the checkpoint is unknown. */
function rootAncestors(saver: MemorySaver, threadId: string, checkpointId: string): Set<string> {
  const keep = new Set<string>();
  const root = saver.storage[threadId]?.[''];
  let current: string | undefined = checkpointId;
  while (root && current && !keep.has(current) && root[current]) {
    keep.add(current);
    current = root[current][2] as string | undefined;
  }

  return keep;
}

/** Drops from memory every checkpoint and write of a thread that is not in `keep`, nested namespaces included. */
function pruneInMemory(saver: MemorySaver, threadId: string, keep: Set<string>): void {
  const namespaces = saver.storage[threadId];
  for (const namespace of Object.keys(namespaces ?? {})) {
    if (namespace !== '') {
      delete namespaces[namespace];
      continue;
    }

    for (const id of Object.keys(namespaces[namespace])) {
      if (!keep.has(id)) {
        delete namespaces[namespace][id];
      }
    }
  }

  const prefix = `${JSON.stringify([threadId]).slice(0, -1)},`;
  for (const key of Object.keys(saver.writes)) {
    if (!key.startsWith(prefix)) {
      continue;
    }

    const [, namespace, checkpointId] = JSON.parse(key) as [string, string, string];
    if (namespace !== '' || !keep.has(checkpointId)) {
      delete saver.writes[key];
    }
  }
}

/** LangGraph checkpointer backed by the app database. Open existing stores before accepting runs. */
export class DatabaseSaver extends MemorySaver {
  private readonly latestRoot = new Map<string, string>();

  constructor(private readonly appDb: AppDb) {
    super();
  }

  static async open(db: AppDb): Promise<DatabaseSaver> {
    const saver = new DatabaseSaver(db);
    await saver.hydrate();

    return saver;
  }

  private async hydrate(): Promise<void> {
    const cpRows = await this.appDb.selectFrom('lg_checkpoints').select(['thread', 'ns', 'id', 'checkpoint', 'metadata', 'parent']).execute();
    for (const row of cpRows) {
      this.remember(row);
    }

    const wRows = await this.appDb.selectFrom('lg_writes').select(['thread', 'ns', 'checkpoint_id', 'task_id', 'idx', 'channel', 'value', 'path']).execute();
    for (const row of wRows) {
      this.rememberWrite(row);
    }
  }

  private remember(row: Pick<CheckpointRow, 'thread' | 'ns' | 'id' | 'checkpoint' | 'metadata' | 'parent'>) {
    this.storage[row.thread] ??= Object.create(null);
    const threadStorage = this.storage[row.thread];
    threadStorage[row.ns] ??= Object.create(null);
    const namespaceStorage = threadStorage[row.ns];
    namespaceStorage[row.id] = [u8(row.checkpoint), u8(row.metadata), row.parent ?? undefined];
    if (row.ns === '') {
      this.latestRoot.set(row.thread, row.id);
    }
  }

  private rememberWrite(row: WriteRow) {
    const key = JSON.stringify([row.thread, row.ns, row.checkpoint_id]);
    this.writes[key] ??= Object.create(null);
    const checkpointWrites = this.writes[key];
    checkpointWrites[`${row.task_id},${row.idx}`] = [row.task_id, row.channel, u8(row.value), row.path];
  }

  async spillManifest(threadId: string) {
    const latest = this.latestCheckpointId(threadId);
    if (!latest) {
      return;
    }
    const row = await this.appDb
      .selectFrom('lg_checkpoints')
      .select('spill_manifest')
      .where('thread', '=', threadId)
      .where('ns', '=', '')
      .where('id', '=', latest)
      .executeTakeFirst();

    return row?.spill_manifest;
  }

  exportThread(threadId: string): SavedThread {
    const prefix = `${JSON.stringify([threadId]).slice(0, -1)},`;

    return {
      storage: this.storage[threadId] ?? {},
      writes: Object.fromEntries(Object.entries(this.writes).filter(([key]) => key.startsWith(prefix))),
      latest: this.latestCheckpointId(threadId)
    };
  }

  async saveThread(thread: string, saved: SavedThread, spillManifest?: string) {
    const rows: CheckpointRow[] = [];
    const writes: WriteRow[] = [];
    for (const [ns, checkpoints] of Object.entries(saved.storage)) {
      for (const [id, [checkpoint, metadata, parent]] of Object.entries(checkpoints)) {
        if (!this.storage[thread]?.[ns]?.[id]) {
          rows.push({ thread, ns, id, checkpoint: buf(checkpoint), metadata: buf(metadata), parent: parent ?? null, spill_manifest: spillManifest });
        }
      }
    }

    for (const [key, values] of Object.entries(saved.writes)) {
      const [owner, ns, checkpoint_id] = JSON.parse(key) as string[];
      if (owner !== thread || key !== JSON.stringify([thread, ns, checkpoint_id])) {
        throw new Error('Invalid checkpoint scope.');
      }

      for (const [index, [task_id, channel, value, path]] of Object.entries(values)) {
        if (!this.writes[key]?.[index]) {
          writes.push({
            thread,
            ns,
            checkpoint_id,
            task_id,
            channel,
            value: buf(value),
            path: path ?? '',
            ...writeIndex(index)
          });
        }
      }
    }

    await fenced(this.appDb, thread, async (tx) => {
      for (const row of rows) {
        await this.saveCheckpoint(tx, row);
      }
      for (const row of writes) {
        await tx
          .insertInto('lg_writes')
          .values(row)
          .onConflict((conflict) => conflict.doNothing())
          .execute();
      }
    });
    for (const row of rows) {
      this.remember(row);
    }
    for (const row of writes) {
      this.rememberWrite(row);
    }
  }

  override async put(...[config, checkpoint, metadata]: Parameters<MemorySaver['put']>) {
    const out = await super.put(config, checkpoint, metadata);
    const thread = config.configurable!.thread_id as string;
    const ns = (config.configurable!.checkpoint_ns ?? '') as string;
    const [checkpointBytes, metadataBytes, parent] = this.storage[thread][ns][checkpoint.id] as [Uint8Array, Uint8Array, string | undefined];
    await fenced(this.appDb, thread, (tx) =>
      this.saveCheckpoint(tx, {
        thread,
        ns,
        id: checkpoint.id,
        checkpoint: buf(checkpointBytes),
        metadata: buf(metadataBytes),
        parent: parent ?? null,
        spill_manifest: null
      })
    );
    if (ns === '') {
      this.latestRoot.set(thread, checkpoint.id);
    }

    return out;
  }

  private async saveCheckpoint(tx: AppDb | Transaction<AppDatabase>, row: CheckpointRow) {
    await tx
      .insertInto('lg_checkpoints')
      .values(row)
      .onConflict((oc) =>
        oc.columns(['thread', 'ns', 'id']).doUpdateSet({
          checkpoint: row.checkpoint,
          metadata: row.metadata,
          parent: row.parent,
          spill_manifest: row.spill_manifest
        })
      )
      .execute();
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
    await fenced(this.appDb, thread, async (tx) => {
      for (const [writeKey, [storedTaskId, channel, value, path]] of Object.entries(stored) as [string, [string, string, Uint8Array, string]][]) {
        await tx
          .insertInto('lg_writes')
          .values({
            thread,
            ns,
            checkpoint_id: cid,
            task_id: storedTaskId,
            idx: Number(writeKey.slice(writeKey.lastIndexOf(',') + 1)),
            channel,
            value: buf(value),
            path: path ?? ''
          })
          .onConflict((oc) => oc.doNothing())
          .execute();
      }
    });
  }

  override async deleteThread(threadId: string) {
    await super.deleteThread(threadId);
    this.latestRoot.delete(threadId);
    await this.appDb.deleteFrom('lg_checkpoints').where('thread', '=', threadId).execute();
    await this.appDb.deleteFrom('lg_writes').where('thread', '=', threadId).execute();
  }

  /** Latest root checkpoint id for a thread, or null if the thread has no saved graph state yet. */
  latestCheckpointId(threadId: string): string | null {
    return this.latestRoot.get(threadId) ?? null;
  }

  /** Walk back from the latest root checkpoint past any trailing manual-compaction turns. */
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

  /** Rewind a thread's graph state to the exact checkpoint (or clear it when null). */
  async truncateTo(threadId: string, checkpointId: string | null) {
    if (!checkpointId) {
      await this.deleteThread(threadId);

      return;
    }

    const keep = rootAncestors(this, threadId, checkpointId);
    if (!keep.size) {
      throw new Error(`Checkpoint ${checkpointId} was not found for this conversation.`);
    }

    await this.appDb.transaction().execute(async (tx) => {
      const rows = await tx.selectFrom('lg_checkpoints').select(['ns', 'id']).where('thread', '=', threadId).execute();
      for (const row of rows) {
        if (row.ns !== '' || !keep.has(row.id)) {
          await tx.deleteFrom('lg_checkpoints').where('thread', '=', threadId).where('ns', '=', row.ns).where('id', '=', row.id).execute();
        }
      }

      const wrows = await tx.selectFrom('lg_writes').select(['ns', 'checkpoint_id']).distinct().where('thread', '=', threadId).execute();
      for (const row of wrows) {
        if (row.ns !== '' || !keep.has(row.checkpoint_id)) {
          await tx.deleteFrom('lg_writes').where('thread', '=', threadId).where('ns', '=', row.ns).where('checkpoint_id', '=', row.checkpoint_id).execute();
        }
      }
    });

    pruneInMemory(this, threadId, keep);
    this.latestRoot.set(threadId, checkpointId);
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

    const keep = upToCheckpointId !== undefined ? rootAncestors(this, fromThreadId, upToCheckpointId) : null;
    if (keep && !keep.size) {
      throw new Error(`Checkpoint ${upToCheckpointId} was not found for this conversation.`);
    }

    const cpRows = (
      await this.appDb
        .selectFrom('lg_checkpoints')
        .select(['thread', 'ns', 'id', 'checkpoint', 'metadata', 'parent', 'spill_manifest'])
        .where('thread', '=', fromThreadId)
        .execute()
    ).filter((row) => !keep || (row.ns === '' && keep.has(row.id)));
    const wRows = (
      await this.appDb
        .selectFrom('lg_writes')
        .select(['thread', 'ns', 'checkpoint_id', 'task_id', 'idx', 'channel', 'value', 'path'])
        .where('thread', '=', fromThreadId)
        .execute()
    ).filter((row) => !keep || (row.ns === '' && keep.has(row.checkpoint_id)));

    await this.appDb.transaction().execute(async (tx) => {
      for (const row of cpRows) {
        await this.saveCheckpoint(tx, { ...row, thread: toThreadId });
      }

      for (const row of wRows) {
        await tx
          .insertInto('lg_writes')
          .values({ ...row, thread: toThreadId })
          .onConflict((oc) => oc.doNothing())
          .execute();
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

/** Pure in-memory `ThreadCheckpointer` with zero database dependency (default for unit tests and ephemeral agents). */
export class InMemoryCheckpointer extends MemorySaver implements ThreadCheckpointer {
  private readonly latestRoot = new Map<string, string>();

  restore(threadId: string, saved: SavedThread) {
    this.storage[threadId] = saved.storage;
    this.writes = saved.writes;
    if (saved.latest) {
      this.latestRoot.set(threadId, saved.latest);
    }
  }

  override async put(...[config, checkpoint, metadata]: Parameters<MemorySaver['put']>) {
    const out = await super.put(config, checkpoint, metadata);
    const thread = config.configurable!.thread_id as string;
    const ns = (config.configurable!.checkpoint_ns ?? '') as string;
    if (ns === '') {
      this.latestRoot.set(thread, checkpoint.id);
    }

    return out;
  }

  override async deleteThread(threadId: string) {
    await super.deleteThread(threadId);
    this.latestRoot.delete(threadId);
  }

  latestCheckpointId(threadId: string): string | null {
    return this.latestRoot.get(threadId) ?? null;
  }

  /** Back to exactly that checkpoint: what came after it is dropped, since LangGraph resumes from the newest checkpoint it holds. */
  async truncateTo(threadId: string, checkpointId: string | null) {
    if (!checkpointId) {
      await this.deleteThread(threadId);

      return;
    }

    const keep = rootAncestors(this, threadId, checkpointId);
    if (!keep.size) {
      throw new Error(`Checkpoint ${checkpointId} was not found for this conversation.`);
    }

    pruneInMemory(this, threadId, keep);
    this.latestRoot.set(threadId, checkpointId);
  }

  async copyThread(fromThreadId: string, toThreadId: string, upToCheckpointId?: string | null) {
    if (upToCheckpointId === null) {
      return;
    }

    const source = this.storage[fromThreadId];
    if (!source) {
      return;
    }

    const keep = upToCheckpointId === undefined ? null : rootAncestors(this, fromThreadId, upToCheckpointId);
    if (keep && !keep.size) {
      throw new Error(`Checkpoint ${upToCheckpointId} was not found for this conversation.`);
    }

    this.storage[toThreadId] = Object.create(null);
    for (const [ns, checkpoints] of Object.entries(source)) {
      if (!keep) {
        this.storage[toThreadId][ns] = { ...checkpoints };
      } else if (ns === '') {
        this.storage[toThreadId][ns] = Object.fromEntries(Object.entries(checkpoints).filter(([id]) => keep.has(id)));
      }
    }

    const latest = upToCheckpointId ?? this.latestRoot.get(fromThreadId);
    if (latest) {
      this.latestRoot.set(toThreadId, latest);
    }
  }
}

/**
 * What the app asks of a checkpointer beyond what LangGraph needs: a chat's saved graph state can be found, cut back, copied and removed.
 * `DatabaseSaver` is the one that provides it, in memory and on disk.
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
