// The saved graph state of chats, in the database. Its rows carry no owner of their own, so every method looks the chat up first.
import { copy } from '@mempengy/themes/active';
import type { AppDb } from '../../domains';
import { runUnscoped } from '../../ownership';
import { fenced } from '../../run-leases';
import type { CheckpointData, CheckpointHead, CheckpointState, SaveMissing, StoredCheckpoint, StoredMessage, StoredWrite } from '../checkpoint-types';
import { deleteState, isOwnChat, keepMessages, putCheckpoint, putWrite, toBytes, toCheckpoint, toWrite } from './checkpoint-rows';

export class DatabaseCheckpoints implements CheckpointData {
  constructor(private readonly db: AppDb) {}

  private async assertOwnChat(executor: Pick<AppDb, 'selectFrom'>, threadId: string): Promise<void> {
    if (!(await isOwnChat(executor, threadId))) {
      throw new Error(copy.system.chats.conversationNotFound);
    }
  }

  /** For removing: a chat whose row is already gone may still be cleared, another user's never. */
  private async assertNotAnothers(threadId: string): Promise<void> {
    if (await isOwnChat(this.db, threadId)) {
      return;
    }

    if (await runUnscoped(() => isOwnChat(this.db, threadId))) {
      throw new Error(copy.system.chats.conversationNotFound);
    }
  }

  async load(threadId: string): Promise<CheckpointState> {
    if (!(await isOwnChat(this.db, threadId))) {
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
    if (!(await isOwnChat(this.db, threadId))) {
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

  save(threadId: string, checkpoint: StoredCheckpoint, messages: StoredMessage[]): Promise<SaveMissing> {
    return fenced(this.db, threadId, async (tx) => {
      await this.assertOwnChat(tx, threadId);
      const missing = await keepMessages(tx, threadId, checkpoint.holds ?? [], messages);
      if (missing.length) {
        return { missing };
      }

      await putCheckpoint(tx, threadId, checkpoint);

      return { missing };
    });
  }

  saveWrites(threadId: string, writes: StoredWrite[], messages: StoredMessage[]): Promise<SaveMissing> {
    return fenced(this.db, threadId, async (tx) => {
      await this.assertOwnChat(tx, threadId);
      const holds = writes.flatMap((write) => write.holds ?? []);
      const missing = await keepMessages(tx, threadId, holds, messages);
      if (missing.length) {
        return { missing };
      }

      for (const write of writes) {
        await putWrite(tx, threadId, write);
      }

      return { missing };
    });
  }

  async delete(threadId: string): Promise<void> {
    await this.assertNotAnothers(threadId);
    await fenced(this.db, threadId, (tx) => deleteState(tx, threadId));
  }
}
