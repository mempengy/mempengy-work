import { and, eq, isNull } from 'drizzle-orm';
import { followQuotes } from '../shared/follow-quote';
import { joinBlocks } from '../shared/block-merge';
import { anchorAt, matchQuote, placeQuote, type QuoteAnchor, type Span } from '../shared/quote-anchor';
import type { orm } from './migrations';
import { comments } from './schema';

/** A comment whose words an edit took away. */
export interface LostComment {
  id: number;
  quote: string;
}

type Row = typeof comments.$inferSelect;

/** A block of a document, as the comments see it. */
interface CommentBlock {
  id: string;
  text: string;
  tight: boolean;
}

/** A document's blocks laid out as its text, with where each starts. */
function layOut(blocks: CommentBlock[]) {
  const starts: number[] = [];
  let at = 0;
  blocks.forEach((block, i) => {
    starts.push(at);
    const gap = block.tight ? 1 : 2;
    at += block.text.length + (i < blocks.length - 1 ? gap : 0);
  });

  return { text: joinBlocks(blocks), starts };
}

/** The blocks a stretch of the document's text lies in: their IDs, and their text as the comment will be compared with later. */
export function blocksOfSpan(blocks: CommentBlock[], [start, end]: Span): { blockIds: string; blockText: string } | null {
  const { starts } = layOut(blocks);
  const within = blocks.filter((block, i) => starts[i] < Math.max(end, start + 1) && starts[i] + block.text.length >= start);

  return within.length ? { blockIds: JSON.stringify(within.map((block) => block.id)), blockText: joinBlocks(within) } : null;
}

/** Where words stand in the document, if they stand in exactly one place. */
function findIn(text: string, wanted: (string | null | undefined)[]): { quote: string; span: Span } | null {
  for (const quote of wanted) {
    const places = quote ? matchQuote(text, quote) : [];
    if (quote && places.length === 1) {
      return { quote, span: [places[0][0][0], places[0][places[0].length - 1][1]] };
    }
  }

  return null;
}

/** Where a comment is now: in the blocks it was on, wherever those have gone, else anywhere in the document its words are. */
function locate(row: Row, blocks: CommentBlock[], documentText: string): { quote: string; span: Span } | 'lost' | null {
  const ids: string[] = row.blockIds ? JSON.parse(row.blockIds) : [];
  const present = blocks.map((block, i) => ({ block, i })).filter(({ block }) => ids.includes(block.id));
  const isContiguous = present.length > 0 && present.every(({ i }, at) => at === 0 || i === present[at - 1].i + 1);
  let outcome: ReturnType<typeof followQuotes>[number] = null;
  if (isContiguous) {
    const run = joinBlocks(present.map(({ block }) => block));
    const { starts } = layOut(blocks);
    const offset = starts[present[0].i];
    outcome = followQuotes(row.blockText ?? run, run, [{ quote: row.quote, originalQuote: row.originalQuote, anchor: null }])[0];
    const quote = outcome && outcome !== 'lost' ? outcome.quote : row.quote;
    const inRun = outcome === 'lost' ? null : (placeQuote(run, quote, null)?.spans ?? null);
    if (inRun) {
      return { quote, span: [offset + inRun[0][0], offset + inRun[inRun.length - 1][1]] };
    }
  }

  // The blocks are gone or apart, or the words are not in them: look for the words themselves.
  const found = findIn(documentText, [row.quote, row.originalQuote]);

  return found ?? (outcome === 'lost' || !present.length ? 'lost' : null);
}

/**
 * Keeps each comment of a document on its words when the document changes, whoever changed it. A comment knows the blocks its words
 * are in, so it is followed inside them however they move, and an edit elsewhere does not touch it. Returns the open comments that
 * have just lost their words; those are left as they were, so that the words coming back finds them.
 */
export function followComments(
  database: ReturnType<typeof orm>,
  { threadId, docId }: { threadId: string; docId: number },
  blocks: CommentBlock[]
): LostComment[] {
  const rows = database
    .select()
    .from(comments)
    .where(and(eq(comments.threadId, threadId), eq(comments.docId, docId), isNull(comments.parentId)))
    .all();
  if (!rows.length) {
    return [];
  }

  const { text: documentText } = layOut(blocks);
  const lost: LostComment[] = [];
  database.transaction((transaction) => {
    for (const row of rows) {
      const where = locate(row, blocks, documentText);
      if (where === 'lost') {
        if (!row.resolved) {
          lost.push({ id: row.id, quote: row.quote });
        }

        continue;
      }

      if (!where) {
        continue;
      }

      const first = row.originalQuote ?? row.quote;
      const anchor = anchorAt(documentText, where.span, where.quote);
      const placed = blocksOfSpan(blocks, where.span);
      const before = row.anchor ? (JSON.parse(row.anchor) as QuoteAnchor) : null;
      if (where.quote === row.quote && JSON.stringify(before) === JSON.stringify(anchor) && placed?.blockText === row.blockText) {
        continue;
      }

      transaction
        .update(comments)
        .set({ quote: where.quote, anchor: JSON.stringify(anchor), originalQuote: where.quote === first ? null : first, ...(placed ?? {}) })
        .where(eq(comments.id, row.id))
        .run();
    }
  });

  return lost;
}
