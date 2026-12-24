import { asc, eq } from 'drizzle-orm';
import { newBlockId } from './doc-blocks';
import type { orm as ormOf } from './migrations';
import { artifactVersions, artifacts, docBlockVersions, docBlocks } from './schema';

type Orm = ReturnType<typeof ormOf>;

/** Copy all artifacts (and their version history) from one thread to another. Returns oldDocId -> newDocId. */
export function copyArtifacts(orm: Orm, fromThreadId: string, toThreadId: string): Map<number, number> {
  const docMap = new Map<number, number>();
  const docs = orm.select().from(artifacts).where(eq(artifacts.threadId, fromThreadId)).orderBy(asc(artifacts.id)).all();
  if (!docs.length) {
    return docMap;
  }

  orm.transaction((tx) => {
    for (const { id, ...document } of docs) {
      const newId = tx
        .insert(artifacts)
        .values({ ...document, threadId: toThreadId })
        .returning({ id: artifacts.id })
        .get().id;
      docMap.set(id, newId);
      // Block IDs are unique across documents, so the copy gets IDs of its own.
      const blockIds = new Map<string, string>();
      const copied = tx.select().from(docBlocks).where(eq(docBlocks.artifactId, id)).all();
      if (copied.length) {
        tx.insert(docBlocks)
          .values(
            copied.map((block) => {
              const copyId = newBlockId();
              blockIds.set(block.id, copyId);

              return { ...block, id: copyId, artifactId: newId };
            })
          )
          .run();
      }

      const versions = tx.select().from(artifactVersions).where(eq(artifactVersions.docId, id)).orderBy(asc(artifactVersions.id)).all();
      for (const { id: versionId, ...version } of versions) {
        const copyVersionId = tx
          .insert(artifactVersions)
          .values({ ...version, docId: newId })
          .returning({ id: artifactVersions.id })
          .get().id;
        const savedBlocks = tx.select().from(docBlockVersions).where(eq(docBlockVersions.versionId, versionId)).all();
        if (savedBlocks.length) {
          tx.insert(docBlockVersions)
            .values(
              // oxlint-disable-next-line no-unused-vars -- `id` is dropped so that each copy gets its own
              savedBlocks.map(({ id: _, ...block }) => ({ ...block, versionId: copyVersionId, blockId: blockIds.get(block.blockId) ?? newBlockId() }))
            )
            .run();
        }
      }
    }
  });

  return docMap;
}
