import type { DatabaseSync } from 'node:sqlite';
import { and, asc, eq, isNull } from 'drizzle-orm';
import type { Comment } from '../shared/ipc';
import { toActor, type Actor } from '../shared/actor';
import { orm } from './migrations';
import { comments } from './schema';
import { copy as catalog } from '../themes/active';

/** The model reads an author as user or agent; the persona and huddle members are both the agent. */
const who = (a: Actor) => (a === 'user' ? 'user' : 'agent');

/** Comment threads on a document. Anchored by the quoted text, not by position, so they survive edits and markdown round trips. */
export class CommentStore {
  private orm;
  constructor(db: DatabaseSync) {
    this.orm = orm(db);
  }

  private row = (r: typeof comments.$inferSelect): Comment => ({
    id: r.id,
    docId: r.docId,
    parentId: r.parentId,
    quote: r.quote,
    body: r.body,
    author: toActor(r.author),
    resolved: !!r.resolved,
    createdAt: r.createdAt
  });

  /** Comments of one document, or of the whole chat when docId is omitted. */
  list(threadId: string, docId?: number): Comment[] {
    const where = docId ? and(eq(comments.threadId, threadId), eq(comments.docId, docId)) : eq(comments.threadId, threadId);

    return this.orm.select().from(comments).where(where).orderBy(asc(comments.id)).all().map(this.row);
  }

  add(threadId: string, docId: number, quote: string, body: string, author: Actor): Comment {
    const text = body.trim();
    if (!text) {
      throw new Error(catalog.system.comments.emptyComment);
    }

    const r = this.orm
      .insert(comments)
      .values({ threadId, docId, parentId: null, quote: quote.trim().slice(0, 2000), body: text, author, createdAt: Date.now() })
      .returning()
      .get();

    return this.row(r);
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

    const r = this.orm
      .insert(comments)
      .values({ threadId, docId: root.docId, parentId, quote: '', body: text, author, createdAt: Date.now() })
      .returning()
      .get();

    return this.row(r);
  }

  resolve(threadId: string, id: number, resolved: boolean) {
    const r = this.orm
      .update(comments)
      .set({ resolved: resolved ? 1 : 0 })
      .where(and(eq(comments.id, id), eq(comments.threadId, threadId), isNull(comments.parentId)))
      .run();
    if (!r.changes) {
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
      const copy = (r: (typeof rows)[number], parentId: number | null) =>
        tx
          .insert(comments)
          .values({
            threadId: toThreadId,
            docId: r.docId ? (docMap.get(r.docId) ?? 0) : 0,
            parentId,
            quote: r.quote,
            body: r.body,
            author: r.author,
            resolved: r.resolved,
            createdAt: r.createdAt
          })
          .returning({ id: comments.id })
          .get().id;
      for (const r of rows.filter((x) => x.parentId === null)) {
        idMap.set(r.id, copy(r, null));
      }

      for (const r of rows.filter((x) => x.parentId !== null)) {
        const newParent = idMap.get(r.parentId!);
        if (newParent) {
          idMap.set(r.id, copy(r, newParent));
        }
      }
    });

    return idMap;
  }

  /** Open threads as text for the model, grouped by the document they are on. */
  describeOpen(threadId: string, titles: Map<number, string> = new Map()): string {
    const all = this.list(threadId);
    const open = all.filter((c) => c.parentId === null && !c.resolved);
    if (!open.length) {
      return 'There are no open comments.';
    }

    return open
      .map((t) => {
        const replies = all.filter((c) => c.parentId === t.id).map((c) => `    ${who(c.author)}: ${c.body}`);
        const doc = t.docId ? ` [artifact #${t.docId}${titles.get(t.docId) ? ` "${titles.get(t.docId)}"` : ''}]` : '';

        return `#${t.id}${doc} on "${t.quote}"\n  ${who(t.author)}: ${t.body}${replies.length ? `\n${replies.join('\n')}` : ''}`;
      })
      .join('\n\n');
  }
}
