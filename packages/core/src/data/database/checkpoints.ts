// The saved graph state of chats, in the database. Its rows carry no owner of their own, so every method looks the chat up first.
import type { Selectable } from 'kysely';
import { copy } from '@mempengy/themes/active';
import type { AppDb, LgCheckpointsTable, LgWritesTable } from '../../domains';
import { runUnscoped } from '../../ownership';
import { fenced } from '../../run-leases';
import type { CheckpointData, CheckpointHead, CheckpointState, SaveMissing, StoredCheckpoint, StoredMessage, StoredWrite } from '../checkpoint-types';
import type { DbTransaction } from './doc-blocks';

/** How many rows one statement names, far below what any engine takes. */
const BATCH = 200;

const toBytes = (bytes: Uint8Array) => new Uint8Array(bytes);
const toHolds = (json: string | null) => (json === null ? null : (JSON.parse(json) as string[]));

const toCheckpoint = (row: Selectable<LgCheckpointsTable>): StoredCheckpoint => ({
  ns: row.ns,
  id: row.id,
  parent: row.parent,
  checkpoint: toBytes(row.checkpoint),
  metadata: toBytes(row.metadata),
  holds: toHolds(row.message_hashes)
});

const toWrite = (row: Selectable<LgWritesTable>): StoredWrite => ({
  ns: row.ns,
  checkpointId: row.checkpoint_id,
  taskId: row.task_id,
  index: row.idx,
  channel: row.channel,
  value: toBytes(row.value),
  path: row.path,
  holds: toHolds(row.message_hashes)
});

function inBatches<Value>(values: Value[]): Value[][] {
  const batches: Value[][] = [];
  for (let i = 0; i < values.length; i += BATCH) {
    batches.push(values.slice(i, i + BATCH));
  }

  return batches;
}

export class DatabaseCheckpoints implements CheckpointData {
  constructor(private readonly db: AppDb) {}

  /** Whether the chat is the caller's: that read is narrowed to the owner. */
  private async isOwnChat(executor: Pick<AppDb, 'selectFrom'>, threadId: string): Promise<boolean> {
    return Boolean(await executor.selectFrom('threads').select('id').where('id', '=', threadId).executeTakeFirst());
  }

  private async assertOwnChat(executor: Pick<AppDb, 'selectFrom'>, threadId: string): Promise<void> {
    if (!(await this.isOwnChat(executor, threadId))) {
      throw new Error(copy.system.chats.conversationNotFound);
    }
  }

  /** For removing: a chat whose row is already gone may still be cleared, another user's never. */
  private async assertNotAnothers(threadId: string): Promise<void> {
    if (await this.isOwnChat(this.db, threadId)) {
      return;
    }

    if (await runUnscoped(() => this.isOwnChat(this.db, threadId))) {
      throw new Error(copy.system.chats.conversationNotFound);
    }
  }

  async load(threadId: string): Promise<CheckpointState> {
    if (!(await this.isOwnChat(this.db, threadId))) {
      return { checkpoints: [], writes: [], messages: [] };
    }

    // The writes first and the messages last: a step saved meanwhile cannot leave a row whose messages are not among them.
    const writes = await this.db.selectFrom('lg_writes').selectAll().where('thread', '=', threadId).execute();
    const checkpoints = await this.db.selectFrom('lg_checkpoints').selectAll().where('thread', '=', threadId).execute();
    const messages = await this.db.selectFrom('lg_messages').select(['hash', 'message']).where('thread', '=', threadId).execute();

    return {
      checkpoints: checkpoints.map(toCheckpoint),
      writes: writes.map(toWrite),
      messages: messages.map((row) => ({ hash: row.hash, message: toBytes(row.message) }))
    };
  }

  async head(threadId: string): Promise<CheckpointHead> {
    if (!(await this.isOwnChat(this.db, threadId))) {
      return { latest: null, checkpoints: 0, writes: 0 };
    }

    const checkpoints = await this.db
      .selectFrom('lg_checkpoints')
      .select((eb) => eb.fn.countAll().as('count'))
      .where('thread', '=', threadId)
      .executeTakeFirst();
    const writes = await this.db
      .selectFrom('lg_writes')
      .select((eb) => eb.fn.countAll().as('count'))
      .where('thread', '=', threadId)
      .executeTakeFirst();
    const latest = await this.db
      .selectFrom('lg_checkpoints')
      .select('id')
      .where('thread', '=', threadId)
      .where('ns', '=', '')
      .orderBy('id', 'desc')
      .limit(1)
      .executeTakeFirst();

    return { latest: latest?.id ?? null, checkpoints: Number(checkpoints?.count ?? 0), writes: Number(writes?.count ?? 0) };
  }

  /** Keeps the messages sent, and says which of those held are not kept. */
  private async keepMessages(tx: DbTransaction, threadId: string, holds: string[], messages: StoredMessage[]): Promise<string[]> {
    const sent = new Set(messages.map((message) => message.hash));
    const missing = new Set(holds.filter((hash) => !sent.has(hash)));
    for (const batch of inBatches([...missing])) {
      const kept = await tx.selectFrom('lg_messages').select('hash').where('thread', '=', threadId).where('hash', 'in', batch).execute();
      for (const row of kept) {
        missing.delete(row.hash);
      }
    }

    if (missing.size) {
      return [...missing];
    }

    for (const message of messages) {
      await tx
        .insertInto('lg_messages')
        .values({ thread: threadId, hash: message.hash, message: Buffer.from(message.message) })
        .onConflict((conflict) => conflict.doNothing())
        .execute();
    }

    return [];
  }

  save(threadId: string, checkpoint: StoredCheckpoint, messages: StoredMessage[]): Promise<SaveMissing> {
    return fenced(this.db, threadId, async (tx) => {
      await this.assertOwnChat(tx, threadId);
      const missing = await this.keepMessages(tx, threadId, checkpoint.holds ?? [], messages);
      if (missing.length) {
        return { missing };
      }

      await this.putCheckpoint(tx, threadId, checkpoint);

      return { missing };
    });
  }

  private async putCheckpoint(tx: DbTransaction, threadId: string, checkpoint: StoredCheckpoint): Promise<void> {
    const content = {
      checkpoint: Buffer.from(checkpoint.checkpoint),
      metadata: Buffer.from(checkpoint.metadata),
      parent: checkpoint.parent,
      message_hashes: checkpoint.holds === null ? null : JSON.stringify(checkpoint.holds)
    };
    await tx
      .insertInto('lg_checkpoints')
      .values({ thread: threadId, ns: checkpoint.ns, id: checkpoint.id, ...content })
      .onConflict((conflict) => conflict.columns(['thread', 'ns', 'id']).doUpdateSet(content))
      .execute();
  }

  saveWrites(threadId: string, writes: StoredWrite[], messages: StoredMessage[]): Promise<SaveMissing> {
    return fenced(this.db, threadId, async (tx) => {
      await this.assertOwnChat(tx, threadId);
      const holds = writes.flatMap((write) => write.holds ?? []);
      const missing = await this.keepMessages(tx, threadId, holds, messages);
      if (missing.length) {
        return { missing };
      }

      for (const write of writes) {
        await this.putWrite(tx, threadId, write);
      }

      return { missing };
    });
  }

  private async putWrite(tx: DbTransaction, threadId: string, write: StoredWrite): Promise<void> {
    const content = {
      channel: write.channel,
      value: Buffer.from(write.value),
      path: write.path,
      message_hashes: write.holds === null ? null : JSON.stringify(write.holds)
    };
    const insert = tx
      .insertInto('lg_writes')
      .values({ idx: write.index, thread: threadId, ns: write.ns, checkpoint_id: write.checkpointId, task_id: write.taskId, ...content });
    await insert
      .onConflict((conflict) =>
        write.index < 0 ? conflict.columns(['thread', 'ns', 'checkpoint_id', 'task_id', 'idx']).doUpdateSet(content) : conflict.doNothing()
      )
      .execute();
  }

  async truncate(threadId: string, keep: string[]): Promise<void> {
    const kept = new Set(keep);
    await fenced(this.db, threadId, async (tx) => {
      await this.assertOwnChat(tx, threadId);
      const checkpoints = await tx.selectFrom('lg_checkpoints').select(['ns', 'id']).where('thread', '=', threadId).execute();
      for (const row of checkpoints) {
        if (row.ns !== '' || !kept.has(row.id)) {
          await tx.deleteFrom('lg_checkpoints').where('thread', '=', threadId).where('ns', '=', row.ns).where('id', '=', row.id).execute();
        }
      }

      const writes = await tx.selectFrom('lg_writes').select(['ns', 'checkpoint_id']).distinct().where('thread', '=', threadId).execute();
      for (const row of writes) {
        if (row.ns !== '' || !kept.has(row.checkpoint_id)) {
          await tx.deleteFrom('lg_writes').where('thread', '=', threadId).where('ns', '=', row.ns).where('checkpoint_id', '=', row.checkpoint_id).execute();
        }
      }

      await this.dropUnheld(tx, threadId);
    });
  }

  /** Drops the messages no checkpoint and no write of the chat holds. */
  private async dropUnheld(tx: DbTransaction, threadId: string): Promise<void> {
    const rows = [
      ...(await tx.selectFrom('lg_checkpoints').select('message_hashes').where('thread', '=', threadId).execute()),
      ...(await tx.selectFrom('lg_writes').select('message_hashes').where('thread', '=', threadId).execute())
    ];
    const held = new Set(rows.flatMap((row) => toHolds(row.message_hashes) ?? []));
    const messages = await tx.selectFrom('lg_messages').select('hash').where('thread', '=', threadId).execute();
    const unheld = messages.map((row) => row.hash).filter((hash) => !held.has(hash));
    for (const batch of inBatches(unheld)) {
      await tx.deleteFrom('lg_messages').where('thread', '=', threadId).where('hash', 'in', batch).execute();
    }
  }

  async copy(fromThreadId: string, toThreadId: string, keep: string[] | null): Promise<void> {
    const kept = keep === null ? null : new Set(keep);
    const isKept = (ns: string, id: string) => kept === null || (ns === '' && kept.has(id));
    await this.db.transaction().execute(async (tx) => {
      await this.assertOwnChat(tx, fromThreadId);
      await this.assertOwnChat(tx, toThreadId);
      const checkpoints = await tx.selectFrom('lg_checkpoints').selectAll().where('thread', '=', fromThreadId).execute();
      const writes = await tx.selectFrom('lg_writes').selectAll().where('thread', '=', fromThreadId).execute();
      const held = new Set<string>();
      for (const row of checkpoints.filter((candidate) => isKept(candidate.ns, candidate.id))) {
        await this.putCheckpoint(tx, toThreadId, toCheckpoint(row));
        for (const hash of toHolds(row.message_hashes) ?? []) {
          held.add(hash);
        }
      }

      for (const row of writes.filter((candidate) => isKept(candidate.ns, candidate.checkpoint_id))) {
        await this.putWrite(tx, toThreadId, toWrite(row));
        for (const hash of toHolds(row.message_hashes) ?? []) {
          held.add(hash);
        }
      }

      for (const batch of inBatches([...held])) {
        const messages = await tx.selectFrom('lg_messages').selectAll().where('thread', '=', fromThreadId).where('hash', 'in', batch).execute();
        for (const row of messages) {
          await tx
            .insertInto('lg_messages')
            .values({ ...row, thread: toThreadId, message: Buffer.from(row.message) })
            .onConflict((conflict) => conflict.doNothing())
            .execute();
        }
      }
    });
  }

  async delete(threadId: string): Promise<void> {
    await this.assertNotAnothers(threadId);
    await fenced(this.db, threadId, async (tx) => {
      await tx.deleteFrom('lg_checkpoints').where('thread', '=', threadId).execute();
      await tx.deleteFrom('lg_writes').where('thread', '=', threadId).execute();
      await tx.deleteFrom('lg_messages').where('thread', '=', threadId).execute();
    });
  }
}
