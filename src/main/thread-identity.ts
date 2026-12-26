import type { DatabaseSync } from 'node:sqlite';
import { provisionalTitle } from '../shared/title';
import type { ThreadKind, TitleSource } from './persistence/schema';

/** The titles and the opening line older builds wrote. They are fixed here: a change to the app's wording must not change how old rows are read. */
const OLD_DEFAULT_TITLE = 'New chat';
const oldSideTitle = (label: string) => `Side chat · ${label.slice(0, 42)}`;

interface FirstMessage {
  text: string;
  attachments?: { name: string }[];
}

function firstMessageOf(db: DatabaseSync, threadId: string): FirstMessage | null {
  const row = db
    .prepare("SELECT json FROM items WHERE thread_id = ? AND kind = 'user' ORDER BY id ASC LIMIT 1")
    .get(threadId) as { json: string } | undefined;

  return row ? (JSON.parse(row.json) as FirstMessage) : null;
}

/**
 * What a chat is, for one saved before kinds were recorded: from the record its feature keeps, else from having a parent that is still
 * here. Only side chats and the chats features run for another chat ever had one; a fork has none.
 */
function kindOf(db: DatabaseSync, thread: { id: string; parent_thread_id: string | null }): ThreadKind {
  if (db.prepare('SELECT thread_id FROM side_chats WHERE thread_id = ?').get(thread.id)) {
    return 'side';
  }

  const hasParent = Boolean(thread.parent_thread_id && db.prepare('SELECT id FROM threads WHERE id = ?').get(thread.parent_thread_id));

  return hasParent ? 'agent' : 'chat';
}

/** A title that is not one the app would have made counts as chosen, so it is never replaced. */
function titleSourceOf(db: DatabaseSync, thread: { id: string; title: string }, first: FirstMessage | null): TitleSource {
  if (thread.title === OLD_DEFAULT_TITLE) {
    return 'default';
  }

  const side = db.prepare('SELECT source_label FROM side_chats WHERE thread_id = ?').get(thread.id) as { source_label: string } | undefined;
  if (side) {
    return thread.title === oldSideTitle(side.source_label) ? 'provisional' : 'user';
  }

  return first && thread.title === provisionalTitle(first.text, first.attachments?.[0]?.name) ? 'provisional' : 'user';
}

/**
 * Works out the kind and the title's source of chats saved before these were recorded. It only touches rows that lack one, so it can
 * run at every start, and again after an older export is imported.
 */
export function backfillThreadIdentity(db: DatabaseSync): void {
  const unknown = db
    .prepare('SELECT id, title, parent_thread_id, kind, title_source FROM threads WHERE kind IS NULL OR title_source IS NULL')
    .all() as { id: string; title: string; parent_thread_id: string | null; kind: ThreadKind | null; title_source: TitleSource | null }[];
  const update = db.prepare('UPDATE threads SET kind = ?, title_source = ? WHERE id = ?');
  for (const thread of unknown) {
    const first = firstMessageOf(db, thread.id);
    update.run(thread.kind ?? kindOf(db, thread), thread.title_source ?? titleSourceOf(db, thread, first), thread.id);
  }
}
