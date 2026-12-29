// The message each chat is about to be sent, kept where every server sees it: a stop that arrives at another server than the one
// making the container ready still stops it, and one message is prepared for a chat at a time.
import { randomUUID } from 'node:crypto';
import type { AppDb } from '../../domains';
import { runUnscoped } from '../../ownership';

/** A server that has not said for this long that it still prepares a message has ended. */
export const SUBMISSION_SILENCE_MS = 5000;

export class Submissions {
  constructor(
    private readonly db: AppDb,
    private readonly now: () => number = Date.now
  ) {}

  /** The new message's ID, or nothing while another one is being prepared for the chat. */
  async begin(ownerId: string, chatId: string): Promise<string | undefined> {
    const submission_id = randomUUID();
    const now = this.now();

    return runUnscoped(async () => {
      await this.db
        .deleteFrom('container_submissions')
        .where('owner_id', '=', ownerId)
        .where('seen_at', '<=', now - SUBMISSION_SILENCE_MS)
        .execute();
      const added = await this.db
        .insertInto('container_submissions')
        .values({ owner_id: ownerId, chat_id: chatId, submission_id, is_cancelled: 0, seen_at: now })
        .onConflict((conflict) => conflict.columns(['owner_id', 'chat_id']).doNothing())
        .executeTakeFirst();

      return Number(added.numInsertedOrUpdatedRows ?? 0) > 0 ? submission_id : undefined;
    });
  }

  /** Says that the message is still being prepared. False when it was stopped. */
  async isWanted(ownerId: string, chatId: string, submissionId: string): Promise<boolean> {
    const kept = await runUnscoped(() =>
      this.db
        .updateTable('container_submissions')
        .set({ seen_at: this.now() })
        .where('owner_id', '=', ownerId)
        .where('chat_id', '=', chatId)
        .where('submission_id', '=', submissionId)
        .where('is_cancelled', '=', 0)
        .executeTakeFirst()
    );

    return Number(kept.numUpdatedRows) > 0;
  }

  /** Ends the preparing, in one step with asking whether it was stopped. True when the message is still to be sent. */
  async finish(ownerId: string, chatId: string, submissionId: string): Promise<boolean> {
    return runUnscoped(async () => {
      const row = this.db
        .deleteFrom('container_submissions')
        .where('owner_id', '=', ownerId)
        .where('chat_id', '=', chatId)
        .where('submission_id', '=', submissionId);
      const wanted = await row.where('is_cancelled', '=', 0).executeTakeFirst();
      if (Number(wanted.numDeletedRows) > 0) {
        return true;
      }

      await row.execute();

      return false;
    });
  }

  async cancel(ownerId: string, chatId: string): Promise<void> {
    await runUnscoped(() =>
      this.db.updateTable('container_submissions').set({ is_cancelled: 1 }).where('owner_id', '=', ownerId).where('chat_id', '=', chatId).execute()
    );
  }
}
