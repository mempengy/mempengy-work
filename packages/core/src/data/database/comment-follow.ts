// Moving a document's comments with its text, in the database.
import type { AppDb } from '../../domains';
import { followPlaces, type CommentBlock, type LostComment } from '../../comment-follow';

/** Moves every thread of a document onto its blocks as they are now, and returns those that lost their words. */
export async function followComments(
  tx: Pick<AppDb, 'selectFrom' | 'updateTable'>,
  { threadId, docId }: { threadId: string; docId: number },
  blocks: CommentBlock[]
): Promise<LostComment[]> {
  const rows = await tx
    .selectFrom('comments')
    .selectAll()
    .where('thread_id', '=', threadId)
    .where('doc_id', '=', docId)
    .where('parent_id', 'is', null)
    .execute();
  if (!rows.length) {
    return [];
  }

  const places = rows.map((row) => ({
    id: row.id,
    quote: row.quote,
    originalQuote: row.original_quote,
    anchor: row.anchor,
    blockIds: row.block_ids,
    blockText: row.block_text,
    isResolved: Boolean(row.resolved)
  }));
  let followed;
  try {
    followed = followPlaces(places, blocks);
  } catch (e) {
    // What cannot be worked out never fails the write it belongs to.
    console.error('Could not move the comments with the text', e);

    return [];
  }

  for (const { id, quote, anchor, originalQuote, blockIds, blockText } of followed.moved) {
    await tx
      .updateTable('comments')
      .set({
        quote,
        anchor,
        original_quote: originalQuote,
        ...(blockIds === undefined ? {} : { block_ids: blockIds, block_text: blockText })
      })
      .where('id', '=', id)
      .execute();
  }

  return followed.lost;
}
