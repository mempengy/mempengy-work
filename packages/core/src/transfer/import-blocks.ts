import { splitBlocks } from '@mempengy/shared/block-merge';
import { positionsBetween } from '@mempengy/shared/position-keys';
import { renderBlocks, newBlockId } from '../doc-blocks';
import type { AppDb } from '../domains';

/**
 * A file carries the text of a document, not its blocks. The text arrives here once, so the documents and versions that came in
 * without blocks get new ones, each with an ID of its own. What is stored of a document is then what its blocks render to.
 */
export async function buildImportedBlocks(db: AppDb): Promise<void> {
  const existingBlocks = new Set((await db.selectFrom('doc_blocks').select('artifact_id').distinct().execute()).map((row) => row.artifact_id));
  const documents = (await db.selectFrom('artifacts').select(['id', 'markdown', 'revision']).where('kind', '=', 'doc').execute()).filter(
    (document) => !existingBlocks.has(document.id)
  );

  for (const document of documents) {
    const pieces = splitBlocks(document.markdown);
    const positions = positionsBetween(null, null, pieces.length);
    await db.deleteFrom('doc_blocks').where('artifact_id', '=', document.id).execute();
    for (let i = 0; i < pieces.length; i++) {
      const piece = pieces[i];
      await db
        .insertInto('doc_blocks')
        .values({
          id: newBlockId(),
          artifact_id: document.id,
          position: positions[i],
          text: piece.text,
          tight: piece.tight ? 1 : 0,
          changed_in: document.revision
        })
        .execute();
    }

    await db
      .updateTable('artifacts')
      .set({ markdown: renderBlocks(pieces) })
      .where('id', '=', document.id)
      .execute();
  }

  const existingVersionBlocks = new Set((await db.selectFrom('doc_block_versions').select('version_id').distinct().execute()).map((row) => row.version_id));
  const versions = (
    await db
      .selectFrom('artifact_versions')
      .innerJoin('artifacts', 'artifacts.id', 'artifact_versions.doc_id')
      .select(['artifact_versions.id', 'artifact_versions.markdown'])
      .where('artifacts.kind', '=', 'doc')
      .execute()
  ).filter((version) => !existingVersionBlocks.has(version.id));

  for (const version of versions) {
    const pieces = splitBlocks(version.markdown);
    for (let position = 0; position < pieces.length; position++) {
      const piece = pieces[position];
      await db
        .insertInto('doc_block_versions')
        .values({
          version_id: version.id,
          block_id: newBlockId(),
          position,
          text: piece.text,
          tight: piece.tight ? 1 : 0
        })
        .execute();
    }
  }
}
