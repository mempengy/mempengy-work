import type { Kysely, Selectable } from 'kysely';
import { insertReturningId, type FeatureDb, type ImportShift } from '@mempengy/feature-api/main';
import type { HuddleDatabase } from './db-types';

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

export type Exported = { -readonly [Name in keyof typeof EXPORTED]: Selectable<HuddleDatabase[(typeof EXPORTED)[Name]]>[] };

/** What goes into an export: every row of every table, in deterministic order. */
export async function exportHuddleData(db: FeatureDb<HuddleDatabase>): Promise<Exported> {
  const kysely = db.kysely;

  return {
    hats: await db.all(kysely.selectFrom('hats').selectAll().orderBy('created_at', 'asc')),
    teams: await db.all(kysely.selectFrom('huddle_teams').selectAll().orderBy('created_at', 'asc')),
    chatHats: await db.all(kysely.selectFrom('chat_hats').selectAll().orderBy('created_at', 'asc')),
    huddles: await db.all(kysely.selectFrom('huddles').selectAll().orderBy('started_at', 'asc')),
    members: await db.all(kysely.selectFrom('huddle_members').selectAll().orderBy('created_at', 'asc')),
    messages: await db.all(kysely.selectFrom('huddle_messages').selectAll().orderBy('id', 'asc')),
    questions: await db.all(kysely.selectFrom('huddle_questions').selectAll().orderBy('id', 'asc')),
    inbox: await db.all(kysely.selectFrom('huddle_inbox').selectAll().orderBy('id', 'asc')),
    focus: await db.all(kysely.selectFrom('huddle_focus').selectAll().orderBy('thread_id', 'asc'))
  };
}

const rowsOf = (exported: unknown, name: keyof Exported): Row[] => {
  const rows = (exported as Partial<Record<string, unknown>> | null)?.[name];

  return Array.isArray(rows) ? rows.filter((row): row is Row => typeof row === 'object' && row !== null) : [];
};

const withoutKeys = (row: Row, leaveOut: readonly string[]): Row => Object.fromEntries(Object.entries(row).filter(([key]) => !leaveOut.includes(key)));

async function insertIgnoringConflict(
  kysely: Kysely<HuddleDatabase>,
  table: keyof HuddleDatabase,
  row: Row,
  conflictColumns: string | string[],
  leaveOut: readonly string[] = []
): Promise<number | null> {
  const values = withoutKeys(row, leaveOut);
  const query = kysely
    .insertInto(table)
    .values(values as never)
    .onConflict((oc) => (Array.isArray(conflictColumns) ? oc.columns(conflictColumns as never) : oc.column(conflictColumns as never)).doNothing());

  const result = await query.executeTakeFirst();

  return Number(result.numInsertedOrUpdatedRows) > 0 ? Number(result.insertId ?? 0) : null;
}

const text = (value: unknown) => (typeof value === 'string' ? value : '');
const numberOr = (value: unknown, orElse: (id: number) => number) => (typeof value === 'number' && value > 0 ? orElse(value) : value);

/** Where an import puts things, and how it numbers messages, questions and inbox entries: left out, the database does (one writer). */
export type HuddleImportShift = ImportShift & { nextId?: () => number };

/** The most numbered rows an export can add. */
export const countNumberedRows = (exported: unknown): number =>
  rowsOf(exported, 'messages').length + rowsOf(exported, 'questions').length + rowsOf(exported, 'inbox').length;

/** The huddles of the chats an import brought in, with what they hold. Experts and teams the user made come in too. */
export async function importHuddleData(db: FeatureDb<HuddleDatabase>, exported: unknown, importedChatIds: ReadonlySet<string>, shift: HuddleImportShift) {
  await db.transaction(async (kysely) => {
    const isHere = (row: Row) => importedChatIds.has(text(row.thread_id));
    for (const row of rowsOf(exported, 'hats')) {
      await insertIgnoringConflict(kysely, 'hats', row, 'id');
    }

    for (const row of rowsOf(exported, 'teams')) {
      await insertIgnoringConflict(kysely, 'huddle_teams', row, 'id');
    }

    for (const row of rowsOf(exported, 'chatHats').filter(isHere)) {
      await insertIgnoringConflict(kysely, 'chat_hats', row, 'id');
    }

    for (const row of rowsOf(exported, 'focus').filter(isHere)) {
      await insertIgnoringConflict(kysely, 'huddle_focus', row, 'thread_id');
    }

    const huddleIds = new Set<string>();
    for (const row of rowsOf(exported, 'huddles').filter(isHere)) {
      if ((await insertIgnoringConflict(kysely, 'huddles', row, 'id')) !== null) {
        huddleIds.add(text(row.id));
      }
    }

    for (const row of rowsOf(exported, 'members')) {
      if (huddleIds.has(text(row.huddle_id))) {
        await insertIgnoringConflict(kysely, 'huddle_members', row, 'thread_id');
      }
    }

    const messageIds = await importMessages(kysely, rowsOf(exported, 'messages'), huddleIds, shift);
    await importQuestions(
      kysely,
      rowsOf(exported, 'questions').filter((row) => huddleIds.has(text(row.huddle_id))),
      messageIds,
      shift
    );
    for (const row of rowsOf(exported, 'inbox')) {
      const messageId = messageIds.get(Number(row.message_id));
      if (messageId !== undefined) {
        await kysely
          .insertInto('huddle_inbox')
          .values(numbered(withoutKeys({ ...row, message_id: messageId }, ['id']), shift) as never)
          .execute();
      }
    }
  });
}

/** A row under its new number. */
const numbered = (row: Row, { nextId }: HuddleImportShift): Row => (nextId ? { ...row, id: nextId() } : row);

/** The floor's messages and the threads between members: each takes a number of its own here, and the replies follow their roots. */
async function importMessages(kysely: Kysely<HuddleDatabase>, rows: Row[], huddleIds: Set<string>, shift: HuddleImportShift): Promise<Map<number, number>> {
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
    const insertedId = await insertReturningId(kysely, kysely.insertInto('huddle_messages').values(numbered(moved, shift) as never));
    messageIds.set(Number(row.id), insertedId);
  }

  for (const row of mine) {
    const root = typeof row.root_id === 'number' ? messageIds.get(row.root_id) : undefined;
    const newId = messageIds.get(Number(row.id));
    if (root !== undefined && newId !== undefined) {
      await kysely.updateTable('huddle_messages').set({ root_id: root }).where('id', '=', newId).execute();
    }
  }

  return messageIds;
}

async function importQuestions(kysely: Kysely<HuddleDatabase>, rows: Row[], messageIds: Map<number, number>, shift: HuddleImportShift) {
  for (const row of rows) {
    const messageId = messageIds.get(Number(row.message_id));
    if (messageId !== undefined) {
      const moved = withoutKeys({ ...row, message_id: messageId, question: shift.links(text(row.question)), answer: shift.links(text(row.answer)) }, ['id']);
      await kysely
        .insertInto('huddle_questions')
        .values(numbered(moved, shift) as never)
        .execute();
    }
  }
}

/** What a chat leaves behind: its huddles (and what hangs on them), the experts hatched in it, who it was talking to, and what waits for it. */
export async function dropChatData(db: FeatureDb<HuddleDatabase>, threadId: string) {
  await db.transaction(async (kysely) => {
    await kysely.deleteFrom('huddles').where('thread_id', '=', threadId).execute();
    await kysely.deleteFrom('huddle_members').where('thread_id', '=', threadId).execute();
    await kysely.deleteFrom('chat_hats').where('thread_id', '=', threadId).execute();
    await kysely.deleteFrom('huddle_focus').where('thread_id', '=', threadId).execute();
    await kysely.deleteFrom('huddle_inbox').where('recipient', '=', threadId).execute();
  });
}

/** Removes what belongs to a chat that is not there any more: a crash between a chat's deletion and its huddle's can leave such rows. */
export async function sweepHuddleData(db: FeatureDb<HuddleDatabase>, liveChatIds: ReadonlySet<string>) {
  const kysely = db.kysely;
  const ids = new Set<string>();
  for (const row of await db.all(kysely.selectFrom('huddles').select('thread_id').distinct())) {
    ids.add(row.thread_id);
  }

  for (const row of await db.all(kysely.selectFrom('huddle_members').select('thread_id').distinct())) {
    ids.add(row.thread_id);
  }

  for (const row of await db.all(kysely.selectFrom('chat_hats').select('thread_id').distinct())) {
    ids.add(row.thread_id);
  }

  for (const row of await db.all(kysely.selectFrom('huddle_focus').select('thread_id').distinct())) {
    ids.add(row.thread_id);
  }

  for (const id of ids) {
    if (!liveChatIds.has(id)) {
      await dropChatData(db, id);
    }
  }
}
