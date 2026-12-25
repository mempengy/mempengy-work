import type { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { and, asc, eq, isNull, ne, sql } from 'drizzle-orm';
import { agentActor, agentIdOf, type Actor } from '../../../src/feature-api/shared';
import { DEFAULT_BUDGET_TOKENS, type Hat } from '../common/hats';
import { huddleOrm } from './orm';
import { huddleFocus, huddleInbox, huddleMembers, huddleMessages, huddleQuestions, huddles } from './schema';
import { QuestionStore } from './question-store';

export type HuddleRow = typeof huddles.$inferSelect;
export type MemberRow = typeof huddleMembers.$inferSelect;
export type MessageRow = typeof huddleMessages.$inferSelect;
export type HuddleStatus = HuddleRow['status'];
export type MemberStatus = MemberRow['status'];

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

type HuddleTx = Parameters<Parameters<ReturnType<typeof huddleOrm>['transaction']>[0]>[0];
type CopyMaps = { memberMap: Map<string, string>; hatMap: Map<string, string>; docMap: Map<number, number>; commentMap: Map<number, number> };

function copyMessages(tx: HuddleTx, huddleId: string, newHuddleId: string, maps: CopyMaps): Map<number, number> {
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

  const msgs = tx.select().from(huddleMessages).where(eq(huddleMessages.huddleId, huddleId)).orderBy(asc(huddleMessages.id)).all();
  const msgMap = new Map<number, number>();
  for (const { id: oldId, ...msg } of msgs) {
    const copy = tx
      .insert(huddleMessages)
      .values({
        ...msg,
        huddleId: newHuddleId,
        from: actor(msg.from)!,
        to: actor(msg.to),
        rootId: msg.rootId === null ? null : (msgMap.get(msg.rootId) ?? null),
        artifactId: msg.artifactId === null ? null : (maps.docMap.get(msg.artifactId) ?? msg.artifactId),
        commentId: msg.commentId === null ? null : (maps.commentMap.get(msg.commentId) ?? null)
      })
      .returning({ id: huddleMessages.id })
      .get();
    msgMap.set(oldId, copy.id);
  }

  return msgMap;
}

function copyQuestions(
  tx: HuddleTx,
  huddleId: string,
  newHuddleId: string,
  { memberMap, msgMap }: { memberMap: Map<string, string>; msgMap: Map<number, number> }
) {
  const questions = tx.select().from(huddleQuestions).where(eq(huddleQuestions.huddleId, huddleId)).orderBy(asc(huddleQuestions.id)).all();
  for (const { id: _id, ...question } of questions) {
    const member = agentIdOf(question.askedBy);
    tx.insert(huddleQuestions)
      .values({
        ...question,
        huddleId: newHuddleId,
        askedBy: member ? agentActor(memberMap.get(member) ?? member) : question.askedBy,
        messageId: msgMap.get(question.messageId) ?? question.messageId
      })
      .run();
  }
}

function copyInboxes(tx: HuddleTx, msgMap: Map<number, number>, memberMap: Map<string, string>) {
  for (const [oldId, newId] of msgMap) {
    for (const entry of tx.select().from(huddleInbox).where(eq(huddleInbox.messageId, oldId)).all()) {
      tx.insert(huddleInbox)
        .values({ recipient: memberMap.get(entry.recipient) ?? entry.recipient, messageId: newId, delivered: entry.delivered })
        .run();
    }
  }
}

/** The database side of a huddle: its rows and nothing else. The service decides what happens and calls these to record it. */
export class HuddleStore {
  private orm;
  readonly questions: QuestionStore;
  constructor(
    db: DatabaseSync,
    private markAsAgent: (threadId: string) => void = () => undefined
  ) {
    this.orm = huddleOrm(db);
    this.questions = new QuestionStore(this.orm);
  }

  private copyMembers(tx: HuddleTx, huddleId: string, newHuddleId: string, maps: CopyMaps) {
    for (const member of this.everyMember(huddleId)) {
      const threadId = maps.memberMap.get(member.threadId);
      if (!threadId) {
        continue;
      }

      tx.insert(huddleMembers)
        .values({
          ...member,
          threadId,
          huddleId: newHuddleId,
          hatId: maps.hatMap.get(member.hatId) ?? member.hatId,
          status: member.status === 'running' || member.status === 'queued' ? 'idle' : member.status
        })
        .run();
      this.markAsAgent(threadId);
    }
  }

  /** A new huddle in a chat, running, with the given budget (the default if none). The chat must already exist. */
  create(threadId: string, goal: string, budget: number = DEFAULT_BUDGET_TOKENS): HuddleRow {
    const id = randomUUID();

    return this.orm
      .insert(huddles)
      .values({ id, threadId, status: 'running', goal, budgetTokens: budget, startedAt: Date.now(), summary: '' })
      .returning()
      .get();
  }

  /** The expert the user is talking to in this chat (a hat id), or null. */
  focus(threadId: string): string | null {
    return this.orm.select({ hatId: huddleFocus.hatId }).from(huddleFocus).where(eq(huddleFocus.threadId, threadId)).get()?.hatId ?? null;
  }

  setFocus(threadId: string, hatId: string | null) {
    if (hatId === null) {
      this.orm.delete(huddleFocus).where(eq(huddleFocus.threadId, threadId)).run();
    } else {
      this.orm.insert(huddleFocus).values({ threadId, hatId }).onConflictDoUpdate({ target: huddleFocus.threadId, set: { hatId } }).run();
    }
  }

  /** The chat's huddle that has not ended, if any. */
  active(threadId: string): HuddleRow | undefined {
    return this.orm
      .select()
      .from(huddles)
      .where(and(eq(huddles.threadId, threadId), ne(huddles.status, 'ended')))
      .get();
  }

  /** Every huddle that has not ended, in any chat. */
  unfinished(): HuddleRow[] {
    return this.orm.select().from(huddles).where(ne(huddles.status, 'ended')).all();
  }

  /** Every huddle a chat has had, oldest first. */
  ofThread(threadId: string): HuddleRow[] {
    return this.orm.select().from(huddles).where(eq(huddles.threadId, threadId)).orderBy(asc(huddles.startedAt)).all();
  }

  /** Every member of a huddle, removed ones too. */
  everyMember(huddleId: string): MemberRow[] {
    return this.orm.select().from(huddleMembers).where(eq(huddleMembers.huddleId, huddleId)).orderBy(asc(huddleMembers.createdAt)).all();
  }

  /**
   * Copies one huddle into another chat: its members, the floor and the member threads, and what is waiting in inboxes. The members' own
   * chats are copied by the caller; `memberMap` says which copy stands for which. A huddle that was still going is copied paused, since
   * no run goes with it.
   */
  copyTo(
    huddleId: string,
    toThreadId: string,
    maps: { memberMap: Map<string, string>; hatMap: Map<string, string>; docMap: Map<number, number>; commentMap: Map<number, number> }
  ): HuddleRow {
    const src = this.get(huddleId)!;
    const id = randomUUID();

    return this.orm.transaction((tx) => {
      const { threadId: _t, id: _i, ...rest } = src;
      const row = tx
        .insert(huddles)
        .values({ ...rest, id, threadId: toThreadId, status: src.status === 'ended' ? 'ended' : 'paused' })
        .returning()
        .get();
      this.copyMembers(tx, huddleId, id, maps);
      const msgMap = copyMessages(tx, huddleId, id, maps);
      copyInboxes(tx, msgMap, maps.memberMap);
      copyQuestions(tx, huddleId, id, { memberMap: maps.memberMap, msgMap });

      return row;
    });
  }

  get(huddleId: string): HuddleRow | undefined {
    return this.orm.select().from(huddles).where(eq(huddles.id, huddleId)).get();
  }

  setStatus(huddleId: string, status: HuddleStatus) {
    this.orm.update(huddles).set({ status }).where(eq(huddles.id, huddleId)).run();
  }

  setBudget(huddleId: string, tokens: number) {
    this.orm.update(huddles).set({ budgetTokens: tokens }).where(eq(huddles.id, huddleId)).run();
  }

  end(huddleId: string, summary: string) {
    this.orm.update(huddles).set({ status: 'ended', endedAt: Date.now(), summary }).where(eq(huddles.id, huddleId)).run();
  }

  /** The summary the main chat wrote after the huddle closed. */
  setSummary(huddleId: string, summary: string) {
    this.orm.update(huddles).set({ summary }).where(eq(huddles.id, huddleId)).run();
  }

  /** A member joins a huddle with its hat. Its thread must already exist. */
  addMember(huddleId: string, memberThreadId: string, hat: Hat, onCall = false): MemberRow {
    this.markAsAgent(memberThreadId);

    return this.orm.transaction((tx) => {
      return tx
        .insert(huddleMembers)
        .values({ threadId: memberThreadId, huddleId, hatId: hat.id, name: hat.name, status: 'idle', note: '', onCall, createdAt: Date.now() })
        .returning()
        .get();
    });
  }

  /** An on-call member has been called: it takes part like any other from now on. */
  setOnCall(memberThreadId: string, onCall: boolean) {
    this.orm.update(huddleMembers).set({ onCall }).where(eq(huddleMembers.threadId, memberThreadId)).run();
  }

  member(memberThreadId: string): MemberRow | undefined {
    return this.orm.select().from(huddleMembers).where(eq(huddleMembers.threadId, memberThreadId)).get();
  }

  /** Members still in the huddle: removed ones are left out. */
  members(huddleId: string): MemberRow[] {
    return this.orm
      .select()
      .from(huddleMembers)
      .where(and(eq(huddleMembers.huddleId, huddleId), ne(huddleMembers.status, 'removed')))
      .orderBy(asc(huddleMembers.createdAt))
      .all();
  }

  /** The member with this name, ignoring case. Removed members are left out. */
  memberByName(huddleId: string, name: string): MemberRow | undefined {
    return this.members(huddleId).find((member) => member.name.toLowerCase() === name.trim().toLowerCase());
  }

  setMemberStatus(memberThreadId: string, status: MemberStatus, note?: string) {
    this.orm
      .update(huddleMembers)
      .set({ status, ...(note === undefined ? {} : { note }) })
      .where(eq(huddleMembers.threadId, memberThreadId))
      .run();
  }

  /** Keeps what a member settled for the user, after what it reported before. */
  addAssumptions(memberThreadId: string, added: string[]) {
    const before = this.member(memberThreadId)?.assumptions ?? [];
    const assumptions = [...new Set([...before, ...added.map((assumption) => assumption.trim()).filter(Boolean)])];
    this.orm.update(huddleMembers).set({ assumptions }).where(eq(huddleMembers.threadId, memberThreadId)).run();
  }

  /** A member that was in an ended huddle joins this one again, keeping its thread and its context. */
  moveMember(memberThreadId: string, huddleId: string, onCall = false) {
    this.orm
      .update(huddleMembers)
      .set({ huddleId, status: 'idle', note: '', assumptions: [], onCall, createdAt: Date.now() })
      .where(eq(huddleMembers.threadId, memberThreadId))
      .run();
  }

  /** A member of an ended huddle in this chat with this hat, newest first: used to rejoin it with what it knew. */
  /** Every member a chat has had in any huddle, removed ones included, for the names the window shows. */
  allMembers(threadId: string): MemberRow[] {
    return this.orm
      .select({ m: huddleMembers })
      .from(huddleMembers)
      .innerJoin(huddles, eq(huddles.id, huddleMembers.huddleId))
      .where(eq(huddles.threadId, threadId))
      .orderBy(asc(huddleMembers.createdAt))
      .all()
      .map((row) => row.m);
  }

  pastMember(threadId: string, hatId: string): MemberRow | undefined {
    return (
      this.orm
        .select({ m: huddleMembers })
        .from(huddleMembers)
        .innerJoin(huddles, eq(huddles.id, huddleMembers.huddleId))
        .where(and(eq(huddles.threadId, threadId), eq(huddles.status, 'ended'), eq(huddleMembers.hatId, hatId)))
        // Members made in the same millisecond keep their insertion order, so the rowid decides which is newest.
        .orderBy(sql`huddle_members.rowid DESC`)
        .get()?.m
    );
  }

  message(id: number): MessageRow | undefined {
    return this.orm.select().from(huddleMessages).where(eq(huddleMessages.id, id)).get();
  }

  /** A member-to-member thread in order: its first message, then the replies. */
  /** The members one member has asked in a thread of their own and not heard back from. */
  unansweredAsks(huddleId: string, from: Actor): string[] {
    const messages = this.orm.select().from(huddleMessages).where(eq(huddleMessages.huddleId, huddleId)).all();
    const isAnswered = (ask: MessageRow) => messages.some((reply) => reply.rootId === ask.id && reply.from === agentActor(ask.to!));

    return messages.filter((ask) => ask.from === from && ask.rootId === null && ask.to !== null && !isAnswered(ask)).map((ask) => ask.to!);
  }

  thread(rootId: number): MessageRow[] {
    return this.orm
      .select()
      .from(huddleMessages)
      .where(sql`${huddleMessages.id} = ${rootId} OR ${huddleMessages.rootId} = ${rootId}`)
      .orderBy(asc(huddleMessages.id))
      .all();
  }

  post(msg: NewMessage): MessageRow {
    return this.orm
      .insert(huddleMessages)
      .values({ ...msg, createdAt: Date.now() })
      .returning()
      .get();
  }

  /** The floor's messages so far, oldest first: posts and questions to the facilitator, not thread replies. */
  floor(huddleId: string): MessageRow[] {
    return this.orm
      .select()
      .from(huddleMessages)
      .where(and(eq(huddleMessages.huddleId, huddleId), isNull(huddleMessages.rootId)))
      .orderBy(asc(huddleMessages.id))
      .all();
  }

  queue(recipient: string, messageId: number) {
    this.orm.insert(huddleInbox).values({ recipient, messageId, delivered: false }).run();
  }

  /** The messages waiting for a recipient, oldest first, marked delivered in the same step. */
  takeInbox(recipient: string): MessageRow[] {
    return this.orm.transaction((tx) => {
      const rows = tx
        .select({ m: huddleMessages })
        .from(huddleInbox)
        .innerJoin(huddleMessages, eq(huddleMessages.id, huddleInbox.messageId))
        .where(and(eq(huddleInbox.recipient, recipient), eq(huddleInbox.delivered, false)))
        .orderBy(asc(huddleInbox.id))
        .all()
        .map((row) => row.m);
      if (rows.length) {
        tx.update(huddleInbox)
          .set({ delivered: true })
          .where(and(eq(huddleInbox.recipient, recipient), eq(huddleInbox.delivered, false)))
          .run();
      }

      return rows;
    });
  }

  hasInbox(recipient: string): boolean {
    return !!this.orm
      .select({ id: huddleInbox.id })
      .from(huddleInbox)
      .where(and(eq(huddleInbox.recipient, recipient), eq(huddleInbox.delivered, false)))
      .get();
  }

  /** How many messages a thread has: its first message and the replies to it. */
  threadLength(rootId: number): number {
    // node:sqlite returns counts as bigint, so the number is converted here.
    return Number(
      this.orm
        .select({ n: sql<number>`count(*)` })
        .from(huddleMessages)
        .where(sql`${huddleMessages.id} = ${rootId} OR ${huddleMessages.rootId} = ${rootId}`)
        .get()?.n ?? 0
    );
  }
}
