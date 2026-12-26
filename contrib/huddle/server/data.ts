import type { DatabaseSync } from 'node:sqlite';
import type { Kysely } from 'kysely';
import { createFeatureKysely, type ImportShift } from '../../../src/feature-api/main';
import type { HuddleDatabase } from './db-types';
import { execAll, execFirst, execRun, execTransaction } from './query-exec';

type Row = Record<string, unknown>;

/** Every table of the huddle's database, by the name it has in an export. */
const EXPORTED = {
  hats: 'hats',
  teams: 'huddle_teams',
  chatHats: 'chat_hats',
  huddles: 'huddles',
  members: 'huddle_members',
  messages: 'huddle_messages',
  questions: 'huddle_questions',
  inbox: 'huddle_inbox',
  focus: 'huddle_focus'
} as const;

type Exported = Record<keyof typeof EXPORTED, Row[]>;

/** What goes into an export: every row of every table, ordered deterministically without SQLite `rowid`. */
export function exportHuddleData(db: DatabaseSync): Exported {
  const kysely = createFeatureKysely<HuddleDatabase>(db);

  return {
    hats: execAll(db, kysely.selectFrom('hats').selectAll().orderBy('created_at', 'asc')),
    teams: execAll(db, kysely.selectFrom('huddle_teams').selectAll().orderBy('created_at', 'asc')),
    chatHats: execAll(db, kysely.selectFrom('chat_hats').selectAll().orderBy('created_at', 'asc')),
    huddles: execAll(db, kysely.selectFrom('huddles').selectAll().orderBy('started_at', 'asc')),
    members: execAll(db, kysely.selectFrom('huddle_members').selectAll().orderBy('created_at', 'asc')),
    messages: execAll(db, kysely.selectFrom('huddle_messages').selectAll().orderBy('id', 'asc')),
    questions: execAll(db, kysely.selectFrom('huddle_questions').selectAll().orderBy('id', 'asc')),
    inbox: execAll(db, kysely.selectFrom('huddle_inbox').selectAll().orderBy('id', 'asc')),
    focus: execAll(db, kysely.selectFrom('huddle_focus').selectAll().orderBy('thread_id', 'asc'))
  };
}

const rowsOf = (exported: unknown, name: keyof Exported): Row[] => {
  const rows = (exported as Partial<Record<string, unknown>> | null)?.[name];

  return Array.isArray(rows) ? rows.filter((row): row is Row => typeof row === 'object' && row !== null) : [];
};

const withoutKeys = (row: Row, leaveOut: readonly string[]): Row =>
  Object.fromEntries(Object.entries(row).filter(([key]) => !leaveOut.includes(key)));

function insertIgnoringConflict(
  db: DatabaseSync,
  kysely: Kysely<HuddleDatabase>,
  table: keyof HuddleDatabase,
  row: Row,
  conflictColumns: string | string[],
  leaveOut: readonly string[] = []
): number | null {
  const values = withoutKeys(row, leaveOut);
  const query = kysely
    .insertInto(table)
    .values(values as never)
    .onConflict((oc) => (Array.isArray(conflictColumns) ? oc.columns(conflictColumns as never) : oc.column(conflictColumns as never)).doNothing());

  const result = execRun(db, query);

  return result.changes > 0 ? result.lastInsertRowid : null;
}

const text = (value: unknown) => (typeof value === 'string' ? value : '');
const numberOr = (value: unknown, orElse: (id: number) => number) => (typeof value === 'number' && value > 0 ? orElse(value) : value);

/** The huddles of the chats an import brought in, with what they hold. Experts and teams the user made come in too. */
export function importHuddleData(db: DatabaseSync, exported: unknown, importedChatIds: ReadonlySet<string>, shift: ImportShift) {
  const kysely = createFeatureKysely<HuddleDatabase>(db);
  execTransaction(db, () => {
    rowsOf(exported, 'hats').forEach((row) => insertIgnoringConflict(db, kysely, 'hats', row, 'id'));
    rowsOf(exported, 'teams').forEach((row) => insertIgnoringConflict(db, kysely, 'huddle_teams', row, 'id'));
    const isHere = (row: Row) => importedChatIds.has(text(row.thread_id));
    rowsOf(exported, 'chatHats')
      .filter(isHere)
      .forEach((row) => insertIgnoringConflict(db, kysely, 'chat_hats', row, 'id'));
    rowsOf(exported, 'focus')
      .filter(isHere)
      .forEach((row) => insertIgnoringConflict(db, kysely, 'huddle_focus', row, 'thread_id'));
    const huddleIds = new Set(
      rowsOf(exported, 'huddles')
        .filter(isHere)
        .filter((row) => insertIgnoringConflict(db, kysely, 'huddles', row, 'id') !== null)
        .map((row) => text(row.id))
    );
    rowsOf(exported, 'members')
      .filter((row) => huddleIds.has(text(row.huddle_id)))
      .forEach((row) => insertIgnoringConflict(db, kysely, 'huddle_members', row, 'thread_id'));
    const messageIds = importMessages(db, kysely, rowsOf(exported, 'messages'), huddleIds, shift);
    importQuestions(
      db,
      kysely,
      rowsOf(exported, 'questions').filter((row) => huddleIds.has(text(row.huddle_id))),
      messageIds,
      shift
    );
    for (const row of rowsOf(exported, 'inbox')) {
      const messageId = messageIds.get(Number(row.message_id));
      if (messageId !== undefined) {
        execRun(db, kysely.insertInto('huddle_inbox').values(withoutKeys({ ...row, message_id: messageId }, ['id']) as never));
      }
    }
  });
}

/** The floor's messages and the threads between members: each takes a number of its own here, and the replies follow their roots. */
function importMessages(db: DatabaseSync, kysely: Kysely<HuddleDatabase>, rows: Row[], huddleIds: Set<string>, shift: ImportShift): Map<number, number> {
  const messageIds = new Map<number, number>();
  const mine = rows.filter((row) => huddleIds.has(text(row.huddle_id)));
  for (const row of mine) {
    const moved = withoutKeys(
      {
        ...row,
        root_id: null,
        artifact_id: numberOr(row.artifact_id, shift.artifact),
        comment_id: numberOr(row.comment_id, shift.comment),
        quote: shift.links(text(row.quote)),
        body: shift.links(text(row.body))
      },
      ['id']
    );
    const inserted = execFirst(db, kysely.insertInto('huddle_messages').values(moved as never).returning('id')) as { id: number } | undefined;
    if (inserted) {
      messageIds.set(Number(row.id), inserted.id);
    }
  }

  for (const row of mine) {
    const root = typeof row.root_id === 'number' ? messageIds.get(row.root_id) : undefined;
    const newId = messageIds.get(Number(row.id));
    if (root !== undefined && newId !== undefined) {
      execRun(db, kysely.updateTable('huddle_messages').set({ root_id: root }).where('id', '=', newId));
    }
  }

  return messageIds;
}

function importQuestions(db: DatabaseSync, kysely: Kysely<HuddleDatabase>, rows: Row[], messageIds: Map<number, number>, shift: ImportShift) {
  for (const row of rows) {
    const messageId = messageIds.get(Number(row.message_id));
    if (messageId !== undefined) {
      const moved = withoutKeys(
        { ...row, message_id: messageId, question: shift.links(text(row.question)), answer: shift.links(text(row.answer)) },
        ['id']
      );
      execRun(db, kysely.insertInto('huddle_questions').values(moved as never));
    }
  }
}

/** What a chat leaves behind: its huddles (and what hangs on them), the experts hatched in it, who it was talking to, and what waits for it. */
export function dropChatData(db: DatabaseSync, threadId: string) {
  const kysely = createFeatureKysely<HuddleDatabase>(db);
  execRun(db, kysely.deleteFrom('huddles').where('thread_id', '=', threadId));
  execRun(db, kysely.deleteFrom('huddle_members').where('thread_id', '=', threadId));
  execRun(db, kysely.deleteFrom('chat_hats').where('thread_id', '=', threadId));
  execRun(db, kysely.deleteFrom('huddle_focus').where('thread_id', '=', threadId));
  execRun(db, kysely.deleteFrom('huddle_inbox').where('recipient', '=', threadId));
}

/** Removes what belongs to a chat that is not there any more: a crash between a chat's deletion and its huddle's can leave such rows. */
export function sweepHuddleData(db: DatabaseSync, liveChatIds: ReadonlySet<string>) {
  const kysely = createFeatureKysely<HuddleDatabase>(db);
  const ids = new Set<string>();
  for (const row of execAll(db, kysely.selectFrom('huddles').select('thread_id').distinct())) {
    ids.add(row.thread_id);
  }

  for (const row of execAll(db, kysely.selectFrom('huddle_members').select('thread_id').distinct())) {
    ids.add(row.thread_id);
  }

  for (const row of execAll(db, kysely.selectFrom('chat_hats').select('thread_id').distinct())) {
    ids.add(row.thread_id);
  }

  for (const row of execAll(db, kysely.selectFrom('huddle_focus').select('thread_id').distinct())) {
    ids.add(row.thread_id);
  }

  for (const id of ids) {
    if (!liveChatIds.has(id)) {
      dropChatData(db, id);
    }
  }
}
