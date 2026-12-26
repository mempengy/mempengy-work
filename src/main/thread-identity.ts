import { provisionalTitle } from '../shared/title';
import type { AppDb } from './persistence/database';
import type { ThreadKind, TitleSource } from './persistence/schema';

/** The titles and the opening line older builds wrote. They are fixed here: a change to the app's wording must not change how old rows are read. */
const OLD_DEFAULT_TITLE = 'New chat';
const oldSideTitle = (label: string) => `Side chat · ${label.slice(0, 42)}`;

interface FirstMessage {
  text: string;
  attachments?: { name: string }[];
}

async function firstMessageOf(db: AppDb, threadId: string): Promise<FirstMessage | null> {
  const row = await db
    .selectFrom('items')
    .select('json')
    .where('thread_id', '=', threadId)
    .where('kind', '=', 'user')
    .orderBy('id', 'asc')
    .limit(1)
    .executeTakeFirst();

  return row ? (JSON.parse(row.json) as FirstMessage) : null;
}

/**
 * What a chat is, for one saved before kinds were recorded: from the record its feature keeps, else from having a parent that is still
 * here. Only side chats and the chats features run for another chat ever had one; a fork has none.
 */
async function kindOf(db: AppDb, thread: { id: string; parent_thread_id: string | null }): Promise<ThreadKind> {
  const side = await db.selectFrom('side_chats').select('thread_id').where('thread_id', '=', thread.id).executeTakeFirst();
  if (side) {
    return 'side';
  }

  const parent = thread.parent_thread_id
    ? await db.selectFrom('threads').select('id').where('id', '=', thread.parent_thread_id).executeTakeFirst()
    : undefined;

  return parent ? 'agent' : 'chat';
}

/** A title that is not one the app would have made counts as chosen, so it is never replaced. */
async function titleSourceOf(db: AppDb, thread: { id: string; title: string }, first: FirstMessage | null): Promise<TitleSource> {
  if (thread.title === OLD_DEFAULT_TITLE) {
    return 'default';
  }

  const side = await db.selectFrom('side_chats').select('source_label').where('thread_id', '=', thread.id).executeTakeFirst();
  if (side) {
    return thread.title === oldSideTitle(side.source_label) ? 'provisional' : 'user';
  }

  return first && thread.title === provisionalTitle(first.text, first.attachments?.[0]?.name) ? 'provisional' : 'user';
}

/**
 * Works out the kind and the title's source of chats saved before these were recorded. It only touches rows that lack one, so it can
 * run at every start, and again after an older export is imported.
 */
export async function backfillThreadIdentity(db: AppDb): Promise<void> {
  const unknown = await db
    .selectFrom('threads')
    .select(['id', 'title', 'parent_thread_id', 'kind', 'title_source'])
    .where((eb) => eb.or([eb('kind', 'is', null), eb('title_source', 'is', null)]))
    .execute();

  for (const thread of unknown) {
    const first = await firstMessageOf(db, thread.id);
    const kind = thread.kind ?? (await kindOf(db, thread));
    const titleSource = thread.title_source ?? (await titleSourceOf(db, thread, first));
    await db.updateTable('threads').set({ kind, title_source: titleSource }).where('id', '=', thread.id).execute();
  }
}
