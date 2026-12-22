import { and, asc, eq, isNull, or } from 'drizzle-orm';
import { provisionalTitle } from '../shared/title';
import type { orm } from './migrations';
import { huddleMembers, items, sideChats, threads, workers, type ThreadKind, type TitleSource } from './schema';

type Database = Pick<ReturnType<typeof orm>, 'select' | 'update'>;

/** The titles and the opening line older builds wrote. They are fixed here: a change to the app's wording must not change how old rows are read. */
const OLD_DEFAULT_TITLE = 'New chat';
const oldSideTitle = (label: string) => `Side chat · ${label.slice(0, 42)}`;
const OLD_MEMBER_BRIEF = '[Huddle] Goal:';

interface FirstMessage {
  text: string;
  attachments?: { name: string }[];
}

function firstMessageOf(db: Database, threadId: string): FirstMessage | null {
  const row = db
    .select({ json: items.json })
    .from(items)
    .where(and(eq(items.threadId, threadId), eq(items.kind, 'user')))
    .orderBy(asc(items.id))
    .limit(1)
    .get();

  return row ? (JSON.parse(row.json) as FirstMessage) : null;
}

/** What a chat is, from the record its feature keeps. A member whose huddle went with a deleted chat is known only by the brief it opens with. */
function kindOf(db: Database, thread: { id: string; parentThreadId: string | null }, first: FirstMessage | null): ThreadKind {
  const isIn = (table: typeof sideChats | typeof huddleMembers | typeof workers) =>
    !!db.select({ id: table.threadId }).from(table).where(eq(table.threadId, thread.id)).get();
  if (isIn(sideChats)) {
    return 'side';
  }

  if (isIn(huddleMembers)) {
    return 'member';
  }

  if (isIn(workers)) {
    return 'worker';
  }

  const hasLostParent = !!thread.parentThreadId && !db.select({ id: threads.id }).from(threads).where(eq(threads.id, thread.parentThreadId)).get();

  return hasLostParent && first?.text.startsWith(OLD_MEMBER_BRIEF) ? 'member' : 'chat';
}

/** A title that is not one the app would have made counts as chosen, so it is never replaced. */
function titleSourceOf(db: Database, thread: { id: string; title: string }, first: FirstMessage | null): TitleSource {
  if (thread.title === OLD_DEFAULT_TITLE) {
    return 'default';
  }

  const side = db.select({ label: sideChats.sourceLabel }).from(sideChats).where(eq(sideChats.threadId, thread.id)).get();
  if (side) {
    return thread.title === oldSideTitle(side.label) ? 'provisional' : 'user';
  }

  return first && thread.title === provisionalTitle(first.text, first.attachments?.[0]?.name) ? 'provisional' : 'user';
}

/**
 * Works out the kind and the title's source of chats saved before these were recorded. It only touches rows that lack one, so it can
 * run at every start, and again after an older export is imported.
 */
export function backfillThreadIdentity(db: Database) {
  const unknown = db
    .select({ id: threads.id, title: threads.title, parentThreadId: threads.parentThreadId, kind: threads.kind, titleSource: threads.titleSource })
    .from(threads)
    .where(or(isNull(threads.kind), isNull(threads.titleSource)))
    .all();
  for (const thread of unknown) {
    const first = firstMessageOf(db, thread.id);
    db.update(threads)
      .set({ kind: thread.kind ?? kindOf(db, thread, first), titleSource: thread.titleSource ?? titleSourceOf(db, thread, first) })
      .where(eq(threads.id, thread.id))
      .run();
  }
}
