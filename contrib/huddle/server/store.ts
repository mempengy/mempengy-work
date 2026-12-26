import type { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { agentActor, agentIdOf, type Actor } from '../../../src/feature-api/shared';
import { DEFAULT_BUDGET_TOKENS, type Hat } from '../common/hats';
import { QuestionStore } from './question-store';

export type HuddleStatus = 'running' | 'paused' | 'ending' | 'ended';
export type MemberStatus = 'idle' | 'running' | 'queued' | 'done' | 'blocked' | 'removed';

export interface HuddleRow {
  id: string;
  threadId: string;
  status: HuddleStatus;
  goal: string;
  budgetTokens: number;
  startedAt: number;
  endedAt: number | null;
  summary: string;
}

export interface MemberRow {
  threadId: string;
  huddleId: string;
  hatId: string;
  name: string;
  status: MemberStatus;
  note: string;
  onCall: boolean;
  assumptions: string[];
  createdAt: number;
}

export interface MessageRow {
  id: number;
  huddleId: string;
  from: string;
  to: string | null;
  rootId: number | null;
  artifactId: number | null;
  commentId: number | null;
  quote: string;
  body: string;
  depth: number;
  createdAt: number;
}

export interface NewMessage {
  huddleId: string;
  from: Actor;
  to: string | null;
  rootId: number | null;
  artifactId: number | null;
  quote: string;
  body: string;
  depth: number;
  commentId?: number | null;
}

interface RawHuddleRow {
  id: string;
  thread_id: string;
  status: HuddleStatus;
  goal: string;
  budget_tokens: number;
  started_at: number;
  ended_at: number | null;
  summary: string;
}

interface RawMemberRow {
  thread_id: string;
  huddle_id: string;
  hat_id: string;
  name: string;
  status: MemberStatus;
  note: string;
  on_call: number;
  assumptions: string;
  created_at: number;
}

interface RawMessageRow {
  id: number;
  huddle_id: string;
  from: string;
  to: string | null;
  root_id: number | null;
  artifact_id: number | null;
  comment_id: number | null;
  quote: string;
  body: string;
  depth: number;
  created_at: number;
}

const toHuddle = (row: RawHuddleRow): HuddleRow => ({
  id: row.id,
  threadId: row.thread_id,
  status: row.status,
  goal: row.goal,
  budgetTokens: row.budget_tokens,
  startedAt: row.started_at,
  endedAt: row.ended_at,
  summary: row.summary
});

const toMember = (row: RawMemberRow): MemberRow => ({
  threadId: row.thread_id,
  huddleId: row.huddle_id,
  hatId: row.hat_id,
  name: row.name,
  status: row.status,
  note: row.note,
  onCall: Boolean(row.on_call),
  assumptions: JSON.parse(row.assumptions) as string[],
  createdAt: row.created_at
});

const toMessage = (row: RawMessageRow): MessageRow => ({
  id: row.id,
  huddleId: row.huddle_id,
  from: row.from,
  to: row.to,
  rootId: row.root_id,
  artifactId: row.artifact_id,
  commentId: row.comment_id,
  quote: row.quote,
  body: row.body,
  depth: row.depth,
  createdAt: row.created_at
});

type CopyMaps = { memberMap: Map<string, string>; hatMap: Map<string, string>; docMap: Map<number, number>; commentMap: Map<number, number> };

function copyMessages(db: DatabaseSync, huddleId: string, newHuddleId: string, maps: CopyMaps): Map<number, number> {
  const actor = (value: string | null) => {
    if (value === null) {
      return null;
    }

    const agentId = agentIdOf(value);
    if (agentId !== null) {
      return agentActor(maps.memberMap.get(agentId) ?? agentId);
    }

    return maps.memberMap.get(value) ?? value;
  };

  const msgs = db.prepare('SELECT * FROM huddle_messages WHERE huddle_id = ? ORDER BY id ASC').all(huddleId) as unknown as RawMessageRow[];
  const insert = db.prepare(
    `INSERT INTO huddle_messages (huddle_id, "from", "to", root_id, artifact_id, comment_id, quote, body, depth, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     RETURNING id`
  );
  const msgMap = new Map<number, number>();
  for (const msg of msgs) {
    const copy = insert.get(
      newHuddleId,
      actor(msg.from)!,
      actor(msg.to),
      msg.root_id === null ? null : (msgMap.get(msg.root_id) ?? null),
      msg.artifact_id === null ? null : (maps.docMap.get(msg.artifact_id) ?? msg.artifact_id),
      msg.comment_id === null ? null : (maps.commentMap.get(msg.comment_id) ?? null),
      msg.quote,
      msg.body,
      msg.depth,
      msg.created_at
    ) as unknown as { id: number };
    msgMap.set(msg.id, copy.id);
  }

  return msgMap;
}

function copyQuestions(
  db: DatabaseSync,
  huddleId: string,
  newHuddleId: string,
  { memberMap, msgMap }: { memberMap: Map<string, string>; msgMap: Map<number, number> }
) {
  const questions = db.prepare('SELECT * FROM huddle_questions WHERE huddle_id = ? ORDER BY id ASC').all(huddleId) as unknown as {
    id: number;
    asked_by: string;
    message_id: number;
    header: string;
    question: string;
    options: string;
    recommendation: string;
    why: string;
    status: string;
    answer: string;
    created_at: number;
  }[];
  const insert = db.prepare(
    `INSERT INTO huddle_questions (huddle_id, asked_by, message_id, header, question, options, recommendation, why, status, answer, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  for (const question of questions) {
    const member = agentIdOf(question.asked_by);
    insert.run(
      newHuddleId,
      member ? agentActor(memberMap.get(member) ?? member) : question.asked_by,
      msgMap.get(question.message_id) ?? question.message_id,
      question.header,
      question.question,
      question.options,
      question.recommendation,
      question.why,
      question.status,
      question.answer,
      question.created_at
    );
  }
}

function copyInboxes(db: DatabaseSync, msgMap: Map<number, number>, memberMap: Map<string, string>) {
  const select = db.prepare('SELECT recipient, delivered FROM huddle_inbox WHERE message_id = ?');
  const insert = db.prepare('INSERT INTO huddle_inbox (recipient, message_id, delivered) VALUES (?, ?, ?)');
  for (const [oldId, newId] of msgMap) {
    const entries = select.all(oldId) as unknown as { recipient: string; delivered: number }[];
    for (const entry of entries) {
      insert.run(memberMap.get(entry.recipient) ?? entry.recipient, newId, entry.delivered);
    }
  }
}

/** The database side of a huddle: its rows and nothing else. The service decides what happens and calls these to record it. */
export class HuddleStore {
  readonly questions: QuestionStore;

  constructor(
    private readonly db: DatabaseSync,
    private markAsAgent: (threadId: string) => void = () => undefined
  ) {
    this.questions = new QuestionStore(db);
  }

  private copyMembers(huddleId: string, newHuddleId: string, maps: CopyMaps) {
    const insert = this.db.prepare(
      `INSERT INTO huddle_members (thread_id, huddle_id, hat_id, name, status, note, on_call, assumptions, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const member of this.everyMember(huddleId)) {
      const threadId = maps.memberMap.get(member.threadId);
      if (!threadId) {
        continue;
      }

      insert.run(
        threadId,
        newHuddleId,
        maps.hatMap.get(member.hatId) ?? member.hatId,
        member.name,
        member.status === 'running' || member.status === 'queued' ? 'idle' : member.status,
        member.note,
        member.onCall ? 1 : 0,
        JSON.stringify(member.assumptions),
        member.createdAt
      );
      this.markAsAgent(threadId);
    }
  }

  /** A new huddle in a chat, running, with the given budget (the default if none). The chat must already exist. */
  create(threadId: string, goal: string, budget: number = DEFAULT_BUDGET_TOKENS): HuddleRow {
    const id = randomUUID();
    const row = this.db
      .prepare(
        `INSERT INTO huddles (id, thread_id, status, goal, budget_tokens, started_at, summary)
         VALUES (?, ?, 'running', ?, ?, ?, '')
         RETURNING *`
      )
      .get(id, threadId, goal, budget, Date.now()) as unknown as RawHuddleRow;

    return toHuddle(row);
  }

  /** The expert the user is talking to in this chat (a hat id), or null. */
  focus(threadId: string): string | null {
    const row = this.db.prepare('SELECT hat_id FROM huddle_focus WHERE thread_id = ?').get(threadId) as unknown as { hat_id: string } | undefined;

    return row?.hat_id ?? null;
  }

  setFocus(threadId: string, hatId: string | null): void {
    if (hatId === null) {
      this.db.prepare('DELETE FROM huddle_focus WHERE thread_id = ?').run(threadId);
    } else {
      this.db
        .prepare('INSERT INTO huddle_focus (thread_id, hat_id) VALUES (?, ?) ON CONFLICT (thread_id) DO UPDATE SET hat_id = excluded.hat_id')
        .run(threadId, hatId);
    }
  }

  /** The chat's huddle that has not ended, if any. */
  active(threadId: string): HuddleRow | undefined {
    const row = this.db.prepare("SELECT * FROM huddles WHERE thread_id = ? AND status != 'ended'").get(threadId) as unknown as RawHuddleRow | undefined;

    return row ? toHuddle(row) : undefined;
  }

  /** Every huddle that has not ended, in any chat. */
  unfinished(): HuddleRow[] {
    const rows = this.db.prepare("SELECT * FROM huddles WHERE status != 'ended'").all() as unknown as RawHuddleRow[];

    return rows.map(toHuddle);
  }

  /** Every huddle a chat has had, oldest first. */
  ofThread(threadId: string): HuddleRow[] {
    const rows = this.db.prepare('SELECT * FROM huddles WHERE thread_id = ? ORDER BY started_at ASC').all(threadId) as unknown as RawHuddleRow[];

    return rows.map(toHuddle);
  }

  /** Every member of a huddle, removed ones too. */
  everyMember(huddleId: string): MemberRow[] {
    const rows = this.db.prepare('SELECT * FROM huddle_members WHERE huddle_id = ? ORDER BY created_at ASC').all(huddleId) as unknown as RawMemberRow[];

    return rows.map(toMember);
  }

  /**
   * Copies one huddle into another chat: its members, the floor and the member threads, and what is waiting in inboxes. The members' own
   * chats are copied by the caller; `memberMap` says which copy stands for which. A huddle that was still going is copied paused, since
   * no run goes with it.
   */
  copyTo(huddleId: string, toThreadId: string, maps: CopyMaps): HuddleRow {
    const src = this.get(huddleId)!;
    const id = randomUUID();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const row = this.db
        .prepare(
          `INSERT INTO huddles (id, thread_id, status, goal, budget_tokens, started_at, ended_at, summary)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)
           RETURNING *`
        )
        .get(id, toThreadId, src.status === 'ended' ? 'ended' : 'paused', src.goal, src.budgetTokens, src.startedAt, src.endedAt, src.summary) as unknown as RawHuddleRow;
      this.copyMembers(huddleId, id, maps);
      const msgMap = copyMessages(this.db, huddleId, id, maps);
      copyInboxes(this.db, msgMap, maps.memberMap);
      copyQuestions(this.db, huddleId, id, { memberMap: maps.memberMap, msgMap });
      this.db.exec('COMMIT');

      return toHuddle(row);
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  get(huddleId: string): HuddleRow | undefined {
    const row = this.db.prepare('SELECT * FROM huddles WHERE id = ?').get(huddleId) as unknown as RawHuddleRow | undefined;

    return row ? toHuddle(row) : undefined;
  }

  setStatus(huddleId: string, status: HuddleStatus): void {
    this.db.prepare('UPDATE huddles SET status = ? WHERE id = ?').run(status, huddleId);
  }

  setBudget(huddleId: string, tokens: number): void {
    this.db.prepare('UPDATE huddles SET budget_tokens = ? WHERE id = ?').run(tokens, huddleId);
  }

  end(huddleId: string, summary: string): void {
    this.db.prepare("UPDATE huddles SET status = 'ended', ended_at = ?, summary = ? WHERE id = ?").run(Date.now(), summary, huddleId);
  }

  /** The summary the main chat wrote after the huddle closed. */
  setSummary(huddleId: string, summary: string): void {
    this.db.prepare('UPDATE huddles SET summary = ? WHERE id = ?').run(summary, huddleId);
  }

  /** A member joins a huddle with its hat. Its thread must already exist. */
  addMember(huddleId: string, memberThreadId: string, hat: Hat, onCall = false): MemberRow {
    this.markAsAgent(memberThreadId);
    const row = this.db
      .prepare(
        `INSERT INTO huddle_members (thread_id, huddle_id, hat_id, name, status, note, on_call, assumptions, created_at)
         VALUES (?, ?, ?, ?, 'idle', '', ?, '[]', ?)
         RETURNING *`
      )
      .get(memberThreadId, huddleId, hat.id, hat.name, onCall ? 1 : 0, Date.now()) as unknown as RawMemberRow;

    return toMember(row);
  }

  /** An on-call member has been called: it takes part like any other from now on. */
  setOnCall(memberThreadId: string, onCall: boolean): void {
    this.db.prepare('UPDATE huddle_members SET on_call = ? WHERE thread_id = ?').run(onCall ? 1 : 0, memberThreadId);
  }

  member(memberThreadId: string): MemberRow | undefined {
    const row = this.db.prepare('SELECT * FROM huddle_members WHERE thread_id = ?').get(memberThreadId) as unknown as RawMemberRow | undefined;

    return row ? toMember(row) : undefined;
  }

  /** Members still in the huddle: removed ones are left out. */
  members(huddleId: string): MemberRow[] {
    const rows = this.db
      .prepare("SELECT * FROM huddle_members WHERE huddle_id = ? AND status != 'removed' ORDER BY created_at ASC")
      .all(huddleId) as unknown as RawMemberRow[];

    return rows.map(toMember);
  }

  /** The member with this name, ignoring case. Removed members are left out. */
  memberByName(huddleId: string, name: string): MemberRow | undefined {
    return this.members(huddleId).find((member) => member.name.toLowerCase() === name.trim().toLowerCase());
  }

  setMemberStatus(memberThreadId: string, status: MemberStatus, note?: string): void {
    if (note === undefined) {
      this.db.prepare('UPDATE huddle_members SET status = ? WHERE thread_id = ?').run(status, memberThreadId);
    } else {
      this.db.prepare('UPDATE huddle_members SET status = ?, note = ? WHERE thread_id = ?').run(status, note, memberThreadId);
    }
  }

  /** Keeps what a member settled for the user, after what it reported before. */
  addAssumptions(memberThreadId: string, added: string[]): void {
    const before = this.member(memberThreadId)?.assumptions ?? [];
    const assumptions = [...new Set([...before, ...added.map((assumption) => assumption.trim()).filter(Boolean)])];
    this.db.prepare('UPDATE huddle_members SET assumptions = ? WHERE thread_id = ?').run(JSON.stringify(assumptions), memberThreadId);
  }

  /** A member that was in an ended huddle joins this one again, keeping its thread and its context. */
  moveMember(memberThreadId: string, huddleId: string, onCall = false): void {
    this.db
      .prepare("UPDATE huddle_members SET huddle_id = ?, status = 'idle', note = '', assumptions = '[]', on_call = ?, created_at = ? WHERE thread_id = ?")
      .run(huddleId, onCall ? 1 : 0, Date.now(), memberThreadId);
  }

  /** Every member a chat has had in any huddle, removed ones included, for the names the window shows. */
  allMembers(threadId: string): MemberRow[] {
    const rows = this.db
      .prepare(
        `SELECT m.* FROM huddle_members m
         INNER JOIN huddles h ON h.id = m.huddle_id
         WHERE h.thread_id = ?
         ORDER BY m.created_at ASC`
      )
      .all(threadId) as unknown as RawMemberRow[];

    return rows.map(toMember);
  }

  pastMember(threadId: string, hatId: string): MemberRow | undefined {
    const row = this.db
      .prepare(
        `SELECT m.* FROM huddle_members m
         INNER JOIN huddles h ON h.id = m.huddle_id
         WHERE h.thread_id = ? AND h.status = 'ended' AND m.hat_id = ?
         ORDER BY m.rowid DESC
         LIMIT 1`
      )
      .get(threadId, hatId) as unknown as RawMemberRow | undefined;

    return row ? toMember(row) : undefined;
  }

  message(id: number): MessageRow | undefined {
    const row = this.db.prepare('SELECT * FROM huddle_messages WHERE id = ?').get(id) as unknown as RawMessageRow | undefined;

    return row ? toMessage(row) : undefined;
  }

  /** The members one member has asked in a thread of their own and not heard back from. */
  unansweredAsks(huddleId: string, from: Actor): string[] {
    const rows = this.db.prepare('SELECT * FROM huddle_messages WHERE huddle_id = ?').all(huddleId) as unknown as RawMessageRow[];
    const messages = rows.map(toMessage);
    const isAnswered = (ask: MessageRow) => messages.some((reply) => reply.rootId === ask.id && reply.from === agentActor(ask.to!));

    return messages.filter((ask) => ask.from === from && ask.rootId === null && ask.to !== null && !isAnswered(ask)).map((ask) => ask.to!);
  }

  thread(rootId: number): MessageRow[] {
    const rows = this.db
      .prepare('SELECT * FROM huddle_messages WHERE id = ? OR root_id = ? ORDER BY id ASC')
      .all(rootId, rootId) as unknown as RawMessageRow[];

    return rows.map(toMessage);
  }

  post(msg: NewMessage): MessageRow {
    const row = this.db
      .prepare(
        `INSERT INTO huddle_messages (huddle_id, "from", "to", root_id, artifact_id, comment_id, quote, body, depth, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         RETURNING *`
      )
      .get(msg.huddleId, msg.from, msg.to, msg.rootId, msg.artifactId, msg.commentId ?? null, msg.quote, msg.body, msg.depth, Date.now()) as unknown as RawMessageRow;

    return toMessage(row);
  }

  /** The floor's messages so far, oldest first: posts and questions to the facilitator, not thread replies. */
  floor(huddleId: string): MessageRow[] {
    const rows = this.db
      .prepare('SELECT * FROM huddle_messages WHERE huddle_id = ? AND root_id IS NULL ORDER BY id ASC')
      .all(huddleId) as unknown as RawMessageRow[];

    return rows.map(toMessage);
  }

  queue(recipient: string, messageId: number): void {
    this.db.prepare('INSERT INTO huddle_inbox (recipient, message_id, delivered) VALUES (?, ?, 0)').run(recipient, messageId);
  }

  /** The messages waiting for a recipient, oldest first, marked delivered in the same step. */
  takeInbox(recipient: string): MessageRow[] {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const rows = this.db
        .prepare(
          `SELECT m.* FROM huddle_inbox i
           INNER JOIN huddle_messages m ON m.id = i.message_id
           WHERE i.recipient = ? AND i.delivered = 0
           ORDER BY i.id ASC`
        )
        .all(recipient) as unknown as RawMessageRow[];
      if (rows.length) {
        this.db.prepare('UPDATE huddle_inbox SET delivered = 1 WHERE recipient = ? AND delivered = 0').run(recipient);
      }

      this.db.exec('COMMIT');

      return rows.map(toMessage);
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  hasInbox(recipient: string): boolean {
    return Boolean(this.db.prepare('SELECT id FROM huddle_inbox WHERE recipient = ? AND delivered = 0 LIMIT 1').get(recipient));
  }

  /** How many messages a thread has: its first message and the replies to it. */
  threadLength(rootId: number): number {
    const row = this.db.prepare('SELECT COUNT(*) AS n FROM huddle_messages WHERE id = ? OR root_id = ?').get(rootId, rootId) as unknown as { n: number };

    return Number(row?.n ?? 0);
  }
}
