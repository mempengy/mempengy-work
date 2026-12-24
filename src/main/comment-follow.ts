import { and, eq, isNull } from 'drizzle-orm';
import { followQuotes, type Followed } from '../shared/follow-quote';
import type { QuoteAnchor } from '../shared/quote-anchor';
import type { orm } from './migrations';
import { comments } from './schema';

/** A comment whose words an edit took away. */
export interface LostComment {
  id: number;
  quote: string;
}

type Row = typeof comments.$inferSelect;

/** The columns that put a comment on the words it was followed to. */
function moved(row: Row, { quote, anchor }: Followed) {
  const first = row.originalQuote ?? row.quote;

  return { quote, anchor: anchor && JSON.stringify(anchor), originalQuote: quote === first ? null : first };
}

/**
 * Keeps each comment of a document on its words when the text changes, whoever changed it. Returns the open comments that have
 * just lost theirs; those are left as they were, so that the words coming back finds them.
 */
export function followComments(
  database: ReturnType<typeof orm>,
  { threadId, docId }: { threadId: string; docId: number },
  before: string,
  after: string
): LostComment[] {
  const rows = database
    .select()
    .from(comments)
    .where(and(eq(comments.threadId, threadId), eq(comments.docId, docId), isNull(comments.parentId)))
    .all();
  if (!rows.length || before === after) {
    return [];
  }

  const outcomes = followQuotes(
    before,
    after,
    rows.map((row) => ({ quote: row.quote, originalQuote: row.originalQuote, anchor: row.anchor ? (JSON.parse(row.anchor) as QuoteAnchor) : null }))
  );
  const lost: LostComment[] = [];
  database.transaction((transaction) => {
    rows.forEach((row, i) => {
      const outcome = outcomes[i];
      if (outcome === 'lost') {
        if (!row.resolved) {
          lost.push({ id: row.id, quote: row.quote });
        }
      } else if (outcome) {
        transaction.update(comments).set(moved(row, outcome)).where(eq(comments.id, row.id)).run();
      }
    });
  });

  return lost;
}
