import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Kysely } from 'kysely';
import { createFeatureKysely } from '../../../src/feature-api/main';
import { agentActor, agentIdOf, type Actor } from '../../../src/feature-api/shared';
import { DEFAULT_BUDGET_TOKENS, type Hat } from '../common/hats';
import type { HuddleDatabase, HuddleMembersTable, HuddleMessagesTable, HuddlesTable } from './db-types';
import { execAll, execFirst, execRun, execTransaction } from './query-exec';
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

type RawMessageRow = Omit<HuddleMessagesTable, 'id'> & { id: number };

const toHuddle = (row: HuddlesTable): HuddleRow => ({
  id: row.id,
  threadId: row.thread_id,
  status: row.status,
  goal: row.goal,
  budgetTokens: row.budget_tokens,
  startedAt: row.started_at,
  endedAt: row.ended_at,
  summary: row.summary
});

const toMember = (row: HuddleMembersTable): MemberRow => ({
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

function copyMessages(db: DatabaseSync, kysely: Kysely<HuddleDatabase>, huddleId: string, newHuddleId: string, maps: CopyMaps): Map<number, number> {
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

  const messages = execAll(
    db,
    kysely.selectFrom('huddle_messages').selectAll().where('huddle_id', '=', huddleId).orderBy('id', 'asc')
  ) as RawMessageRow[];
  const messageMap = new Map<number, number>();
  for (const message of messages) {
    const copy = execFirst(
      db,
      kysely
        .insertInto('huddle_messages')
        .values({
          huddle_id: newHuddleId,
          from: actor(message.from)!,
          to: actor(message.to),
          root_id: message.root_id === null ? null : (messageMap.get(message.root_id) ?? null),
          artifact_id: message.artifact_id === null ? null : (maps.docMap.get(message.artifact_id) ?? message.artifact_id),
          comment_id: message.comment_id === null ? null : (maps.commentMap.get(message.comment_id) ?? null),
          quote: message.quote,
          body: message.body,
          depth: message.depth,
          created_at: message.created_at
        })
        .returning('id')
    ) as { id: number };
    messageMap.set(message.id, copy.id);
  }

  return messageMap;
}

function copyQuestions(
  db: DatabaseSync,
  kysely: Kysely<HuddleDatabase>,
  huddleId: string,
  newHuddleId: string,
  { memberMap, messageMap }: { memberMap: Map<string, string>; messageMap: Map<number, number> }
) {
  const questions = execAll(db, kysely.selectFrom('huddle_questions').selectAll().where('huddle_id', '=', huddleId).orderBy('id', 'asc'));
  for (const question of questions) {
    const member = agentIdOf(question.asked_by);
    execRun(
      db,
      kysely.insertInto('huddle_questions').values({
        huddle_id: newHuddleId,
        asked_by: member ? agentActor(memberMap.get(member) ?? member) : question.asked_by,
        message_id: messageMap.get(question.message_id) ?? question.message_id,
        header: question.header,
        question: question.question,
        options: question.options,
        recommendation: question.recommendation,
        why: question.why,
        status: question.status,
        answer: question.answer,
        created_at: question.created_at
      })
    );
  }
}

function copyInboxes(db: DatabaseSync, kysely: Kysely<HuddleDatabase>, messageMap: Map<number, number>, memberMap: Map<string, string>) {
  for (const [oldId, newId] of messageMap) {
    const entries = execAll(
      db,
      kysely.selectFrom('huddle_inbox').select(['recipient', 'delivered']).where('message_id', '=', oldId)
    );
    for (const entry of entries) {
      execRun(
        db,
        kysely.insertInto('huddle_inbox').values({
          recipient: memberMap.get(entry.recipient) ?? entry.recipient,
          message_id: newId,
          delivered: entry.delivered
        })
      );
    }
  }
}

/** The database side of a huddle: its rows via Kysely (`HuddleDatabase`) and nothing else. */
export class HuddleStore {
  readonly questions: QuestionStore;
  private readonly kysely: Kysely<HuddleDatabase>;
  private lastTimestamp = 0;

  constructor(
    private readonly db: DatabaseSync,
    private markAsAgent: (threadId: string) => void = () => undefined
  ) {
    this.kysely = createFeatureKysely<HuddleDatabase>(db);
    this.questions = new QuestionStore(db);
  }

  /** Monotonic millisecond timestamp so tie-breaking never depends on SQLite `rowid` (PostgreSQL-safe). */
  private nextTimestamp(): number {
    this.lastTimestamp = Math.max(Date.now(), this.lastTimestamp + 1);

    return this.lastTimestamp;
  }

  private copyMembers(huddleId: string, newHuddleId: string, maps: CopyMaps) {
    for (const member of this.everyMember(huddleId)) {
      const threadId = maps.memberMap.get(member.threadId);
      if (!threadId) {
        continue;
      }

      execRun(
        this.db,
        this.kysely.insertInto('huddle_members').values({
          thread_id: threadId,
          huddle_id: newHuddleId,
          hat_id: maps.hatMap.get(member.hatId) ?? member.hatId,
          name: member.name,
          status: member.status === 'running' || member.status === 'queued' ? 'idle' : member.status,
          note: member.note,
          on_call: member.onCall ? 1 : 0,
          assumptions: JSON.stringify(member.assumptions),
          created_at: member.createdAt
        })
      );
      this.markAsAgent(threadId);
    }
  }

  /** A new huddle in a chat, running, with the given budget (the default if none). The chat must already exist. */
  create(threadId: string, goal: string, budget: number = DEFAULT_BUDGET_TOKENS): HuddleRow {
    const row = execFirst(
      this.db,
      this.kysely
        .insertInto('huddles')
        .values({ id: randomUUID(), thread_id: threadId, status: 'running', goal, budget_tokens: budget, started_at: Date.now(), ended_at: null, summary: '' })
        .returningAll()
    )!;

    return toHuddle(row);
  }

  /** The expert the user is talking to in this chat (a hat id), or null. */
  focus(threadId: string): string | null {
    const row = execFirst(this.db, this.kysely.selectFrom('huddle_focus').select('hat_id').where('thread_id', '=', threadId));

    return row?.hat_id ?? null;
  }

  setFocus(threadId: string, hatId: string | null): void {
    if (hatId === null) {
      execRun(this.db, this.kysely.deleteFrom('huddle_focus').where('thread_id', '=', threadId));
    } else {
      execRun(
        this.db,
        this.kysely
          .insertInto('huddle_focus')
          .values({ thread_id: threadId, hat_id: hatId })
          .onConflict((oc) => oc.column('thread_id').doUpdateSet({ hat_id: hatId }))
      );
    }
  }

  /** The chat's huddle that has not ended, if any. */
  active(threadId: string): HuddleRow | undefined {
    const row = execFirst(this.db, this.kysely.selectFrom('huddles').selectAll().where('thread_id', '=', threadId).where('status', '!=', 'ended'));

    return row ? toHuddle(row) : undefined;
  }

  /** Every huddle that has not ended, in any chat. */
  unfinished(): HuddleRow[] {
    const rows = execAll(this.db, this.kysely.selectFrom('huddles').selectAll().where('status', '!=', 'ended'));

    return rows.map(toHuddle);
  }

  /** Every huddle a chat has had, oldest first. */
  ofThread(threadId: string): HuddleRow[] {
    const rows = execAll(this.db, this.kysely.selectFrom('huddles').selectAll().where('thread_id', '=', threadId).orderBy('started_at', 'asc'));

    return rows.map(toHuddle);
  }

  /** Every member of a huddle, removed ones too. */
  everyMember(huddleId: string): MemberRow[] {
    const rows = execAll(this.db, this.kysely.selectFrom('huddle_members').selectAll().where('huddle_id', '=', huddleId).orderBy('created_at', 'asc'));

    return rows.map(toMember);
  }

  /** Copies one huddle into another chat: its members, messages, inboxes, and questions. */
  copyTo(huddleId: string, toThreadId: string, maps: CopyMaps): HuddleRow {
    const source = this.get(huddleId)!;
    const id = randomUUID();

    return execTransaction(this.db, () => {
      const row = execFirst(
        this.db,
        this.kysely
          .insertInto('huddles')
          .values({
            id,
            thread_id: toThreadId,
            status: source.status === 'ended' ? 'ended' : 'paused',
            goal: source.goal,
            budget_tokens: source.budgetTokens,
            started_at: source.startedAt,
            ended_at: source.endedAt,
            summary: source.summary
          })
          .returningAll()
      )!;
      this.copyMembers(huddleId, id, maps);
      const messageMap = copyMessages(this.db, this.kysely, huddleId, id, maps);
      copyInboxes(this.db, this.kysely, messageMap, maps.memberMap);
      copyQuestions(this.db, this.kysely, huddleId, id, { memberMap: maps.memberMap, messageMap });

      return toHuddle(row);
    });
  }

  get(huddleId: string): HuddleRow | undefined {
    const row = execFirst(this.db, this.kysely.selectFrom('huddles').selectAll().where('id', '=', huddleId));

    return row ? toHuddle(row) : undefined;
  }

  setStatus(huddleId: string, status: HuddleStatus): void {
    execRun(this.db, this.kysely.updateTable('huddles').set({ status }).where('id', '=', huddleId));
  }

  setBudget(huddleId: string, tokens: number): void {
    execRun(this.db, this.kysely.updateTable('huddles').set({ budget_tokens: tokens }).where('id', '=', huddleId));
  }

  end(huddleId: string, summary: string): void {
    execRun(this.db, this.kysely.updateTable('huddles').set({ status: 'ended', ended_at: Date.now(), summary }).where('id', '=', huddleId));
  }

  /** The summary the main chat wrote after the huddle closed. */
  setSummary(huddleId: string, summary: string): void {
    execRun(this.db, this.kysely.updateTable('huddles').set({ summary }).where('id', '=', huddleId));
  }

  /** A member joins a huddle with its hat. Its thread must already exist. */
  addMember(huddleId: string, memberThreadId: string, hat: Hat, onCall = false): MemberRow {
    this.markAsAgent(memberThreadId);
    const row = execFirst(
      this.db,
      this.kysely
        .insertInto('huddle_members')
        .values({
          thread_id: memberThreadId,
          huddle_id: huddleId,
          hat_id: hat.id,
          name: hat.name,
          status: 'idle',
          note: '',
          on_call: onCall ? 1 : 0,
          assumptions: '[]',
          created_at: this.nextTimestamp()
        })
        .returningAll()
    )!;

    return toMember(row);
  }

  /** An on-call member has been called: it takes part like any other from now on. */
  setOnCall(memberThreadId: string, onCall: boolean): void {
    execRun(this.db, this.kysely.updateTable('huddle_members').set({ on_call: onCall ? 1 : 0 }).where('thread_id', '=', memberThreadId));
  }

  member(memberThreadId: string): MemberRow | undefined {
    const row = execFirst(this.db, this.kysely.selectFrom('huddle_members').selectAll().where('thread_id', '=', memberThreadId));

    return row ? toMember(row) : undefined;
  }

  /** Members still in the huddle: removed ones are left out. */
  members(huddleId: string): MemberRow[] {
    const rows = execAll(
      this.db,
      this.kysely
        .selectFrom('huddle_members')
        .selectAll()
        .where('huddle_id', '=', huddleId)
        .where('status', '!=', 'removed')
        .orderBy('created_at', 'asc')
    );

    return rows.map(toMember);
  }

  /** The member with this name, ignoring case. Removed members are left out. */
  memberByName(huddleId: string, name: string): MemberRow | undefined {
    return this.members(huddleId).find((member) => member.name.toLowerCase() === name.trim().toLowerCase());
  }

  setMemberStatus(memberThreadId: string, status: MemberStatus, note?: string): void {
    const patch = note === undefined ? { status } : { status, note };
    execRun(this.db, this.kysely.updateTable('huddle_members').set(patch).where('thread_id', '=', memberThreadId));
  }

  /** Keeps what a member settled for the user, after what it reported before. */
  addAssumptions(memberThreadId: string, added: string[]): void {
    const before = this.member(memberThreadId)?.assumptions ?? [];
    const assumptions = [...new Set([...before, ...added.map((assumption) => assumption.trim()).filter(Boolean)])];
    execRun(this.db, this.kysely.updateTable('huddle_members').set({ assumptions: JSON.stringify(assumptions) }).where('thread_id', '=', memberThreadId));
  }

  /** A member that was in an ended huddle joins this one again, keeping its thread and its context. */
  moveMember(memberThreadId: string, huddleId: string, onCall = false): void {
    execRun(
      this.db,
      this.kysely
        .updateTable('huddle_members')
        .set({ huddle_id: huddleId, status: 'idle', note: '', assumptions: '[]', on_call: onCall ? 1 : 0, created_at: this.nextTimestamp() })
        .where('thread_id', '=', memberThreadId)
    );
  }

  /** Every member a chat has had in any huddle, removed ones included, for the names the window shows. */
  allMembers(threadId: string): MemberRow[] {
    const rows = execAll(
      this.db,
      this.kysely
        .selectFrom('huddle_members as m')
        .innerJoin('huddles as h', 'h.id', 'm.huddle_id')
        .selectAll('m')
        .where('h.thread_id', '=', threadId)
        .orderBy('m.created_at', 'asc')
    );

    return rows.map(toMember);
  }

  pastMember(threadId: string, hatId: string): MemberRow | undefined {
    const row = execFirst(
      this.db,
      this.kysely
        .selectFrom('huddle_members as m')
        .innerJoin('huddles as h', 'h.id', 'm.huddle_id')
        .selectAll('m')
        .where('h.thread_id', '=', threadId)
        .where('h.status', '=', 'ended')
        .where('m.hat_id', '=', hatId)
        .orderBy('m.created_at', 'desc')
        .limit(1)
    );

    return row ? toMember(row) : undefined;
  }

  message(id: number): MessageRow | undefined {
    const row = execFirst(this.db, this.kysely.selectFrom('huddle_messages').selectAll().where('id', '=', id)) as RawMessageRow | undefined;

    return row ? toMessage(row) : undefined;
  }

  /** The members one member has asked in a thread of their own and not heard back from. */
  unansweredAsks(huddleId: string, from: Actor): string[] {
    const rows = execAll(this.db, this.kysely.selectFrom('huddle_messages').selectAll().where('huddle_id', '=', huddleId)) as RawMessageRow[];
    const messages = rows.map(toMessage);
    const isAnswered = (ask: MessageRow) => messages.some((reply) => reply.rootId === ask.id && reply.from === agentActor(ask.to!));

    return messages.filter((ask) => ask.from === from && ask.rootId === null && ask.to !== null && !isAnswered(ask)).map((ask) => ask.to!);
  }

  thread(rootId: number): MessageRow[] {
    const rows = execAll(
      this.db,
      this.kysely
        .selectFrom('huddle_messages')
        .selectAll()
        .where((eb) => eb.or([eb('id', '=', rootId), eb('root_id', '=', rootId)]))
        .orderBy('id', 'asc')
    ) as RawMessageRow[];

    return rows.map(toMessage);
  }

  post(message: NewMessage): MessageRow {
    const row = execFirst(
      this.db,
      this.kysely
        .insertInto('huddle_messages')
        .values({
          huddle_id: message.huddleId,
          from: message.from,
          to: message.to,
          root_id: message.rootId,
          artifact_id: message.artifactId,
          comment_id: message.commentId ?? null,
          quote: message.quote,
          body: message.body,
          depth: message.depth,
          created_at: Date.now()
        })
        .returningAll()
    ) as RawMessageRow;

    return toMessage(row);
  }

  /** The floor's messages so far, oldest first: posts and questions to the facilitator, not thread replies. */
  floor(huddleId: string): MessageRow[] {
    const rows = execAll(
      this.db,
      this.kysely.selectFrom('huddle_messages').selectAll().where('huddle_id', '=', huddleId).where('root_id', 'is', null).orderBy('id', 'asc')
    ) as RawMessageRow[];

    return rows.map(toMessage);
  }

  queue(recipient: string, messageId: number): void {
    execRun(this.db, this.kysely.insertInto('huddle_inbox').values({ recipient, message_id: messageId, delivered: 0 }));
  }

  /** The messages waiting for a recipient, oldest first, marked delivered in the same step. */
  takeInbox(recipient: string): MessageRow[] {
    return execTransaction(this.db, () => {
      const rows = execAll(
        this.db,
        this.kysely
          .selectFrom('huddle_inbox as i')
          .innerJoin('huddle_messages as m', 'm.id', 'i.message_id')
          .selectAll('m')
          .where('i.recipient', '=', recipient)
          .where('i.delivered', '=', 0)
          .orderBy('i.id', 'asc')
      ) as RawMessageRow[];
      if (rows.length) {
        execRun(this.db, this.kysely.updateTable('huddle_inbox').set({ delivered: 1 }).where('recipient', '=', recipient).where('delivered', '=', 0));
      }

      return rows.map(toMessage);
    });
  }

  hasInbox(recipient: string): boolean {
    return Boolean(
      execFirst(
        this.db,
        this.kysely.selectFrom('huddle_inbox').select('id').where('recipient', '=', recipient).where('delivered', '=', 0).limit(1)
      )
    );
  }

  /** How many messages a thread has: its first message and the replies to it. */
  threadLength(rootId: number): number {
    const row = execFirst(
      this.db,
      this.kysely
        .selectFrom('huddle_messages')
        .select((eb) => eb.fn.countAll().as('count'))
        .where((eb) => eb.or([eb('id', '=', rootId), eb('root_id', '=', rootId)]))
    ) as { count: number | string | bigint } | undefined;

    return Number(row?.count ?? 0);
  }
}
