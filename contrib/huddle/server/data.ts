import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import type { ImportShift } from '../../../src/main/transfer/shift';

type Row = Record<string, SQLInputValue>;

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

/** What goes into an export: every row of every table, as it is. */
export function exportHuddleData(db: DatabaseSync): Exported {
  return Object.fromEntries(
    Object.entries(EXPORTED).map(([name, table]) => [name, db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all()])
  ) as unknown as Exported;
}

const rowsOf = (exported: unknown, name: keyof Exported): Row[] => {
  const rows = (exported as Partial<Record<string, unknown>> | null)?.[name];

  return Array.isArray(rows) ? rows.filter((row): row is Row => typeof row === 'object' && row !== null) : [];
};

/** Adds a row, leaving it out when its key is there already. Returns the new row's id, or null when it was left out. */
function insert(db: DatabaseSync, table: string, row: Row, leaveOut: string[] = []): number | null {
  const columns = Object.keys(row).filter((column) => !leaveOut.includes(column));
  const names = columns.map((column) => `"${column.replace(/"/g, '')}"`).join(', ');
  const result = db
    .prepare(`INSERT OR IGNORE INTO ${table} (${names}) VALUES (${columns.map(() => '?').join(', ')})`)
    .run(...columns.map((column) => row[column]));

  return result.changes > 0 ? Number(result.lastInsertRowid) : null;
}

const text = (value: SQLInputValue) => (typeof value === 'string' ? value : '');
const numberOr = (value: SQLInputValue, orElse: (id: number) => number) => (typeof value === 'number' && value > 0 ? orElse(value) : value);

/** The huddles of the chats an import brought in, with what they hold. Experts and teams the user made come in too. */
export function importHuddleData(db: DatabaseSync, exported: unknown, importedChatIds: ReadonlySet<string>, shift: ImportShift) {
  db.exec('BEGIN IMMEDIATE');
  try {
    rowsOf(exported, 'hats').forEach((row) => insert(db, 'hats', row));
    rowsOf(exported, 'teams').forEach((row) => insert(db, 'huddle_teams', row));
    const isHere = (row: Row) => importedChatIds.has(text(row.thread_id));
    rowsOf(exported, 'chatHats')
      .filter(isHere)
      .forEach((row) => insert(db, 'chat_hats', row));
    rowsOf(exported, 'focus')
      .filter(isHere)
      .forEach((row) => insert(db, 'huddle_focus', row));
    const huddleIds = new Set(
      rowsOf(exported, 'huddles')
        .filter(isHere)
        .filter((row) => insert(db, 'huddles', row) !== null)
        .map((row) => text(row.id))
    );
    rowsOf(exported, 'members')
      .filter((row) => huddleIds.has(text(row.huddle_id)))
      .forEach((row) => insert(db, 'huddle_members', row));
    const messageIds = importMessages(db, rowsOf(exported, 'messages'), huddleIds, shift);
    importQuestions(
      db,
      rowsOf(exported, 'questions').filter((row) => huddleIds.has(text(row.huddle_id))),
      messageIds,
      shift
    );
    for (const row of rowsOf(exported, 'inbox')) {
      const messageId = messageIds.get(Number(row.message_id));
      if (messageId !== undefined) {
        insert(db, 'huddle_inbox', { ...row, message_id: messageId }, ['id']);
      }
    }

    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

/** The floor's messages and the threads between members: each takes a number of its own here, and the replies follow their roots. */
function importMessages(db: DatabaseSync, rows: Row[], huddleIds: Set<string>, shift: ImportShift): Map<number, number> {
  const messageIds = new Map<number, number>();
  const mine = rows.filter((row) => huddleIds.has(text(row.huddle_id)));
  for (const row of mine) {
    const moved = {
      ...row,
      root_id: null,
      artifact_id: numberOr(row.artifact_id, shift.artifact),
      comment_id: numberOr(row.comment_id, shift.comment),
      quote: shift.links(text(row.quote)),
      body: shift.links(text(row.body))
    };
    const id = insert(db, 'huddle_messages', moved, ['id']);
    if (id !== null) {
      messageIds.set(Number(row.id), id);
    }
  }

  for (const row of mine) {
    const root = typeof row.root_id === 'number' ? messageIds.get(row.root_id) : undefined;
    if (root !== undefined) {
      db.prepare('UPDATE huddle_messages SET root_id = ? WHERE id = ?').run(root, messageIds.get(Number(row.id))!);
    }
  }

  return messageIds;
}

function importQuestions(db: DatabaseSync, rows: Row[], messageIds: Map<number, number>, shift: ImportShift) {
  for (const row of rows) {
    const messageId = messageIds.get(Number(row.message_id));
    if (messageId !== undefined) {
      insert(db, 'huddle_questions', { ...row, message_id: messageId, question: shift.links(text(row.question)), answer: shift.links(text(row.answer)) }, [
        'id'
      ]);
    }
  }
}

/** What a chat leaves behind: its huddles (and what hangs on them), the experts hatched in it, who it was talking to, and what waits for it. */
export function dropChatData(db: DatabaseSync, threadId: string) {
  for (const [table, column] of [
    ['huddles', 'thread_id'],
    ['huddle_members', 'thread_id'],
    ['chat_hats', 'thread_id'],
    ['huddle_focus', 'thread_id'],
    ['huddle_inbox', 'recipient']
  ]) {
    db.prepare(`DELETE FROM ${table} WHERE ${column} = ?`).run(threadId);
  }
}

/** Removes what belongs to a chat that is not there any more: a crash between a chat's deletion and its huddle's can leave such rows. */
export function sweepHuddleData(db: DatabaseSync, liveChatIds: ReadonlySet<string>) {
  const ids = new Set<string>();
  for (const [table, column] of [
    ['huddles', 'thread_id'],
    ['huddle_members', 'thread_id'],
    ['chat_hats', 'thread_id'],
    ['huddle_focus', 'thread_id']
  ]) {
    (db.prepare(`SELECT DISTINCT ${column} AS id FROM ${table}`).all() as { id: string }[]).forEach((row) => ids.add(row.id));
  }

  for (const id of ids) {
    if (!liveChatIds.has(id)) {
      dropChatData(db, id);
    }
  }
}
