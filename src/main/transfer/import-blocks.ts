import { eq, notExists, and, sql } from 'drizzle-orm';
import type { DatabaseSync } from 'node:sqlite';
import { splitBlocks } from '../../shared/block-merge';
import { renderBlocks, newBlockId } from '../doc-blocks';
import { orm } from '../migrations';
import { artifactVersions, artifacts, docBlockVersions, docBlocks } from '../schema';
import { positionsBetween } from '../../shared/position-keys';

/**
 * A file carries the text of a document, not its blocks. The text arrives here once, so the documents and versions that came in
 * without blocks get new ones, each with an ID of its own. What is stored of a document is then what its blocks render to.
 */
export function buildImportedBlocks(db: DatabaseSync): void {
  const database = orm(db);
  const documents = database
    .select({ id: artifacts.id, markdown: artifacts.markdown, revision: artifacts.revision })
    .from(artifacts)
    .where(
      and(
        eq(artifacts.kind, 'doc'),
        notExists(
          database
            .select({ one: sql`1` })
            .from(docBlocks)
            .where(eq(docBlocks.artifactId, artifacts.id))
        )
      )
    )
    .all();
  for (const document of documents) {
    const pieces = splitBlocks(document.markdown);
    const positions = positionsBetween(null, null, pieces.length);
    database.delete(docBlocks).where(eq(docBlocks.artifactId, document.id)).run();
    if (pieces.length) {
      database
        .insert(docBlocks)
        .values(
          pieces.map((piece, i) => ({
            id: newBlockId(),
            artifactId: document.id,
            position: positions[i],
            text: piece.text,
            tight: piece.tight,
            changedIn: document.revision
          }))
        )
        .run();
    }

    database
      .update(artifacts)
      .set({ markdown: renderBlocks(pieces) })
      .where(eq(artifacts.id, document.id))
      .run();
  }

  const versions = database
    .select({ id: artifactVersions.id, markdown: artifactVersions.markdown })
    .from(artifactVersions)
    .innerJoin(artifacts, eq(artifacts.id, artifactVersions.docId))
    .where(
      and(
        eq(artifacts.kind, 'doc'),
        notExists(
          database
            .select({ one: sql`1` })
            .from(docBlockVersions)
            .where(eq(docBlockVersions.versionId, artifactVersions.id))
        )
      )
    )
    .all();
  for (const version of versions) {
    const pieces = splitBlocks(version.markdown);
    if (pieces.length) {
      database
        .insert(docBlockVersions)
        .values(pieces.map((piece, position) => ({ versionId: version.id, blockId: newBlockId(), position, text: piece.text, tight: piece.tight })))
        .run();
    }
  }
}
