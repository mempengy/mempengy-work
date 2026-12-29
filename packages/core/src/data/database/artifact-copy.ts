import { copy } from '@mempengy/themes/active';
import { insertReturningId } from '../../storage';
import { newBlockId } from '../../doc-blocks';
import type { AppDb } from '../../domains';

/** Copy all artifacts (and their version history) from one thread to another. Returns oldDocId -> newDocId. */
export async function copyArtifacts(db: AppDb, fromThreadId: string, toThreadId: string): Promise<Map<number, number>> {
  const docMap = new Map<number, number>();
  const docs = await db.selectFrom('artifacts').selectAll().where('thread_id', '=', fromThreadId).orderBy('id', 'asc').execute();
  if (!docs.length) {
    return docMap;
  }

  await db.transaction().execute(async (tx) => {
    const target = await tx.selectFrom('threads').select('id').where('id', '=', toThreadId).executeTakeFirst();
    if (!target) {
      throw new Error(copy.system.chats.conversationNotFound);
    }

    for (const { id, ...document } of docs) {
      const newId = await insertReturningId(tx, tx.insertInto('artifacts').values({ ...document, thread_id: toThreadId }));
      docMap.set(id, newId);
      // Block IDs are unique across documents, so the copy gets IDs of its own.
      const blockIds = new Map<string, string>();
      const copied = await tx.selectFrom('doc_blocks').selectAll().where('artifact_id', '=', id).execute();
      if (copied.length) {
        await tx
          .insertInto('doc_blocks')
          .values(
            copied.map((block) => {
              const copyId = newBlockId();
              blockIds.set(block.id, copyId);

              return { ...block, id: copyId, artifact_id: newId };
            })
          )
          .execute();
      }

      const versions = await tx.selectFrom('artifact_versions').selectAll().where('doc_id', '=', id).orderBy('id', 'asc').execute();
      for (const { id: versionId, ...version } of versions) {
        const copyVersionId = await insertReturningId(tx, tx.insertInto('artifact_versions').values({ ...version, doc_id: newId }));
        const savedBlocks = await tx.selectFrom('doc_block_versions').selectAll().where('version_id', '=', versionId).execute();
        if (savedBlocks.length) {
          await tx
            .insertInto('doc_block_versions')
            .values(
              // oxlint-disable-next-line no-unused-vars -- `id` is dropped so that each copy gets its own
              savedBlocks.map(({ id: _, ...block }) => ({
                ...block,
                version_id: copyVersionId,
                block_id: blockIds.get(block.block_id) ?? newBlockId()
              }))
            )
            .execute();
        }
      }
    }
  });

  return docMap;
}
