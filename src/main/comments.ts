import { insertWithId } from './persistence/insert';
import type { Selectable } from 'kysely';
import type { Comment, FileAnchor } from '../shared/ipc';
import { toActor, type Actor } from '../shared/actor';
import type { AppDb } from './persistence';
import type { CommentsTable } from './persistence/schema';
import { wordsOfAnchor } from './file-engine';
import { DocBlockStore } from './doc-blocks';
import { blocksOfSpan } from './comment-follow';
import { anchorAt, matchQuote, placeQuote, type QuoteAnchor } from '../shared/quote-anchor';
import { copy as catalog } from '../themes/active';

/** The model reads an author as user or agent; the persona and huddle members are both the agent. */
const who = (actor: Actor) => (actor === 'user' ? 'user' : 'agent');

/** Comment threads on a document. Anchored by the quoted text, not by position, so they survive edits and markdown round trips. */
export class CommentStore {
  private readonly blocks: DocBlockStore;

  constructor(private readonly db: AppDb) {
    this.blocks = new DocBlockStore(db);
  }

  private row = (row: Selectable<CommentsTable>): Comment => ({
    id: row.id,
    docId: row.doc_id,
    parentId: row.parent_id,
    quote: row.quote,
    anchor: row.anchor ? (JSON.parse(row.anchor) as QuoteAnchor) : null,
    pin: row.pin ? (JSON.parse(row.pin) as FileAnchor) : null,
    body: row.body,
    author: toActor(row.author),
    resolved: Boolean(row.resolved),
    createdAt: row.created_at
  });

  /** Comments of one document, or of the whole chat when docId is omitted. */
  async list(threadId: string, docId?: number): Promise<Comment[]> {
    let query = this.db.selectFrom('comments').selectAll().where('thread_id', '=', threadId);
    if (docId) {
      query = query.where('doc_id', '=', docId);
    }

    const rows = await query.orderBy('id', 'asc').execute();

    return rows.map(this.row);
  }

  /**
   * The anchor of a quote that came without one, as an agent's does: read from the document. Words that stand in several places are
   * refused, since nothing says which was meant.
   */
  private async anchorInDocument(threadId: string, docId: number, quote: string): Promise<QuoteAnchor | undefined> {
    const document = await this.documentOf(threadId, docId);
    if (!document || !quote) {
      return undefined;
    }

    const places = matchQuote(document.markdown, quote);
    if (places.length > 1) {
      throw new Error(catalog.system.comments.ambiguousQuote(places.length));
    }

    const spans = places[0];

    return spans && anchorAt(document.markdown, [spans[0][0], spans[spans.length - 1][1]], quote);
  }

  /** The document's text and blocks, when it is a written document of this chat. */
  private async documentOf(threadId: string, docId: number) {
    const row = await this.db.selectFrom('artifacts').select(['markdown', 'kind']).where('id', '=', docId).where('thread_id', '=', threadId).executeTakeFirst();

    return row?.kind === 'doc' ? { markdown: row.markdown, blocks: await this.blocks.list(docId) } : null;
  }

  /** The blocks a quote lies in, for the comment to be followed in. Nothing when the quote is not found in the document. */
  private async blocksOfQuote(threadId: string, docId: number, quote: string, anchor: QuoteAnchor | null | undefined) {
    const document = await this.documentOf(threadId, docId);
    const placed = document && quote ? placeQuote(document.markdown, quote, anchor) : null;

    return placed && document ? blocksOfSpan(document.blocks, [placed.spans[0][0], placed.spans[placed.spans.length - 1][1]]) : null;
  }

  async add(
    threadId: string,
    docId: number,
    { quote, body, author, anchor, pin }: { quote: string; body: string; author: Actor; anchor?: QuoteAnchor; pin?: FileAnchor }
  ): Promise<Comment> {
    const text = body.trim();
    if (!text) {
      throw new Error(catalog.system.comments.emptyComment);
    }

    const kept = quote.trim().slice(0, 2000);
    const found = anchor ?? (await this.anchorInDocument(threadId, docId, kept));
    const placed = await this.blocksOfQuote(threadId, docId, kept, found);

    const { id } = await insertWithId(
      this.db,
      this.db.insertInto('comments').values({
        thread_id: threadId,
        doc_id: docId,
        parent_id: null,
        quote: kept,
        anchor: found ? JSON.stringify(found) : null,
        pin: pin ? JSON.stringify(pin) : null,
        block_ids: placed?.blockIds ?? null,
        block_text: placed?.blockText ?? null,
        body: text,
        author,
        created_at: Date.now()
      })
    );
    const row = await this.db.selectFrom('comments').selectAll().where('id', '=', id).executeTakeFirstOrThrow();

    return this.row(row);
  }

  /**
   * Keeps a comment's anchor in step with the text around its quote, as the screen last saw it. Ignored when the comment has
   * since been moved to other words, which that anchor says nothing about.
   */
  async setAnchor(threadId: string, id: number, anchor: QuoteAnchor, quote: string): Promise<void> {
    await this.db
      .updateTable('comments')
      .set({ anchor: JSON.stringify(anchor) })
      .where('id', '=', id)
      .where('thread_id', '=', threadId)
      .where('quote', '=', quote)
      .execute();
  }

  /** Puts a file comment where its pin now points, and names the place as it is called now. */
  async setPin(threadId: string, id: number, pin: FileAnchor, quote?: string): Promise<void> {
    await this.db
      .updateTable('comments')
      .set({ pin: JSON.stringify(pin), ...(quote === undefined ? {} : { quote }) })
      .where('id', '=', id)
      .where('thread_id', '=', threadId)
      .where('parent_id', 'is', null)
      .execute();
  }

  async reply(threadId: string, parentId: number, body: string, author: Actor): Promise<Comment> {
    const text = body.trim();
    if (!text) {
      throw new Error(catalog.system.comments.emptyReply);
    }

    const root = await this.db
      .selectFrom('comments')
      .select('doc_id')
      .where('id', '=', parentId)
      .where('thread_id', '=', threadId)
      .where('parent_id', 'is', null)
      .executeTakeFirst();
    if (!root) {
      throw new Error(catalog.system.comments.noThread(parentId));
    }

    const { id } = await insertWithId(
      this.db,
      this.db
        .insertInto('comments')
        .values({ thread_id: threadId, doc_id: root.doc_id, parent_id: parentId, quote: '', body: text, author, created_at: Date.now() })
    );
    const row = await this.db.selectFrom('comments').selectAll().where('id', '=', id).executeTakeFirstOrThrow();

    return this.row(row);
  }

  /** Puts a thread on new wording, for when its passage has been rewritten: otherwise it would have no place left to show. */
  async move(threadId: string, id: number, quote: string): Promise<void> {
    const root = (await this.list(threadId)).find((comment) => comment.id === id && comment.parentId === null);
    if (!root) {
      throw new Error(catalog.system.comments.noThread(id));
    }

    const kept = quote.trim().slice(0, 2000);
    const anchor = await this.anchorInDocument(threadId, root.docId, kept);
    if (!anchor) {
      throw new Error(catalog.system.comments.quoteNotFound);
    }

    const placed = await this.blocksOfQuote(threadId, root.docId, kept, anchor);
    await this.db
      .updateTable('comments')
      .set({
        quote: kept,
        anchor: JSON.stringify(anchor),
        original_quote: null,
        block_ids: placed?.blockIds ?? null,
        block_text: placed?.blockText ?? null
      })
      .where('id', '=', id)
      .execute();
  }

  /** An agent resolves only what an agent raised: whether the user's own comment is dealt with is for the user to say. */
  async resolveByAgent(threadId: string, id: number): Promise<void> {
    const root = (await this.list(threadId)).find((comment) => comment.id === id && comment.parentId === null);
    if (root?.author === 'user') {
      throw new Error(catalog.system.comments.userResolves(id));
    }

    await this.resolve(threadId, id, true);
  }

  async resolve(threadId: string, id: number, resolved: boolean): Promise<void> {
    const result = await this.db
      .updateTable('comments')
      .set({ resolved: resolved ? 1 : 0 })
      .where('id', '=', id)
      .where('thread_id', '=', threadId)
      .where('parent_id', 'is', null)
      .executeTakeFirst();
    if (!Number(result.numUpdatedRows)) {
      throw new Error(catalog.system.comments.noThread(id));
    }
  }

  /** Deleting a thread's first comment removes the whole thread (replies cascade). */
  async delete(threadId: string, id: number): Promise<void> {
    await this.db.deleteFrom('comments').where('id', '=', id).where('thread_id', '=', threadId).execute();
  }

  /** Copy all comment threads from one conversation to another, remapping document ids via docMap. */
  async copyThread(fromThreadId: string, toThreadId: string, docMap: Map<number, number>): Promise<Map<number, number>> {
    const rows = await this.db.selectFrom('comments').selectAll().where('thread_id', '=', fromThreadId).orderBy('id', 'asc').execute();
    const idMap = new Map<number, number>();
    if (!rows.length) {
      return idMap;
    }

    await this.db.transaction().execute(async (tx) => {
      const copy = async (row: (typeof rows)[number], parentId: number | null) => {
        const inserted = await insertWithId(
          tx,
          tx.insertInto('comments').values({
            thread_id: toThreadId,
            doc_id: row.doc_id ? (docMap.get(row.doc_id) ?? 0) : 0,
            parent_id: parentId,
            quote: row.quote,
            anchor: row.anchor,
            pin: row.pin,
            original_quote: row.original_quote,
            body: row.body,
            author: row.author,
            resolved: row.resolved,
            created_at: row.created_at
          })
        );

        return inserted.id;
      };

      for (const row of rows.filter((row) => row.parent_id === null)) {
        idMap.set(row.id, await copy(row, null));
      }

      for (const row of rows.filter((row) => row.parent_id !== null)) {
        const newParent = idMap.get(row.parent_id!);
        if (newParent) {
          idMap.set(row.id, await copy(row, newParent));
        }
      }
    });

    return idMap;
  }

  /** Open threads as text for the model, grouped by the document they are on. */
  async describeOpen(threadId: string, titles: Map<number, string> = new Map()): Promise<string> {
    const all = await this.list(threadId);
    const open = all.filter((comment) => comment.parentId === null && !comment.resolved);
    if (!open.length) {
      return 'There are no open comments.';
    }

    return open
      .map((thread) => {
        const replies = all.filter((comment) => comment.parentId === thread.id).map((comment) => `    ${who(comment.author)}: ${comment.body}`);
        const doc = thread.docId ? ` [artifact #${thread.docId}${titles.get(thread.docId) ? ` "${titles.get(thread.docId)}"` : ''}]` : '';

        const pinned = thread.pin ? (wordsOfAnchor(thread.pin)?.line ?? '') : '';

        return `#${thread.id}${doc} on "${thread.quote}"${pinned ? `\n  ${pinned}` : ''}\n  ${who(thread.author)}: ${thread.body}${replies.length ? `\n${replies.join('\n')}` : ''}`;
      })
      .join('\n\n');
  }
}
