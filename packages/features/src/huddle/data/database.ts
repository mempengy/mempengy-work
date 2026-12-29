// The huddle's data as it is in the feature's own database.
import type { Generated, Kysely } from 'kysely';
import { type FeatureDataSide } from '@mempengy/feature-api/main';
import { insertReturningId, type FeatureDb } from '@mempengy/feature-api/data';
import type { HuddleCopy, HuddleData } from './operations';
import { IdBlocks } from './row-ids';
import type * as rows from './rows';

type Numbered<Row> = Omit<Row, 'id'> & { id: Generated<number> };

/** One block of message, question and inbox numbers: see `row-ids.ts`. */
interface HuddleIdBlocksTable {
  id: Generated<number>;
  reserved_at: number;
}

export interface HuddleDatabase {
  hats: rows.HatsTable;
  chat_hats: rows.ChatHatsTable;
  huddle_teams: rows.HuddleTeamsTable;
  huddles: rows.HuddlesTable;
  huddle_members: rows.HuddleMembersTable;
  huddle_messages: Numbered<rows.HuddleMessagesTable>;
  huddle_questions: Numbered<rows.HuddleQuestionsTable>;
  huddle_inbox: Numbered<rows.HuddleInboxTable>;
  huddle_focus: rows.HuddleFocusTable;
  huddle_id_blocks: HuddleIdBlocksTable;
}

type Row = Record<string, unknown>;

/** What goes into an export: every row of every table, in deterministic order. */
async function loadRows(db: FeatureDb<HuddleDatabase>): Promise<rows.Exported> {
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

const rowsOf = (exported: unknown, name: keyof rows.Exported): Row[] => {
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

/** The most numbered rows an export can add. */
const countNumberedRows = (exported: unknown): number =>
  rowsOf(exported, 'messages').length + rowsOf(exported, 'questions').length + rowsOf(exported, 'inbox').length;

/** The huddles of the chats an import brought in, with what they hold. Experts and teams the user made come in too. */
async function importRows(db: FeatureDb<HuddleDatabase>, exported: unknown, importedChatIds: ReadonlySet<string>, nextId: () => number) {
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

    const messageIds = await importMessages(kysely, rowsOf(exported, 'messages'), huddleIds, nextId);
    await importQuestions(
      kysely,
      rowsOf(exported, 'questions').filter((row) => huddleIds.has(text(row.huddle_id))),
      messageIds,
      nextId
    );
    for (const row of rowsOf(exported, 'inbox')) {
      const messageId = messageIds.get(Number(row.message_id));
      if (messageId !== undefined) {
        await kysely
          .insertInto('huddle_inbox')
          .values({ ...withoutKeys({ ...row, message_id: messageId }, ['id']), id: nextId() } as never)
          .execute();
      }
    }
  });
}

/** The floor's messages and the threads between members: each takes a number of its own here, and the replies follow their roots. */
async function importMessages(kysely: Kysely<HuddleDatabase>, imported: Row[], huddleIds: Set<string>, nextId: () => number): Promise<Map<number, number>> {
  const messageIds = new Map<number, number>();
  const mine = imported.filter((row) => huddleIds.has(text(row.huddle_id)));
  for (const row of mine) {
    const moved = { ...withoutKeys({ ...row, root_id: null }, ['id']), id: nextId() };
    const insertedId = await insertReturningId(kysely, kysely.insertInto('huddle_messages').values(moved as never));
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

async function importQuestions(kysely: Kysely<HuddleDatabase>, imported: Row[], messageIds: Map<number, number>, nextId: () => number) {
  for (const row of imported) {
    const messageId = messageIds.get(Number(row.message_id));
    if (messageId !== undefined) {
      const moved = { ...withoutKeys({ ...row, message_id: messageId }, ['id']), id: nextId() };
      await kysely
        .insertInto('huddle_questions')
        .values(moved as never)
        .execute();
    }
  }
}

/** What a chat leaves behind: its huddles (and what hangs on them), the experts hatched in it, who it was talking to, and what waits for it. */
async function dropChat(db: FeatureDb<HuddleDatabase>, threadId: string) {
  await db.transaction(async (kysely) => {
    await kysely.deleteFrom('huddles').where('thread_id', '=', threadId).execute();
    await kysely.deleteFrom('huddle_members').where('thread_id', '=', threadId).execute();
    await kysely.deleteFrom('chat_hats').where('thread_id', '=', threadId).execute();
    await kysely.deleteFrom('huddle_focus').where('thread_id', '=', threadId).execute();
    await kysely.deleteFrom('huddle_inbox').where('recipient', '=', threadId).execute();
  });
}

/** Removes what belongs to a chat that is not there any more: a crash between a chat's deletion and its huddle's can leave such rows. */
async function sweepRows(db: FeatureDb<HuddleDatabase>, liveChatIds: ReadonlySet<string>) {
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
      await dropChat(db, id);
    }
  }
}

type Database = FeatureDb<HuddleDatabase>;

const run = async (query: { execute(): Promise<unknown> }): Promise<void> => {
  await query.execute();
};

/** The huddles themselves, their members, and what is said in them. */
function huddleFamilies(db: Database): Pick<HuddleData, 'huddles' | 'members' | 'messages' | 'inbox' | 'focus' | 'questions'> {
  const tables = db.kysely;

  return {
    huddles: {
      add: (huddle) => run(tables.insertInto('huddles').values(huddle)),
      change: (id, change) => run(tables.updateTable('huddles').set(change).where('id', '=', id)),
      copy: (copy) => copyHuddle(db, copy)
    },
    members: {
      add: (member) => run(tables.insertInto('huddle_members').values(member)),
      change: (threadId, change) => run(tables.updateTable('huddle_members').set(change).where('thread_id', '=', threadId))
    },
    messages: { add: (message) => run(tables.insertInto('huddle_messages').values(message)) },
    inbox: {
      add: (entry) => run(tables.insertInto('huddle_inbox').values(entry)),
      async markDelivered(ids) {
        if (ids.length) {
          await run(tables.updateTable('huddle_inbox').set({ delivered: 1 }).where('id', 'in', ids));
        }
      }
    },
    focus: {
      set: (threadId, hatId) =>
        db.transaction(async (tx) => {
          await tx.deleteFrom('huddle_focus').where('thread_id', '=', threadId).execute();
          if (hatId !== null) {
            await tx.insertInto('huddle_focus').values({ thread_id: threadId, hat_id: hatId }).execute();
          }
        })
    },
    questions: {
      add: (question) => run(tables.insertInto('huddle_questions').values(question)),
      async settle(ids, status, answer) {
        if (ids.length) {
          const change = answer === undefined ? { status } : { status, answer };
          await run(tables.updateTable('huddle_questions').set(change).where('id', 'in', ids));
        }
      }
    }
  };
}

function copyHuddle(db: Database, { huddle, members, messages, questions, inbox }: HuddleCopy): Promise<void> {
  return db.transaction(async (tx) => {
    await tx.insertInto('huddles').values(huddle).execute();
    if (members.length) {
      await tx.insertInto('huddle_members').values(members).execute();
    }

    if (messages.length) {
      await tx.insertInto('huddle_messages').values(messages).execute();
    }

    if (questions.length) {
      await tx.insertInto('huddle_questions').values(questions).execute();
    }

    if (inbox.length) {
      await tx.insertInto('huddle_inbox').values(inbox).execute();
    }
  });
}

/** The experts and the teams of them. */
function expertFamilies(db: Database): Pick<HuddleData, 'hats' | 'chatHats' | 'teams'> {
  const tables = db.kysely;

  return {
    hats: {
      add: (hat) => run(tables.insertInto('hats').values(hat)),
      change: (hat) => run(tables.updateTable('hats').set(hat).where('id', '=', hat.id)),
      remove: (id) => run(tables.deleteFrom('hats').where('id', '=', id))
    },
    chatHats: {
      async add(hats) {
        if (hats.length) {
          await run(tables.insertInto('chat_hats').values(hats));
        }
      },
      replace: (id, savedId, huddleIds) =>
        db.transaction(async (tx) => {
          if (huddleIds.length) {
            await tx.updateTable('huddle_members').set({ hat_id: savedId }).where('hat_id', '=', id).where('huddle_id', 'in', huddleIds).execute();
          }

          await tx.deleteFrom('chat_hats').where('id', '=', id).execute();
        })
    },
    teams: {
      add: (team) => run(tables.insertInto('huddle_teams').values(team)),
      change: (id, name, hatIds) => run(tables.updateTable('huddle_teams').set({ name, hat_ids: hatIds }).where('id', '=', id)),
      remove: (id) => run(tables.deleteFrom('huddle_teams').where('id', '=', id))
    }
  };
}

export function createHuddleData({ db }: FeatureDataSide<HuddleDatabase>): HuddleData {
  const reserveBlock = () => {
    const insert = db.kysely.insertInto('huddle_id_blocks').values({ reserved_at: Date.now() } as never);

    return insertReturningId(db.kysely, insert);
  };

  /** The numbers an import gives, apart from those the working half takes. */
  const imports = new IdBlocks(reserveBlock);

  return {
    rows: {
      load: () => loadRows(db),
      async import(exported, importedChatIds) {
        // Taken before the transaction: a block is reserved by a write of its own.
        await imports.ensure(countNumberedRows(exported));
        await importRows(db, exported, new Set(importedChatIds), () => imports.take());
      },
      dropChat: (threadId) => dropChat(db, threadId),
      sweep: (liveChatIds) => sweepRows(db, new Set(liveChatIds))
    },
    ids: { reserveBlock },
    ...huddleFamilies(db),
    ...expertFamilies(db)
  };
}
