// What changes several things of a chat together: a fork, a rewind and a delete are each one transaction, so a lost connection leaves
// none of them half done.
import { randomUUID } from 'node:crypto';
import { copy } from '@mempengy/themes/active';
import type { AppDb } from '../../domains';
import type { ChatCut, ChatFork, ForkedChat } from '../types';
import { copyArtifacts } from './artifact-copy';
import { copyState, cutState, deleteState, isOwnChat } from './checkpoint-rows';
import { copyComments } from './comments';
import type { DbTransaction } from './doc-blocks';
import { copyItems } from './transcripts';

/** A chat row set up like `sourceId`. Both reads are narrowed to the caller. */
async function insertLike(tx: DbTransaction, id: string, sourceId: string, { title, titleSource, parentId, sideSource }: ChatFork): Promise<void> {
  const source = await tx.selectFrom('threads').selectAll().where('id', '=', sourceId).executeTakeFirst();
  if (!source || (parentId && !(await isOwnChat(tx, parentId)))) {
    throw new Error(copy.system.chats.conversationNotFound);
  }

  const now = Date.now();
  await tx
    .insertInto('threads')
    .values({
      id,
      title,
      title_source: titleSource,
      kind: sideSource ? 'side' : 'chat',
      workspace: source.workspace,
      workspace_id: source.workspace_id,
      project_id: source.project_id,
      parent_thread_id: parentId,
      model: source.model,
      mode: source.mode,
      permission: source.permission,
      sandbox: source.sandbox,
      created_at: now,
      updated_at: now
    })
    .execute();
  if (sideSource) {
    await tx
      .insertInto('side_chats')
      .values({ thread_id: id, source_type: sideSource.type, source_label: sideSource.label, quote: sideSource.quote })
      .execute();
  }
}

export function forkChat(db: AppDb, sourceId: string, fork: ChatFork): Promise<Omit<ForkedChat, 'chat'> & { id: string }> {
  const id = randomUUID();

  return db.transaction().execute(async (tx) => {
    await insertLike(tx, id, sourceId, fork);
    if (fork.items) {
      await copyItems(tx, sourceId, id, fork.items.beforeItemId);
    }

    await copyState(tx, sourceId, id, fork.upToCheckpointId);
    const documents = fork.hasDocuments ? await copyArtifacts(tx, sourceId, id) : [];
    const comments = fork.hasDocuments ? await copyComments(tx, sourceId, id, documents) : [];

    return { id, documents, comments };
  });
}

export async function rewindChat(db: AppDb, id: string, { itemId, upToCheckpointId }: ChatCut): Promise<void> {
  await db.transaction().execute(async (tx) => {
    if (!(await isOwnChat(tx, id))) {
      throw new Error(copy.system.chats.conversationNotFound);
    }

    await tx.deleteFrom('items').where('thread_id', '=', id).where('id', '>=', itemId).execute();
    await cutState(tx, id, upToCheckpointId);
    await tx.updateTable('thread_meta').set({ queue: null, usage: null }).where('thread_id', '=', id).execute();
    await tx.updateTable('threads').set({ updated_at: Date.now() }).where('id', '=', id).execute();
  });
}

export async function deleteChat(db: AppDb, id: string): Promise<void> {
  await db.transaction().execute(async (tx) => {
    // The saved state has no owner of its own to be narrowed by, so it goes only with a chat that is the caller's.
    if (await isOwnChat(tx, id)) {
      await deleteState(tx, id);
      await tx.deleteFrom('threads').where('id', '=', id).execute();
    }
  });
}
