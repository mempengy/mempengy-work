import { randomUUID } from 'node:crypto';
import type { HuddleRecords } from './records';
import { agentActor, agentIdOf, type Actor } from '@mempengy/shared/feature-api/shared';
import { DEFAULT_BUDGET_TOKENS, type Hat } from '@mempengy/shared/features/huddle/common/hats';
import type { HuddleMembersTable, HuddleMessagesTable, HuddlesTable } from './db-types';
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

function copyMessages(records: HuddleRecords, huddleId: string, newHuddleId: string, maps: CopyMaps) {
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

  const messageMap = new Map<number, number>();
  const messages = records.rows.messages
    .filter((row) => row.huddle_id === huddleId)
    .map((message) => {
      const id = records.nextId('messages');
      messageMap.set(message.id, id);

      return {
        ...message,
        id,
        huddle_id: newHuddleId,
        from: actor(message.from)!,
        to: actor(message.to),
        root_id: message.root_id === null ? null : (messageMap.get(message.root_id) ?? null),
        artifact_id: message.artifact_id === null ? null : (maps.docMap.get(message.artifact_id) ?? message.artifact_id),
        comment_id: message.comment_id === null ? null : (maps.commentMap.get(message.comment_id) ?? message.comment_id)
      };
    });
  const questions = records.rows.questions
    .filter((row) => row.huddle_id === huddleId)
    .map((question) => {
      const member = agentIdOf(question.asked_by);

      return {
        ...question,
        id: records.nextId('questions'),
        huddle_id: newHuddleId,
        asked_by: member ? agentActor(maps.memberMap.get(member) ?? member) : question.asked_by,
        message_id: messageMap.get(question.message_id) ?? question.message_id
      };
    });
  const inbox = records.rows.inbox
    .filter((entry) => messageMap.has(entry.message_id))
    .map((entry) => ({
      ...entry,
      id: records.nextId('inbox'),
      recipient: maps.memberMap.get(entry.recipient) ?? entry.recipient,
      message_id: messageMap.get(entry.message_id)!
    }));

  return { messages, questions, inbox };
}

/** The database side of a huddle: its rows via Kysely (`HuddleDatabase`) and nothing else. */
export class HuddleStore {
  readonly questions: QuestionStore;
  private lastTimestamp = 0;

  constructor(
    readonly records: HuddleRecords,
    private markAsAgent: (threadId: string) => void = () => undefined
  ) {
    this.questions = new QuestionStore(records);
  }

  /** Monotonic millisecond timestamp for deterministic ordering. */
  private nextTimestamp(): number {
    this.lastTimestamp = Math.max(Date.now(), this.lastTimestamp + 1);

    return this.lastTimestamp;
  }

  /** A new huddle in a chat, running, with the given budget. */
  create(threadId: string, goal: string, budget: number = DEFAULT_BUDGET_TOKENS): HuddleRow {
    const row: HuddlesTable = {
      id: randomUUID(),
      thread_id: threadId,
      status: 'running',
      goal,
      budget_tokens: budget,
      started_at: Date.now(),
      ended_at: null,
      summary: ''
    };
    this.records.rows.huddles.push(row);
    this.records.write((tx) => tx.insertInto('huddles').values(row).execute());

    return toHuddle(row);
  }

  focus(threadId: string): string | null {
    return this.records.rows.focus.find((row) => row.thread_id === threadId)?.hat_id ?? null;
  }

  setFocus(threadId: string, hatId: string | null): void {
    const focus = this.records.rows.focus;
    const index = focus.findIndex((row) => row.thread_id === threadId);
    if (index >= 0) {
      focus.splice(index, 1);
    }

    const row = { thread_id: threadId, hat_id: hatId };
    if (hatId !== null) {
      focus.push({ ...row, hat_id: hatId });
    }

    this.records.write(async (tx) => {
      await tx.deleteFrom('huddle_focus').where('thread_id', '=', threadId).execute();
      if (hatId !== null) {
        await tx
          .insertInto('huddle_focus')
          .values({ ...row, hat_id: hatId })
          .execute();
      }
    });
  }

  active(threadId: string): HuddleRow | undefined {
    return this.unfinished().find((row) => row.threadId === threadId);
  }

  unfinished(): HuddleRow[] {
    return this.records.rows.huddles.filter((row) => row.status !== 'ended').map(toHuddle);
  }

  ofThread(threadId: string): HuddleRow[] {
    return this.records.rows.huddles
      .filter((row) => row.thread_id === threadId)
      .sort((a, b) => a.started_at - b.started_at)
      .map(toHuddle);
  }

  everyMember(huddleId: string): MemberRow[] {
    return this.records.rows.members
      .filter((row) => row.huddle_id === huddleId)
      .sort((a, b) => a.created_at - b.created_at)
      .map(toMember);
  }

  /** Copy the entire huddle in one transaction. */
  copyTo(huddleId: string, toThreadId: string, maps: CopyMaps): HuddleRow {
    const source = this.records.rows.huddles.find((row) => row.id === huddleId)!;
    const id = randomUUID();
    const row: HuddlesTable = { ...source, id, thread_id: toThreadId, status: source.status === 'ended' ? 'ended' : 'paused' };
    const members = this.records.rows.members
      .filter((member) => member.huddle_id === huddleId && maps.memberMap.has(member.thread_id))
      .map((member): HuddleMembersTable => ({
        ...member,
        thread_id: maps.memberMap.get(member.thread_id)!,
        huddle_id: id,
        hat_id: maps.hatMap.get(member.hat_id) ?? member.hat_id,
        status: member.status === 'running' || member.status === 'queued' ? 'idle' : member.status
      }));
    const { messages, questions, inbox } = copyMessages(this.records, huddleId, id, maps);
    this.records.rows.huddles.push(row);
    this.records.rows.members.push(...members);
    this.records.rows.messages.push(...messages);
    this.records.rows.questions.push(...questions);
    this.records.rows.inbox.push(...inbox);
    this.records.write(async (tx) => {
      await tx.insertInto('huddles').values(row).execute();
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
    for (const member of members) {
      this.markAsAgent(member.thread_id);
    }

    return toHuddle(row);
  }

  get(huddleId: string): HuddleRow | undefined {
    const row = this.records.rows.huddles.find((item) => item.id === huddleId);

    return row && toHuddle(row);
  }

  private updateHuddle(id: string, patch: Partial<HuddlesTable>) {
    const row = this.records.rows.huddles.find((item) => item.id === id);
    if (row) {
      Object.assign(row, patch);
      this.records.write((tx) => tx.updateTable('huddles').set(patch).where('id', '=', id).execute());
    }
  }

  setStatus(huddleId: string, status: HuddleStatus): void {
    this.updateHuddle(huddleId, { status });
  }

  setBudget(huddleId: string, tokens: number): void {
    this.updateHuddle(huddleId, { budget_tokens: tokens });
  }

  end(huddleId: string, summary: string): void {
    this.updateHuddle(huddleId, { status: 'ended', ended_at: Date.now(), summary });
  }

  setSummary(huddleId: string, summary: string): void {
    this.updateHuddle(huddleId, { summary });
  }

  addMember(huddleId: string, memberThreadId: string, hat: Hat, onCall = false): MemberRow {
    this.markAsAgent(memberThreadId);
    const row: HuddleMembersTable = {
      thread_id: memberThreadId,
      huddle_id: huddleId,
      hat_id: hat.id,
      name: hat.name,
      status: 'idle',
      note: '',
      on_call: onCall ? 1 : 0,
      assumptions: '[]',
      created_at: this.nextTimestamp()
    };
    this.records.rows.members.push(row);
    this.records.write((tx) => tx.insertInto('huddle_members').values(row).execute());

    return toMember(row);
  }

  private updateMember(threadId: string, patch: Partial<HuddleMembersTable>) {
    const row = this.records.rows.members.find((item) => item.thread_id === threadId);
    if (row) {
      Object.assign(row, patch);
      this.records.write((tx) => tx.updateTable('huddle_members').set(patch).where('thread_id', '=', threadId).execute());
    }
  }

  setOnCall(memberThreadId: string, onCall: boolean): void {
    this.updateMember(memberThreadId, { on_call: onCall ? 1 : 0 });
  }

  member(memberThreadId: string): MemberRow | undefined {
    const row = this.records.rows.members.find((item) => item.thread_id === memberThreadId);

    return row && toMember(row);
  }

  members(huddleId: string): MemberRow[] {
    return this.everyMember(huddleId).filter((row) => row.status !== 'removed');
  }

  /** The member with this name, ignoring case. Removed members are left out. */
  memberByName(huddleId: string, name: string): MemberRow | undefined {
    return this.members(huddleId).find((member) => member.name.toLowerCase() === name.trim().toLowerCase());
  }

  setMemberStatus(memberThreadId: string, status: MemberStatus, note?: string): void {
    const patch = note === undefined ? { status } : { status, note };
    this.updateMember(memberThreadId, patch);
  }

  /** Keeps what a member settled for the user, after what it reported before. */
  addAssumptions(memberThreadId: string, added: string[]): void {
    const before = this.member(memberThreadId)?.assumptions ?? [];
    const assumptions = [...new Set([...before, ...added.map((assumption) => assumption.trim()).filter(Boolean)])];
    this.updateMember(memberThreadId, { assumptions: JSON.stringify(assumptions) });
  }

  /** A member that was in an ended huddle joins this one again, keeping its thread and its context. */
  moveMember(memberThreadId: string, huddleId: string, onCall = false): void {
    this.updateMember(memberThreadId, {
      huddle_id: huddleId,
      status: 'idle',
      note: '',
      assumptions: '[]',
      on_call: onCall ? 1 : 0,
      created_at: this.nextTimestamp()
    });
  }

  allMembers(threadId: string): MemberRow[] {
    const ids = new Set(this.ofThread(threadId).map((row) => row.id));

    return this.records.rows.members
      .filter((row) => ids.has(row.huddle_id))
      .sort((a, b) => a.created_at - b.created_at)
      .map(toMember);
  }

  pastMember(threadId: string, hatId: string): MemberRow | undefined {
    return this.allMembers(threadId)
      .reverse()
      .find((member) => member.hatId === hatId && this.get(member.huddleId)?.status === 'ended');
  }

  message(id: number): MessageRow | undefined {
    const row = this.records.rows.messages.find((item) => item.id === id);

    return row && toMessage(row);
  }

  /** The members one member has asked in a thread of their own and not heard back from. */
  unansweredAsks(huddleId: string, from: Actor): string[] {
    const rows = this.records.rows.messages.filter((row) => row.huddle_id === huddleId);
    const messages = rows.map(toMessage);
    const isAnswered = (ask: MessageRow) => messages.some((reply) => reply.rootId === ask.id && reply.from === agentActor(ask.to!));

    return messages.filter((ask) => ask.from === from && ask.rootId === null && ask.to !== null && !isAnswered(ask)).map((ask) => ask.to!);
  }

  thread(rootId: number): MessageRow[] {
    return this.records.rows.messages.filter((row) => row.id === rootId || row.root_id === rootId).map(toMessage);
  }

  post(message: NewMessage): MessageRow {
    const row: RawMessageRow = {
      id: this.records.nextId('messages'),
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
    };
    this.records.rows.messages.push(row);
    this.records.write((tx) => tx.insertInto('huddle_messages').values(row).execute());

    return toMessage(row);
  }

  floor(huddleId: string): MessageRow[] {
    return this.records.rows.messages.filter((row) => row.huddle_id === huddleId && row.root_id === null).map(toMessage);
  }

  queue(recipient: string, messageId: number): void {
    const row = { id: this.records.nextId('inbox'), recipient, message_id: messageId, delivered: 0 };
    this.records.rows.inbox.push(row);
    this.records.write((tx) => tx.insertInto('huddle_inbox').values(row).execute());
  }

  takeInbox(recipient: string): MessageRow[] {
    const entries = this.records.rows.inbox.filter((row) => row.recipient === recipient && !row.delivered);
    if (!entries.length) {
      return [];
    }

    for (const entry of entries) {
      entry.delivered = 1;
    }

    const ids = entries.map((entry) => entry.id);
    this.records.write((tx) => tx.updateTable('huddle_inbox').set({ delivered: 1 }).where('id', 'in', ids).execute());

    return entries.map((row) => this.message(row.message_id)).filter((row): row is MessageRow => !!row);
  }

  hasInbox(recipient: string): boolean {
    return this.records.rows.inbox.some((row) => row.recipient === recipient && !row.delivered);
  }

  threadLength(rootId: number): number {
    return this.thread(rootId).length;
  }
}
