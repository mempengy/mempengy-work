import type { DatabaseSync } from 'node:sqlite';
import { and, asc, eq, isNull } from 'drizzle-orm';
import type { Comment } from '../shared/ipc';
import { toActor, type Actor } from '../shared/actor';
import { orm } from './migrations';
import { artifacts, comments } from './schema';
import { pinLine } from '../shared/pin-words';
import type { SlidePin } from '../shared/slide-pin';
import { DocBlockStore } from './doc-blocks';
import { blocksOfSpan } from './comment-follow';
import { anchorAt, matchQuote, placeQuote, type QuoteAnchor } from '../shared/quote-anchor';
import { copy as catalog } from '../themes/active';

/** The model reads an author as user or agent; the persona and huddle members are both the agent. */
const who = (actor: Actor) => (actor === 'user' ? 'user' : 'agent');

/** Comment threads on a document. Anchored by the quoted text, not by position, so they survive edits and markdown round trips. */
export class CommentStore {
  private orm;
  private readonly blocks: DocBlockStore;
  constructor(db: DatabaseSync) {
    this.orm = orm(db);
    this.blocks = new DocBlockStore(db);
  }

  private row = (row: typeof comments.$inferSelect): Comment => ({
    id: row.id,
    docId: row.docId,
    parentId: row.parentId,
    quote: row.quote,
    anchor: row.anchor ? (JSON.parse(row.anchor) as QuoteAnchor) : null,
    pin: row.pin ? (JSON.parse(row.pin) as SlidePin) : null,
    body: row.body,
    author: toActor(row.author),
    resolved: !!row.resolved,
    createdAt: row.createdAt
  });

  /** Comments of one document, or of the whole chat when docId is omitted. */
  list(threadId: string, docId?: number): Comment[] {
    const where = docId ? and(eq(comments.threadId, threadId), eq(comments.docId, docId)) : eq(comments.threadId, threadId);

    return this.orm.select().from(comments).where(where).orderBy(asc(comments.id)).all().map(this.row);
  }

  /**
   * The anchor of a quote that came without one, as an agent's does: read from the document. Words that stand in several places are
   * refused, since nothing says which was meant.
   */
  private anchorInDocument(threadId: string, docId: number, quote: string): QuoteAnchor | undefined {
    const document = this.documentOf(threadId, docId);
    if (!document || !quote) {
      return;
    }

    const places = matchQuote(document.markdown, quote);
    if (places.length > 1) {
      throw new Error(catalog.system.comments.ambiguousQuote(places.length));
    }

    const spans = places[0];

    return spans && anchorAt(document.markdown, [spans[0][0], spans[spans.length - 1][1]], quote);
  }

  /** The document's text and blocks, when it is a written document of this chat. A document from before blocks were stored has its text only. */
  private documentOf(threadId: string, docId: number) {
    const row = this.orm
      .select({ markdown: artifacts.markdown, kind: artifacts.kind })
      .from(artifacts)
      .where(and(eq(artifacts.id, docId), eq(artifacts.threadId, threadId)))
      .get();

    return row?.kind === 'doc' ? { markdown: row.markdown, blocks: this.blocks.list(docId) } : null;
  }

  /** The blocks a quote lies in, for the comment to be followed in. Nothing when the quote is not found in the document. */
  private blocksOfQuote(threadId: string, docId: number, quote: string, anchor: QuoteAnchor | null | undefined) {
    const document = this.documentOf(threadId, docId);
    const placed = document && quote ? placeQuote(document.markdown, quote, anchor) : null;

    return placed && document ? blocksOfSpan(document.blocks, [placed.spans[0][0], placed.spans[placed.spans.length - 1][1]]) : null;
  }

  add(
    threadId: string,
    docId: number,
    { quote, body, author, anchor, pin }: { quote: string; body: string; author: Actor; anchor?: QuoteAnchor; pin?: SlidePin }
  ): Comment {
    const text = body.trim();
    if (!text) {
      throw new Error(catalog.system.comments.emptyComment);
    }

    const kept = quote.trim().slice(0, 2000);
    const found = anchor ?? this.anchorInDocument(threadId, docId, kept);

    const row = this.orm
      .insert(comments)
      .values({
        threadId,
        docId,
        parentId: null,
        quote: kept,
        anchor: found && JSON.stringify(found),
        pin: pin && JSON.stringify(pin),
        ...this.blocksOfQuote(threadId, docId, kept, found),
        body: text,
        author,
        createdAt: Date.now()
      })
      .returning()
      .get();

    return this.row(row);
  }

  /**
   * Keeps a comment's anchor in step with the text around its quote, as the screen last saw it. Ignored when the comment has
   * since been moved to other words, which that anchor says nothing about.
   */
  setAnchor(threadId: string, id: number, anchor: QuoteAnchor, quote: string) {
    this.orm
      .update(comments)
      .set({ anchor: JSON.stringify(anchor) })
      .where(and(eq(comments.id, id), eq(comments.threadId, threadId), eq(comments.quote, quote)))
      .run();
  }

  /** Puts a slide comment where its pin now points, and names the slide as it is numbered now. */
  setPin(threadId: string, id: number, pin: SlidePin, quote?: string) {
    this.orm
      .update(comments)
      .set({ pin: JSON.stringify(pin), ...(quote === undefined ? {} : { quote }) })
      .where(and(eq(comments.id, id), eq(comments.threadId, threadId), isNull(comments.parentId)))
      .run();
  }

  reply(threadId: string, parentId: number, body: string, author: Actor): Comment {
    const text = body.trim();
    if (!text) {
      throw new Error(catalog.system.comments.emptyReply);
    }

    const root = this.orm
      .select({ docId: comments.docId })
      .from(comments)
      .where(and(eq(comments.id, parentId), eq(comments.threadId, threadId), isNull(comments.parentId)))
      .get();
    if (!root) {
      throw new Error(catalog.system.comments.noThread(parentId));
    }

    const row = this.orm
      .insert(comments)
      .values({ threadId, docId: root.docId, parentId, quote: '', body: text, author, createdAt: Date.now() })
      .returning()
      .get();

    return this.row(row);
  }

  /** Puts a thread on new wording, for when its passage has been rewritten: otherwise it would have no place left to show. */
  move(threadId: string, id: number, quote: string) {
    const root = this.list(threadId).find((comment) => comment.id === id && comment.parentId === null);
    if (!root) {
      throw new Error(catalog.system.comments.noThread(id));
    }

    const kept = quote.trim().slice(0, 2000);
    const anchor = this.anchorInDocument(threadId, root.docId, kept);
    if (!anchor) {
      throw new Error(catalog.system.comments.quoteNotFound);
    }

    this.orm
      .update(comments)
      .set({ quote: kept, anchor: JSON.stringify(anchor), originalQuote: null, ...this.blocksOfQuote(threadId, root.docId, kept, anchor) })
      .where(eq(comments.id, id))
      .run();
  }

  /** An agent resolves only what an agent raised: whether the user's own comment is dealt with is for the user to say. */
  resolveByAgent(threadId: string, id: number) {
    const root = this.list(threadId).find((comment) => comment.id === id && comment.parentId === null);
    if (root?.author === 'user') {
      throw new Error(catalog.system.comments.userResolves(id));
    }

    this.resolve(threadId, id, true);
  }

  resolve(threadId: string, id: number, resolved: boolean) {
    const row = this.orm
      .update(comments)
      .set({ resolved: resolved ? 1 : 0 })
      .where(and(eq(comments.id, id), eq(comments.threadId, threadId), isNull(comments.parentId)))
      .run();
    if (!row.changes) {
      throw new Error(catalog.system.comments.noThread(id));
    }
  }

  /** Deleting a thread's first comment removes the whole thread (replies cascade). */
  delete(threadId: string, id: number) {
    this.orm
      .delete(comments)
      .where(and(eq(comments.id, id), eq(comments.threadId, threadId)))
      .run();
  }

  /** Copy all comment threads from one conversation to another, remapping document ids via docMap. */
  copyThread(fromThreadId: string, toThreadId: string, docMap: Map<number, number>): Map<number, number> {
    const rows = this.orm.select().from(comments).where(eq(comments.threadId, fromThreadId)).orderBy(asc(comments.id)).all();
    const idMap = new Map<number, number>();
    if (!rows.length) {
      return idMap;
    }

    this.orm.transaction((tx) => {
      const copy = (row: (typeof rows)[number], parentId: number | null) =>
        tx
          .insert(comments)
          .values({
            threadId: toThreadId,
            docId: row.docId ? (docMap.get(row.docId) ?? 0) : 0,
            parentId,
            quote: row.quote,
            anchor: row.anchor,
            pin: row.pin,
            originalQuote: row.originalQuote,
            body: row.body,
            author: row.author,
            resolved: row.resolved,
            createdAt: row.createdAt
          })
          .returning({ id: comments.id })
          .get().id;
      for (const row of rows.filter((row) => row.parentId === null)) {
        idMap.set(row.id, copy(row, null));
      }

      for (const row of rows.filter((row) => row.parentId !== null)) {
        const newParent = idMap.get(row.parentId!);
        if (newParent) {
          idMap.set(row.id, copy(row, newParent));
        }
      }
    });

    return idMap;
  }

  /** Open threads as text for the model, grouped by the document they are on. */
  describeOpen(threadId: string, titles: Map<number, string> = new Map()): string {
    const all = this.list(threadId);
    const open = all.filter((comment) => comment.parentId === null && !comment.resolved);
    if (!open.length) {
      return 'There are no open comments.';
    }

    return open
      .map((thread) => {
        const replies = all.filter((comment) => comment.parentId === thread.id).map((comment) => `    ${who(comment.author)}: ${comment.body}`);
        const doc = thread.docId ? ` [artifact #${thread.docId}${titles.get(thread.docId) ? ` "${titles.get(thread.docId)}"` : ''}]` : '';

        const pinned = thread.pin ? pinLine(thread.pin) : '';

        return `#${thread.id}${doc} on "${thread.quote}"${pinned ? `\n  ${pinned}` : ''}\n  ${who(thread.author)}: ${thread.body}${replies.length ? `\n${replies.join('\n')}` : ''}`;
      })
      .join('\n\n');
  }
}
