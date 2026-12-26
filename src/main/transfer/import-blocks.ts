import type { DatabaseSync } from 'node:sqlite';
import { splitBlocks } from '../../shared/block-merge';
import { positionsBetween } from '../../shared/position-keys';
import { renderBlocks, newBlockId } from '../doc-blocks';

/**
 * A file carries the text of a document, not its blocks. The text arrives here once, so the documents and versions that came in
 * without blocks get new ones, each with an ID of its own. What is stored of a document is then what its blocks render to.
 */
export function buildImportedBlocks(db: DatabaseSync): void {
  const documents = db
    .prepare(
      `SELECT a.id, a.markdown, a.revision FROM artifacts a
       WHERE a.kind = 'doc' AND NOT EXISTS (SELECT 1 FROM doc_blocks b WHERE b.artifact_id = a.id)`
    )
    .all() as { id: number; markdown: string; revision: number }[];

  const deleteBlocks = db.prepare('DELETE FROM doc_blocks WHERE artifact_id = ?');
  const insertBlock = db.prepare('INSERT INTO doc_blocks (id, artifact_id, position, text, tight, changed_in) VALUES (?, ?, ?, ?, ?, ?)');
  const updateMarkdown = db.prepare('UPDATE artifacts SET markdown = ? WHERE id = ?');
  for (const document of documents) {
    const pieces = splitBlocks(document.markdown);
    const positions = positionsBetween(null, null, pieces.length);
    deleteBlocks.run(document.id);
    pieces.forEach((piece, i) => {
      insertBlock.run(newBlockId(), document.id, positions[i], piece.text, piece.tight ? 1 : 0, document.revision);
    });
    updateMarkdown.run(renderBlocks(pieces), document.id);
  }

  const versions = db
    .prepare(
      `SELECT v.id, v.markdown FROM artifact_versions v
       INNER JOIN artifacts a ON a.id = v.doc_id
       WHERE a.kind = 'doc' AND NOT EXISTS (SELECT 1 FROM doc_block_versions bv WHERE bv.version_id = v.id)`
    )
    .all() as { id: number; markdown: string }[];

  const insertVersionBlock = db.prepare('INSERT INTO doc_block_versions (version_id, block_id, position, text, tight) VALUES (?, ?, ?, ?, ?)');
  for (const version of versions) {
    const pieces = splitBlocks(version.markdown);
    pieces.forEach((piece, position) => {
      insertVersionBlock.run(version.id, newBlockId(), position, piece.text, piece.tight ? 1 : 0);
    });
  }
}
