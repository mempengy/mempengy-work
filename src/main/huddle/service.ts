import { memberActor, memberIdOf, type Actor } from '../../shared/actor';
import {
  BUDGET_STEP_TOKENS,
  DEFAULT_HATCH_LIMIT,
  DEFAULT_PARALLEL_AGENTS,
  MAX_MEMBERS,
  MENTION_DEPTH_LIMIT,
  PRESET_HATS,
  THREAD_MESSAGE_LIMIT,
  UNLIMITED_BUDGET,
  WRAP_UP_TIMEOUT_MS,
  type Hat
} from '../../shared/huddle/hats';
import type { ArtifactStore } from '../artifacts';
import type { AgentEvent } from '../../shared/events';
import type { HuddleInfo } from '../../shared/ipc';
import type { CommentStore } from '../comments';
import type { ThreadStore } from '../db';
import type { ClaimStore } from '../claims';
import { MemberActivity } from './activity';
import type { ChatHatStore } from './hat-store';
import { huddleInfo } from './info';
import { consultRequest, formatMessage, MODERATOR_HINT, summaryRequest, WRAP_UP } from './prompts';
import type { HuddleRow, HuddleStore, MemberRow, MessageRow, NewMessage } from './store';
import { copy } from '../../themes/active';

/** The part of the run coordinator a huddle uses: starting a member or the facilitator, and asking whether one is busy. */
export interface HuddleRunner {
  start(threadId: string, text: string): void;
  stop(threadId: string): void;
  isBusy(threadId: string): boolean;
}

/** How a huddle talks. `directThreads: false` is the facilitator-only setup: members pass questions through the facilitator. */
export interface HuddleOptions {
  directThreads: boolean;
  /** When false, a member's brief carries the floor so far, so it need not read the posts before its first take. */
  blindRound: boolean;
  threadLimit: number;
}

export const DEFAULT_HUDDLE_OPTIONS: HuddleOptions = { directThreads: true, blindRound: true, threadLimit: THREAD_MESSAGE_LIMIT };

export interface HuddleServiceDeps {
  huddles: HuddleStore;
  threads: Pick<ThreadStore, 'create' | 'get'> & Partial<Pick<ThreadStore, 'setHuddleMode'>>;
  artifacts: Pick<ArtifactStore, 'list'>;
  comments: Pick<CommentStore, 'add' | 'reply' | 'resolve' | 'list'>;
  runs: HuddleRunner;
  /** Tokens spent by these chats since a time. */
  usage: (threadIds: string[], since: number) => number;
  personaName: () => string;
  /** The nickname the user gave in their profile; empty when there is none. */
  userName?: () => string;
  /** How many agents may run at once; read at each start, so a change applies at once. */
  maxParallelAgents?: () => number;
  /** The token budget a new huddle starts with; the default when not given. */
  budget?: () => number;
  /** The facilitator's latest answer: the summary, once a huddle is asked to end. */
  summaryOf?: (threadId: string) => string;
  /** Claims a member holds are dropped when its run ends and when the huddle ends. */
  claims?: Pick<ClaimStore, 'releaseAll' | 'list'>;
  /** Finds an expert by id: a preset, one hatched in the chat, or one the user made. */
  hatOf?: (id: string, chatId?: string) => Hat | undefined;
  /** The experts hatched for each chat, and the settings that govern hatching; read at each call, so a change applies at once. */
  chatHats?: Pick<ChatHatStore, 'list' | 'create'>;
  hatchEnabled?: () => boolean;
  hatchLimit?: () => number;
  /** Shows the user's own message in the chat, without sending it to the facilitator. */
  recordUser?: (threadId: string, text: string, replyTo?: string, focusHatId?: string) => void;
  /** Tells the window: the huddle's state (to the chat) and a member's messages (saved in the chat). */
  emit?: (threadId: string, ev: AgentEvent) => void;
}

type Draft = Omit<NewMessage, 'huddleId'>;

/**
 * The bus of a huddle. Every message is stored, then queued for each recipient; a recipient that is idle is started with its
 * waiting messages, one that is busy takes them at its next step (see `inboxFor`), and a member beyond the running limit waits
 * its turn. The facilitator is the parent chat itself, so its messages come through the same path.
 */

export class HuddleService {
  /** The depth of the message that last woke each chat: a message it sends next is one deeper. */
  private depthOf = new Map<string, number>();
  /** Members whose latest message came from the user: what they post next is their answer to the user, not something for the facilitator to act on. */
  private answeringUser = new Set<string>();
  /** Follow-up questions to an expert that was still answering, in order, until its run ends. */
  private consultWaiting = new Map<string, string[]>();
  /** The experts the user asked in each chat that have not replied yet (member thread ids, in the order asked). */
  private replying = new Map<string, Set<string>>();
  /** Suggestions for a Huddle session from a consulted expert, for a facilitator that was busy, until its run ends. */
  private suggestions = new Map<string, string[]>();
  /** For each paused huddle, the members whose runs the pause stopped, so a resume can tell them to go on. */
  private stopped = new Map<string, Set<string>>();
  /** Huddles that used up their budget, until the user keeps going. */
  readonly budgetReached = new Set<string>();
  /** The summary the main chat has been asked for, by chat, until its run ends and the summary is recorded. */
  private summarizing = new Map<string, string>();
  /** A summary request for a chat that was busy when its huddle closed: it is sent when that run ends. */
  private summaryWaiting = new Map<string, { huddleId: string; text: string }>();
  /** Wrap-up timers, one per huddle that is ending. */
  private timers = new Map<string, ReturnType<typeof setTimeout>>();
  /** What each member is doing now. */
  private activity: MemberActivity;

  constructor(
    private d: HuddleServiceDeps,
    /** The experiment switches. The defaults are the product's behaviour; the evals change them one at a time. */
    private options: HuddleOptions = DEFAULT_HUDDLE_OPTIONS
  ) {
    this.activity = new MemberActivity({
      huddles: d.huddles,
      artifacts: d.artifacts,
      emit: d.emit,
      nameOf: (a) => this.nameOf(a),
      publish: (id) => this.publish(id)
    });
  }

  // Who is who

  private member(threadId: string): MemberRow | undefined {
    return this.d.huddles.member(threadId);
  }

  /** The member's own record, or an error the model can act on. */
  private requireMember(threadId: string): MemberRow {
    const m = this.member(threadId);
    if (!m || m.status === 'removed') {
      throw new Error('Only a member of Huddle can do this. This chat has no Huddle session.');
    }

    return m;
  }

  /** The huddle a chat works in: a member's huddle, or the chat's own active one for the facilitator. */
  private huddleOf(threadId: string): HuddleRow | undefined {
    const m = this.member(threadId);
    if (m) {
      return this.d.huddles.get(m.huddleId);
    }

    return this.d.huddles.active(threadId);
  }

  private nameOf(actor: Actor): string {
    if (actor === 'user') {
      return this.d.userName?.().trim() || copy.common.you;
    }

    if (actor === 'persona') {
      return this.d.personaName();
    }

    return this.d.huddles.member(memberIdOf(actor) ?? '')?.name ?? copy.system.huddle.member;
  }

  // Delivery

  /** Stores a message, queues it for each recipient and wakes them. */
  private send(huddleId: string, draft: Draft, recipients: string[], quiet: string[] = []): MessageRow {
    const row = this.d.huddles.post({ ...draft, huddleId });
    const huddle = this.d.huddles.get(huddleId)!;
    // A member's message is shown in the chat as a huddle message. The facilitator's own lines are shown as they are, and the user's
    // is already in the chat as their own bubble.
    if (draft.from !== 'persona' && draft.from !== 'user') {
      // Its first reply to the user ends the wait, unless the user already asked it something else that is waiting its turn.
      const author = memberIdOf(draft.from as Actor);
      if (author && !this.consultWaiting.has(author)) {
        this.stopAwaiting(huddle.threadId, author);
      }

      const to = draft.to ? this.d.huddles.member(draft.to)?.name : undefined;
      this.d.emit?.(huddle.threadId, {
        type: 'huddle_post',
        from: draft.from as Actor,
        name: this.nameOf(draft.from as Actor),
        text: draft.body,
        mentions: to ? [to] : []
      });
    }

    // Once the huddle is ending, what members say to each other goes nowhere (the user can still speak to a member): a message that woke its recipient would start
    // another turn, whose answer would wake the first again, and the wrap-up would never finish.
    if (draft.from === 'user') {
      for (const r of recipients) {
        if (this.member(r)) {
          this.answeringUser.add(r);
        }
      }
    }

    const unique = [
      ...new Set(huddle.status === 'ending' && draft.from !== 'persona' && draft.from !== 'user' ? recipients.filter((r) => r === huddle.threadId) : recipients)
    ];
    for (const r of quiet) {
      if (!unique.includes(r)) {
        this.d.huddles.queue(r, row.id);
      }
    } // read at its next run, without waking it

    for (const r of unique) {
      this.d.huddles.queue(r, row.id);
    }

    for (const r of unique) {
      this.wake(r, draft.from === 'user');
    }

    this.publish(huddleId);

    return row;
  }

  /** The huddle as the window shows it, to the chat it works in. Nothing is shown once it has ended. */
  publish(huddleId: string) {
    const h = this.d.huddles.get(huddleId);
    if (!h) {
      return;
    }

    this.d.emit?.(h.threadId, { type: 'huddle_state', huddle: this.infoOf(huddleId) });
  }

  /** The chat's running (or ending or paused) huddle, as the window shows it. */
  info(threadId: string): HuddleInfo | null {
    const h = this.d.huddles.active(threadId);

    return h ? this.infoOf(h.id) : null;
  }

  /** Member thread id to name, for every member the chat has had, so the window can label old messages. */
  memberNames(threadId: string): Record<string, string> {
    return Object.fromEntries(this.d.huddles.allMembers(threadId).map((m) => [m.threadId, m.name]));
  }

  /** Members that were not asked for a first take and have not been called yet. */
  onCallNames(threadId: string): string[] {
    const huddle = this.d.huddles.active(threadId);

    return huddle
      ? this.d.huddles
          .members(huddle.id)
          .filter((m) => m.onCall)
          .map((m) => m.name)
      : [];
  }

  /** The facilitator moderates: a short message of its own to one member, sent in its name. */
  direct(threadId: string, name: string, text: string): void {
    const huddle = this.d.huddles.active(threadId);
    if (!huddle) {
      throw new Error(copy.system.huddle.none);
    }

    const m = this.d.huddles.memberByName(huddle.id, name);
    if (!m) {
      throw new Error(`There is no member named "${name}". Members: ${this.names(huddle.id)}.`);
    }

    const body = text.trim();
    if (!body) {
      throw new Error('A message needs some text.');
    }

    this.send(
      huddle.id,
      {
        from: 'persona',
        to: m.threadId,
        rootId: null,
        artifactId: null,
        quote: '',
        body: `[Huddle] ${this.d.personaName()}, the facilitator, says to you:\n${body}`,
        depth: 0
      },
      [m.threadId]
    );
  }

  /** The user speaks to one member: its words arrive as the user's own, in its thread. */
  tell(threadId: string, name: string, text: string): void {
    const huddle = this.d.huddles.active(threadId);
    if (!huddle) {
      throw new Error('This chat has no huddle.');
    }

    const m = this.d.huddles.memberByName(huddle.id, name);
    if (!m) {
      throw new Error(`There is no member named "${name}".`);
    }

    const body = text.trim();
    if (!body) {
      return;
    }

    this.awaitReply(threadId, [m.threadId]);
    this.send(huddle.id, { from: 'user', to: m.threadId, rootId: null, artifactId: null, quote: '', body, depth: 0 }, [m.threadId]);
  }

  /**
   * The user speaks to experts by name: the message shows in the chat as theirs and goes to those experts only. The facilitator is
   * not woken; it reads the exchange at its next turn.
   */
  say(threadId: string, names: string[], text: string): void {
    const huddle = this.d.huddles.active(threadId);
    if (!huddle) {
      throw new Error(copy.system.huddle.none);
    }

    const members = names.map((n) => {
      const m = this.d.huddles.memberByName(huddle.id, n);
      if (!m) {
        throw new Error(`There is no member named "${n}".`);
      }

      return m;
    });
    const body = text.trim();
    if (!body || !members.length) {
      return;
    }

    this.d.recordUser?.(threadId, body); // it names them with @, so the bubble needs no mark
    this.awaitReply(
      threadId,
      members.map((m) => m.threadId)
    );
    for (const m of members) {
      this.send(huddle.id, { from: 'user', to: m.threadId, rootId: null, artifactId: null, quote: '', body, depth: 0 }, [m.threadId]);
    }
  }

  /**
   * A question to one expert while no Huddle session runs. The expert answers in its own thread, in the chat, and nothing else starts: a
   * question to one expert is not a reason for a Huddle session. The facilitator is not woken. An expert this chat never had gets a thread
   * kept in a closed huddle that shows nothing, so it is the same expert at the next question. False when there is no such expert.
   */
  consult(threadId: string, hatId: string, text: string): boolean {
    if (this.d.huddles.active(threadId)) {
      return false;
    }

    const m = this.d.huddles.pastMember(threadId, hatId) ?? this.seat(threadId, hatId);
    if (!m || m.status === 'removed') {
      return false;
    }

    const body = text.trim();
    if (!body) {
      return true;
    }

    // A message that names the expert with @ says who it is for; one that does not (the user is talking to it) gets a "Reply to" mark.
    const named = new RegExp(`(^|[^\\w-])@${m.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w-])`, 'i').test(body);
    this.d.recordUser?.(threadId, body, named ? undefined : m.name, m.hatId); // the hat is kept so a rewind can put the focus back
    this.d.huddles.setFocus(threadId, m.hatId);
    this.awaitReply(threadId, [m.threadId]);
    // Still answering the last question: this one waits and goes in as soon as that answer is done.
    if (this.d.runs.isBusy(m.threadId)) {
      this.consultWaiting.set(m.threadId, [...(this.consultWaiting.get(m.threadId) ?? []), body]);

      return true;
    }

    this.askConsulted(m.threadId, body);

    return true;
  }

  /**
   * An expert answering a follow-up asks the facilitator to propose a Huddle session. The facilitator is woken with the suggestion (or when
   * its current run ends) and starts it with huddle_start, which the user approves.
   */
  suggest(memberThreadId: string, title: string, goal: string, experts: string[]) {
    const m = this.member(memberThreadId);
    const huddle = m && this.d.huddles.get(m.huddleId);
    if (!m || !huddle || huddle.status !== 'ended') {
      throw new Error('Only an expert answering a follow-up can suggest a Huddle session.');
    }

    if (this.d.huddles.active(huddle.threadId)) {
      throw new Error(copy.system.huddle.running);
    }

    const list = experts.map((e) => e.trim()).filter(Boolean);
    if (!list.length || !goal.trim()) {
      throw new Error('Give the goal and the experts to bring in.');
    }

    const text = `[Huddle] ${m.name}, who the user is talking to, suggests a Huddle session. Title: ${title.trim() || 'untitled'}. Goal: ${goal.trim()}. Experts it wants: ${list.join(', ')}. Pick them from huddle_experts, and give ${m.name} a first take if it should join. If it fits what the user asked, start it with huddle_start (the user approves) and say nothing else; if two experts are not needed, do not start one.`;
    if (this.d.runs.isBusy(huddle.threadId)) {
      this.suggestions.set(huddle.threadId, [...(this.suggestions.get(huddle.threadId) ?? []), text]);
    } else {
      this.d.runs.start(huddle.threadId, text);
    }
  }

  /** The user asked these experts something: each is "replying" until its first message or the end of its run. */
  private awaitReply(chatId: string, memberThreadIds: string[]) {
    const set = this.replying.get(chatId) ?? new Set<string>();
    for (const id of memberThreadIds) {
      set.delete(id); // asked again: it goes to the end
      set.add(id);
    }

    this.replying.set(chatId, set);
    this.publishReplying(chatId);
  }

  private stopAwaiting(chatId: string, memberThreadId?: string) {
    const set = this.replying.get(chatId);
    if (!set) {
      return;
    }

    if (memberThreadId === undefined) {
      set.clear();
    } else if (!set.delete(memberThreadId)) {
      return;
    }

    if (!set.size) {
      this.replying.delete(chatId);
    }

    this.publishReplying(chatId);
  }

  /** Names of the experts the chat is waiting on, in the order asked. */
  replyingNames(chatId: string): string[] {
    return [...(this.replying.get(chatId) ?? [])].map((id) => this.d.huddles.member(id)?.name).filter((n): n is string => !!n);
  }

  private publishReplying(chatId: string) {
    this.d.emit?.(chatId, { type: 'huddle_replying', names: this.replyingNames(chatId) });
  }

  private askConsulted(memberThreadId: string, body: string) {
    this.answeringUser.add(memberThreadId);
    this.depthOf.set(memberThreadId, 0);
    const who = this.nameOf('user');
    this.d.runs.start(memberThreadId, consultRequest(who === 'You' ? copy.system.huddle.theUser : who, body));
  }

  /** The expert the user is talking to, as the window shows it; null when none, or when a Huddle session runs (it takes over). */
  focusOf(threadId: string): { hatId: string; name: string } | null {
    const hatId = this.d.huddles.focus(threadId);
    if (!hatId || this.d.huddles.active(threadId)) {
      return null;
    }

    try {
      return { hatId, name: this.hatById(hatId, threadId).name };
    } catch {
      this.d.huddles.setFocus(threadId, null); // the expert is gone: nothing to talk to

      return null;
    }
  }

  clearFocus(threadId: string) {
    this.d.huddles.setFocus(threadId, null);
  }

  /** A thread for an expert the chat never had, kept in a huddle that is closed from the start: no marker, no roster, no brief. */
  private seat(threadId: string, hatId: string): MemberRow | undefined {
    let hat: Hat;
    try {
      hat = this.hatById(hatId, threadId);
    } catch {
      return undefined;
    }

    const parent = this.d.threads.get(threadId);
    if (!parent) {
      return undefined;
    }

    const closed = this.d.huddles.create(threadId, copy.system.huddle.expertQuestions);
    this.d.huddles.end(closed.id, '');
    const thread = this.d.threads.create(parent.workspace, parent.model, hat.name, parent.projectId, threadId, parent.workspaceId, 'work', parent.permission);

    return this.d.huddles.addMember(closed.id, thread.id, hat);
  }

  private infoOf(huddleId: string): HuddleInfo | null {
    return huddleInfo(
      {
        huddles: this.d.huddles,
        artifacts: this.d.artifacts,
        claims: this.d.claims,
        usage: this.d.usage,
        hatOf: this.d.hatOf,
        doing: (id) => this.activity.get(id),
        budgetReached: (id) => this.budgetReached.has(id)
      },
      huddleId
    );
  }

  /** Reads a member's tool calls from its run, to say what it is doing now. */
  onEvent(threadId: string, ev: AgentEvent) {
    const m = this.member(threadId);
    if (m) {
      this.activity.onEvent(m, ev);
    }
  }

  private maxParallel(): number {
    return Math.max(1, this.d.maxParallelAgents?.() ?? DEFAULT_PARALLEL_AGENTS);
  }

  /** Members running now, not counting `except`: the one being woken does not take its own place. */
  private runningMembers(huddleId: string, except?: string): number {
    return this.d.huddles.members(huddleId).filter((m) => m.status === 'running' && m.threadId !== except).length;
  }

  /**
   * Starts a recipient with its waiting messages, if it is free to run. Nothing happens while the huddle is paused or ended. While it
   * is ending, members still wake to finish and report, but the floor is not reopened.
   */
  private wake(recipient: string, byUser = false) {
    const huddle = this.huddleOf(recipient);
    if (!huddle || (huddle.status !== 'running' && huddle.status !== 'ending')) {
      return;
    }

    if (this.d.runs.isBusy(recipient)) {
      return;
    } // its run takes the inbox at the next step

    const member = this.member(recipient);
    if (huddle.status === 'ending') {
      // The facilitator is not woken while members wrap up: it summarizes once the huddle is closed. A member that reported or was stopped does not start again.
      if (recipient === huddle.threadId) {
        return;
      }

      if (!byUser && member && (member.status === 'done' || member.status === 'blocked')) {
        return;
      }
    }

    if (member) {
      if (member.status === 'removed') {
        return;
      }

      // The limit holds while the huddle winds up too: members asked to wrap up wait their turn like any other.
      if (this.runningMembers(huddle.id, recipient) >= this.maxParallel()) {
        this.d.huddles.setMemberStatus(recipient, 'queued');

        return;
      }
    }

    const msgs = this.d.huddles.takeInbox(recipient);
    if (!msgs.length) {
      return;
    }

    if (member?.onCall) {
      this.d.huddles.setOnCall(recipient, false);
    }

    if (member) {
      this.d.huddles.setMemberStatus(recipient, 'running');
    }

    this.depthOf.set(recipient, Math.max(0, ...msgs.map((m) => m.depth)));
    this.d.runs.start(recipient, [...msgs.map((m) => formatMessage(m, (a) => this.nameOf(a))), ...(member ? [] : [MODERATOR_HINT])].join('\n\n'));
  }

  /** The waiting messages of a chat, formatted, taken now. Its run takes them at the next step. */
  inboxFor(threadId: string): string[] {
    const status = this.huddleOf(threadId)?.status;
    if (status !== 'running' && status !== 'ending') {
      return [];
    } // paused or ended: the messages wait

    const msgs = this.d.huddles.takeInbox(threadId);
    if (msgs.length) {
      this.depthOf.set(threadId, Math.max(...msgs.map((m) => m.depth)));
    }

    return [...msgs.map((m) => formatMessage(m, (a) => this.nameOf(a))), ...(msgs.length && !this.member(threadId) ? [MODERATOR_HINT] : [])];
  }

  // The facilitator's calls

  /** Starts a huddle in a chat with the given experts. Each joins with its own thread and a brief. */
  start(threadId: string, goal: string, hatIds: string[], title?: string, firstTake?: string[]): HuddleRow {
    if (this.d.huddles.active(threadId)) {
      throw new Error('This chat already has a Huddle session. Add experts to it with huddle_add.');
    }

    if (!hatIds.length) {
      throw new Error(copy.system.huddle.pickOne);
    }

    if (hatIds.length > MAX_MEMBERS) {
      throw new Error(copy.system.huddle.tooMany(MAX_MEMBERS));
    }

    for (const id of hatIds) {
      this.hatById(id, threadId);
    }

    // Who gives a first take: all of them unless the facilitator names some. The rest are on call, and someone must call them.
    const named = firstTake?.length ? firstTake.filter((id) => hatIds.includes(id)) : hatIds;
    // A hatched expert is in the huddle for its expertise: it always gives a first take, whatever the facilitator listed.
    const first = [...named, ...hatIds.filter((id) => !named.includes(id) && this.hatById(id, threadId).hatched)];
    if (!first.length) {
      throw new Error('At least one expert must give a first take: name it in first_take.');
    }

    const huddle = this.d.huddles.create(threadId, goal.trim(), this.d.budget?.());
    this.d.huddles.setFocus(threadId, null); // a Huddle session takes over the conversation
    // Huddle mode did its job: the toggle goes off while the huddle runs and stays off after it.
    this.d.threads.setHuddleMode?.(threadId, false);
    this.d.emit?.(threadId, { type: 'huddle_marker', at: 'start', huddleId: huddle.id, goal: huddle.goal, title: title?.trim() || undefined, ts: Date.now() });
    for (const id of hatIds) {
      this.addMember(threadId, id, !first.includes(id));
    }

    return this.d.huddles.get(huddle.id)!;
  }

  /** Adds an expert to the chat's running huddle. A member that was in an earlier huddle here rejoins with its thread. */
  addMember(threadId: string, hatId: string, onCall = false): MemberRow {
    const huddle = this.d.huddles.active(threadId);
    if (!huddle) {
      throw new Error('This chat has no huddle. Start one with huddle_start.');
    }

    const hat = this.hatById(hatId, threadId);
    const current = this.d.huddles.members(huddle.id);
    if (current.length >= MAX_MEMBERS) {
      throw new Error(copy.system.huddle.tooMany(MAX_MEMBERS));
    }

    if (current.some((m) => m.hatId === hat.id)) {
      throw new Error(copy.system.huddle.alreadyIn(hat.name));
    }

    const past = this.d.huddles.pastMember(threadId, hat.id);
    let memberThreadId: string;
    if (past) {
      this.d.huddles.moveMember(past.threadId, huddle.id, onCall);
      memberThreadId = past.threadId;
    } else {
      const parent = this.d.threads.get(threadId);
      if (!parent) {
        throw new Error(copy.system.chats.gone);
      }

      const thread = this.d.threads.create(parent.workspace, parent.model, hat.name, parent.projectId, threadId, parent.workspaceId, 'work', parent.permission);
      this.d.huddles.addMember(huddle.id, thread.id, hat, onCall);
      memberThreadId = thread.id;
    }

    const docs =
      this.d.artifacts
        .list(threadId)
        .map((a) => `#${a.id} "${a.title}"`)
        .join(', ') || 'none yet';
    // With the blind round off, the brief carries the floor so far, so the member reads the others before its first take.
    const so = this.options.blindRound
      ? ''
      : this.d.huddles
          .floor(huddle.id)
          .map((m) => formatMessage(m, (a) => this.nameOf(a)))
          .join('\n\n');
    const ask = onCall
      ? 'You are on call: do not start yet and write nothing now. Your first message will come when someone needs you, with what they need; then read the documents and do it.'
      : 'Start with your first take.';
    const brief = `[Huddle] Goal: ${huddle.goal}\nDocuments in this chat: ${docs}.${so ? `\nSo far:\n${so}` : ''}\n${ask}`;
    // An on-call member's brief waits in its inbox, without waking it, and reaches it together with the first call.
    this.send(
      huddle.id,
      { from: 'persona', to: memberThreadId, rootId: null, artifactId: null, quote: '', body: brief, depth: 0 },
      onCall ? [] : [memberThreadId],
      onCall ? [memberThreadId] : []
    );

    return this.d.huddles.member(memberThreadId)!;
  }

  private hatById(id: string, threadId?: string): Hat {
    const hat = this.d.hatOf?.(id, threadId) ?? PRESET_HATS.find((h) => h.id === id);
    if (!hat) {
      const hatched = threadId ? (this.d.chatHats?.list(threadId) ?? []).map((h) => h.id) : [];
      throw new Error(`There is no expert "${id}". Use one of: ${[...PRESET_HATS.map((h) => h.id), ...hatched].join(', ')}.`);
    }

    return hat;
  }

  /** The experts this chat can use, as lines for the facilitator: the presets, then the ones hatched here. */
  expertLines(threadId: string): string {
    const line = (h: Hat) => `- ${h.id}: ${h.name}. ${h.short}`;
    const hatched = this.d.chatHats?.list(threadId) ?? [];

    return [...PRESET_HATS.map(line), ...(hatched.length ? ['Hatched in this chat (reusable):', ...hatched.map(line)] : [])].join('\n');
  }

  /** The facilitator hatches an expert for this chat: it can join any huddle here, now or later, until the chat is deleted. */
  hatch(threadId: string, input: { name: string; short?: string; prompt: string; color?: number; initials?: string }): Hat {
    if (!this.d.chatHats || this.d.hatchEnabled?.() === false) {
      throw new Error('Hatching experts is switched off in Settings. Use the experts that exist.');
    }

    const used = this.d.chatHats.list(threadId).map((h) => h.color);
    // Without a colour given, the least used one: hatched experts then look different from each other.
    const color =
      input.color ?? [2, 3, 4, 5, 6, 7, 8].reduce((best, c) => (used.filter((u) => u === c).length < used.filter((u) => u === best).length ? c : best));

    return this.d.chatHats.create(
      threadId,
      { name: input.name, initials: input.initials, color, short: input.short ?? '', prompt: input.prompt },
      this.d.hatchLimit?.() ?? DEFAULT_HATCH_LIMIT
    );
  }

  // The members' calls

  /** A message to the floor: the facilitator always gets it; members named in `mentions` get it too. */
  post(threadId: string, text: string, mentions: string[] = []): MessageRow {
    const me = this.requireMember(threadId);
    const huddle = this.d.huddles.get(me.huddleId)!;
    const body = text.trim();
    if (!body) {
      throw new Error('A message needs some text.');
    }

    // An answer to the user goes to the user (the chat shows it) and waits quietly for the facilitator; only the experts it names are woken.
    const toUser = this.answeringUser.delete(me.threadId);
    const recipients = toUser ? [] : [huddle.threadId];
    for (const name of mentions) {
      const m = this.d.huddles.memberByName(huddle.id, name);
      if (!m) {
        throw new Error(`There is no member named "${name}". Members: ${this.names(huddle.id)}.`);
      }

      if (m.threadId !== me.threadId) {
        recipients.push(m.threadId);
      }
    }

    return this.send(
      huddle.id,
      { from: memberActor(me.threadId), to: null, rootId: null, artifactId: null, quote: '', body, depth: this.depthOf.get(me.threadId) ?? 0 },
      recipients,
      toUser ? [huddle.threadId] : []
    );
  }

  /** Asks one member a question, in a new thread. With an artifact and a quote, also leaves a comment on that passage. */
  /** Whether members take their first turn without the others' posts (the default). */
  blindRound(): boolean {
    return this.options.blindRound;
  }

  ask(threadId: string, name: string, question: string, artifactId?: number, quote?: string): MessageRow {
    const me = this.requireMember(threadId);
    const huddle = this.d.huddles.get(me.huddleId)!;
    const target = this.d.huddles.memberByName(huddle.id, name);
    if (!target) {
      throw new Error(`There is no member named "${name}". Members: ${this.names(huddle.id)}.`);
    }

    if (target.threadId === me.threadId) {
      throw new Error('You cannot ask yourself. Ask another member, or post to the floor with huddle_post.');
    }

    const depth = (this.depthOf.get(me.threadId) ?? 0) + 1;
    if (depth > MENTION_DEPTH_LIMIT) {
      throw new Error('This exchange has gone too deep. Post to the floor with huddle_post so the facilitator can decide.');
    }

    const body = question.trim();
    if (!this.options.directThreads) {
      return this.send(
        huddle.id,
        {
          from: 'persona',
          to: null,
          rootId: null,
          artifactId: null,
          quote: '',
          body: `[Huddle] ${this.nameOf(memberActor(me.threadId))} wants to ask ${target.name}: ${body}`,
          depth: 0
        },
        [huddle.threadId]
      );
    }

    const commentId =
      artifactId && quote ? this.d.comments.add(huddle.threadId, artifactId, quote, `@${target.name} ${body}`, memberActor(me.threadId)).id : null;

    return this.send(
      huddle.id,
      { from: memberActor(me.threadId), to: target.threadId, rootId: null, artifactId: artifactId ?? null, quote: quote ?? '', body, depth, commentId },
      [target.threadId]
    );
  }

  /** Replies in a member-to-member thread, up to its limit. A thread that fills is reported to the facilitator. */
  reply(threadId: string, rootId: number, text: string): MessageRow {
    const me = this.requireMember(threadId);
    const huddle = this.d.huddles.get(me.huddleId)!;
    const root = this.d.huddles.message(rootId);
    if (!root || root.huddleId !== huddle.id) {
      throw new Error(`There is no thread ${rootId} in this Huddle session.`);
    }

    if (this.d.huddles.threadLength(root.id) >= this.options.threadLimit) {
      throw new Error(`Thread ${root.id} has reached its limit. If you still disagree, say so in one huddle_post to the facilitator.`);
    }

    const body = text.trim();
    if (!body) {
      throw new Error('A reply needs some text.');
    }

    const myActor = memberActor(me.threadId);
    const partner = root.from === myActor ? root.to! : (memberIdOf(root.from) ?? huddle.threadId);
    const row = this.send(
      huddle.id,
      { from: myActor, to: partner, rootId: root.id, artifactId: null, quote: '', body, depth: (this.depthOf.get(me.threadId) ?? 0) + 1 },
      [partner]
    );
    // A thread that started on a document comment answers on that comment, as the member.
    if (root.commentId) {
      this.d.comments.reply(huddle.threadId, root.commentId, body, myActor);
    }

    const messages = this.d.huddles.thread(root.id);
    if (messages.length >= this.options.threadLimit) {
      if (root.commentId) {
        this.d.comments.resolve(huddle.threadId, root.commentId, true);
      }

      const other = this.nameOf(memberActor(partner) as Actor);
      const last = messages
        .slice(-2)
        .map((m) => `${this.nameOf(m.from as Actor)}: ${m.body}`)
        .join('\n');
      this.send(
        huddle.id,
        {
          from: 'persona',
          to: huddle.threadId,
          rootId: null,
          artifactId: null,
          quote: '',
          body: `[Huddle] Thread ${root.id} between ${this.nameOf(root.from as Actor)} and ${other} is full. Last two messages:\n${last}`,
          depth: 0
        },
        [huddle.threadId]
      );
    }

    return row;
  }

  /** The member has finished its part (or is blocked), and says so to the facilitator. */
  done(threadId: string, note: string, status: 'done' | 'blocked' = 'done'): void {
    const me = this.requireMember(threadId);
    const huddle = this.d.huddles.get(me.huddleId)!;
    this.d.huddles.setMemberStatus(me.threadId, status, note);
    this.send(
      huddle.id,
      {
        from: memberActor(me.threadId),
        to: null,
        rootId: null,
        artifactId: null,
        quote: '',
        body: `${status === 'blocked' ? copy.system.huddle.blocked : copy.common.done}. ${note}`,
        depth: 0
      },
      [huddle.threadId]
    );
    if (huddle.status === 'running' && this.d.huddles.members(huddle.id).every((m) => m.status === 'done' || m.status === 'blocked')) {
      this.end(huddle.id, 'natural');
    } else {
      this.maybeAskSummary(huddle.id);
    }
  }

  /** The names of the members still in a huddle, for error messages. */
  private names(huddleId: string): string {
    return (
      this.d.huddles
        .members(huddleId)
        .map((m) => m.name)
        .join(', ') || 'none'
    );
  }

  // A run ended

  /**
   * A chat's run has ended. A member with unread messages is woken again; otherwise it goes idle unless it is finished. The oldest
   * queued member gets its turn, the budget is checked, and a facilitator whose summary is in ends the huddle.
   */
  onTurnEnd(threadId: string) {
    const suggested = this.suggestions.get(threadId);
    if (suggested) {
      this.suggestions.delete(threadId);
      this.d.runs.start(threadId, suggested.join('\n\n'));

      return;
    }

    // Questions that came in while an expert was answering a follow-up go in now, as one.
    const queued = this.consultWaiting.get(threadId);
    if (queued) {
      this.consultWaiting.delete(threadId);
      this.askConsulted(threadId, queued.join('\n\n'));

      return;
    }

    // The summary of a closed huddle is in: it is kept with the huddle. A summary that waited for this run to end is asked for now.
    const summarized = this.summarizing.get(threadId);
    if (summarized) {
      this.summarizing.delete(threadId);
      this.d.huddles.setSummary(summarized, (this.d.summaryOf?.(threadId) ?? '').trim());
    }

    const waiting = this.summaryWaiting.get(threadId);
    if (waiting) {
      this.summaryWaiting.delete(threadId);
      this.summarizing.set(threadId, waiting.huddleId);
      this.d.runs.start(threadId, waiting.text);

      return;
    }

    const m = this.member(threadId);
    if (m) {
      this.stopAwaiting(this.d.huddles.get(m.huddleId)?.threadId ?? '', m.threadId); // its run is over: no reply is coming
      const ending = this.d.huddles.get(m.huddleId)?.status === 'ending';
      const unfinished = m.status !== 'done' && m.status !== 'blocked' && m.status !== 'removed';
      if (ending) {
        // A member whose run ends while the huddle winds up is finished: it cannot go on, and what is waiting for it is dropped.
        this.d.huddles.takeInbox(threadId);
        this.d.claims?.releaseAll(memberActor(threadId));
        if (unfinished) {
          this.d.huddles.setMemberStatus(threadId, 'done', m.note || copy.system.huddle.stoppedAtEnd);
        }

        this.maybeAskSummary(m.huddleId);
      } else {
        if (!this.d.huddles.hasInbox(threadId)) {
          this.d.claims?.releaseAll(memberActor(threadId));
        }

        if (this.d.huddles.hasInbox(threadId)) {
          this.wake(threadId);
        } else if (unfinished) {
          this.d.huddles.setMemberStatus(threadId, 'idle');
        }
      }
    }

    const huddle = this.huddleOf(threadId);
    if (!huddle) {
      return;
    }

    // A free place goes to the member that has waited longest, also while the huddle is ending.
    if (huddle.status === 'running' || huddle.status === 'ending') {
      const queued = this.d.huddles
        .members(huddle.id)
        .filter((x) => x.status === 'queued')
        .sort((a, b) => a.createdAt - b.createdAt)[0];
      if (queued) {
        this.wake(queued.threadId);
      }
    }

    if (huddle.status === 'running') {
      this.checkBudget(huddle);
    }

    this.publish(huddle.id);
  }

  // Ending, stopping and resuming

  /** The huddle ends: members wrap up, and once they have all reported the huddle closes and the main chat summarizes it. */
  end(huddleId: string, how: 'natural' | 'user' | 'budget') {
    const huddle = this.d.huddles.get(huddleId);
    if (!huddle || huddle.status === 'ended' || huddle.status === 'ending') {
      return;
    }

    this.d.huddles.setStatus(huddleId, 'ending');
    this.stopped.delete(huddleId);
    if (how === 'budget') {
      this.budgetReached.add(huddleId);
    }

    // An expert nobody called has nothing to wrap up, and is not woken just for that.
    for (const m of this.d.huddles.members(huddleId).filter((x) => x.onCall && x.status === 'idle')) {
      this.d.huddles.takeInbox(m.threadId);
      this.d.huddles.setMemberStatus(m.threadId, 'done', copy.system.huddle.notNeeded);
    }

    const live = this.d.huddles.members(huddleId).filter((m) => m.status === 'running' || m.status === 'idle' || m.status === 'queued');
    for (const m of live) {
      this.send(huddleId, { from: 'persona', to: m.threadId, rootId: null, artifactId: null, quote: '', body: WRAP_UP, depth: 0 }, [m.threadId]);
    }

    this.clearTimer(huddleId);
    // Members wrap up a few at a time, so the wait grows with the number of rounds they need.
    const rounds = Math.max(1, Math.ceil(live.length / this.maxParallel()));
    this.timers.set(huddleId, setTimeout(() => this.forceWrapUp(huddleId), WRAP_UP_TIMEOUT_MS * rounds).unref());
    this.maybeAskSummary(huddleId);
    this.publish(huddleId);
  }

  /** Waiting for members is over: any still running is stopped, and the summary is asked for. */
  private forceWrapUp(huddleId: string) {
    for (const m of this.d.huddles.members(huddleId)) {
      if (m.status === 'running' && this.d.runs.isBusy(m.threadId)) {
        this.d.runs.stop(m.threadId);
      }

      if (m.status !== 'done' && m.status !== 'blocked' && m.status !== 'removed') {
        this.d.huddles.setMemberStatus(m.threadId, 'blocked', copy.system.huddle.unfinished);
      }
    }

    this.askSummary(huddleId);
  }

  /** Asks for the summary once no member is still working. */
  private maybeAskSummary(huddleId: string) {
    const huddle = this.d.huddles.get(huddleId);
    if (!huddle || huddle.status !== 'ending') {
      return;
    }

    const waiting = this.d.huddles.members(huddleId).some((m) => m.status === 'running' || m.status === 'idle' || m.status === 'queued');
    if (!waiting) {
      this.askSummary(huddleId);
    }
  }

  /**
   * Every member has reported: the huddle is closed, and only then is the main chat asked to summarize it, so the summary is an ordinary
   * reply in the chat after the huddle's end line, not a moderator message inside it. It is told what each expert reported.
   */
  private askSummary(huddleId: string) {
    const huddle = this.d.huddles.get(huddleId);
    if (!huddle || huddle.status !== 'ending') {
      return;
    }

    const reports = this.d.huddles.members(huddleId).map((m) => ({ name: m.name, status: m.status, note: m.note }));
    // What had reached the facilitator but was not read yet is handed over now: nothing wakes it once the huddle is closed.
    const unread = this.d.huddles.takeInbox(huddle.threadId).map((m) => formatMessage(m, (a) => this.nameOf(a)));
    this.finish(huddleId);
    const text = summaryRequest(reports, unread);
    if (this.d.runs.isBusy(huddle.threadId)) {
      return void this.summaryWaiting.set(huddle.threadId, { huddleId, text });
    }

    this.summarizing.set(huddle.threadId, huddleId);
    this.d.runs.start(huddle.threadId, text);
  }

  /**
   * Stops everything now: every member's run and the facilitator's, with no summary asked for, so a huddle that is eating tokens
   * stops at once. The huddle is recorded as ended and members that had not finished are marked blocked.
   */
  forceStop(huddleId: string) {
    const huddle = this.d.huddles.get(huddleId);
    if (!huddle || huddle.status === 'ended') {
      return;
    }

    this.stopAwaiting(huddle.threadId);
    this.clearTimer(huddleId);
    this.stopped.delete(huddleId);
    // Mark first, so a run that ends because of the stop is not woken or restarted by onTurnEnd.
    this.d.huddles.setStatus(huddleId, 'paused');
    for (const m of this.d.huddles.members(huddleId)) {
      this.d.huddles.takeInbox(m.threadId);
      if (m.status !== 'done' && m.status !== 'blocked' && m.status !== 'removed') {
        this.d.huddles.setMemberStatus(m.threadId, 'blocked', copy.system.huddle.stoppedByUser);
      }

      this.d.claims?.releaseAll(memberActor(m.threadId));
      if (this.d.runs.isBusy(m.threadId)) {
        this.d.runs.stop(m.threadId);
      }
    }

    this.d.huddles.takeInbox(huddle.threadId);
    if (this.d.runs.isBusy(huddle.threadId)) {
      this.d.runs.stop(huddle.threadId);
    }

    this.d.huddles.end(huddleId, '');
    this.d.emit?.(huddle.threadId, { type: 'huddle_marker', at: 'end', huddleId, ts: Date.now() });
    this.publish(huddleId);
  }

  /** The members have reported: the huddle is recorded as ended. Its summary is added when the main chat has written it. */
  private finish(huddleId: string) {
    const huddle = this.d.huddles.get(huddleId)!;
    this.stopAwaiting(huddle.threadId);
    this.clearTimer(huddleId);
    for (const m of this.d.huddles.members(huddleId)) {
      this.d.claims?.releaseAll(memberActor(m.threadId));
    }

    this.d.huddles.end(huddleId, '');
    this.d.emit?.(huddle.threadId, { type: 'huddle_marker', at: 'end', huddleId, ts: Date.now() });
    this.publish(huddleId);
  }

  private noteStopped(huddleId: string, memberThreadId: string) {
    const members = this.stopped.get(huddleId) ?? new Set<string>();
    this.stopped.set(huddleId, members.add(memberThreadId));
  }

  private clearTimer(huddleId: string) {
    const t = this.timers.get(huddleId);
    if (t) {
      clearTimeout(t);
    }

    this.timers.delete(huddleId);
  }

  /** Pauses the huddle: running members are stopped mid-task and no summary is written. */
  stopAll(huddleId: string) {
    const huddle = this.d.huddles.get(huddleId);
    if (!huddle || huddle.status === 'ended') {
      return;
    }

    this.stopAwaiting(huddle.threadId);
    this.clearTimer(huddleId);
    for (const m of this.d.huddles.members(huddleId)) {
      if (m.status !== 'running') {
        continue;
      }

      this.d.runs.stop(m.threadId);
      this.noteStopped(huddleId, m.threadId);
      this.d.huddles.setMemberStatus(m.threadId, 'idle');
    }

    this.d.huddles.setStatus(huddleId, 'paused');
    // The moderator is part of the pause: it stops too, and wakes again when the huddle resumes.
    if (this.d.runs.isBusy(huddle.threadId)) {
      this.d.runs.stop(huddle.threadId);
    }

    this.publish(huddleId);
  }

  /**
   * At start-up no run is alive, so a huddle the last session left running or ending is not running any more. It is paused, its working
   * members are marked stopped, and the user can resume it (they pick up where they stopped) or end it with a summary.
   */
  recover() {
    for (const h of this.d.huddles.unfinished()) {
      if (h.status !== 'running' && h.status !== 'ending') {
        continue;
      }

      for (const m of this.d.huddles.members(h.id)) {
        if (m.status !== 'running' && m.status !== 'queued') {
          continue;
        }

        this.d.huddles.setMemberStatus(m.threadId, 'idle');
        this.noteStopped(h.id, m.threadId);
      }

      this.d.huddles.setStatus(h.id, 'paused');
    }
  }

  /** Carries on after a pause: members that were stopped are told to continue where they stopped. */
  resume(huddleId: string) {
    const huddle = this.d.huddles.get(huddleId);
    if (!huddle || huddle.status !== 'paused') {
      return;
    }

    this.d.huddles.setStatus(huddleId, 'running');
    const stopped = this.stopped.get(huddleId) ?? [];
    this.stopped.delete(huddleId);
    for (const threadId of stopped) {
      const m = this.member(threadId);
      if (!m || m.status === 'removed') {
        continue;
      }

      this.send(
        huddleId,
        { from: 'persona', to: threadId, rootId: null, artifactId: null, quote: '', body: '[Huddle] Resumed. Continue where you stopped.', depth: 0 },
        [threadId]
      );
    }

    this.wakeFloor(huddleId);
    this.publish(huddleId);
  }

  /** The user lets a huddle that used its budget go on, with one more step of tokens. */
  keepGoing(huddleId: string) {
    if (this.d.huddles.get(huddleId)?.budgetTokens !== UNLIMITED_BUDGET) {
      this.d.huddles.addBudget(huddleId, BUDGET_STEP_TOKENS);
    }

    this.budgetReached.delete(huddleId);
    this.resume(huddleId);
  }

  /** A short line on who is in a chat's huddle, for the facilitator's reply. */
  members(threadId: string): string {
    const huddle = this.d.huddles.active(threadId);
    if (!huddle) {
      return '';
    }

    return `Members: ${this.names(huddle.id)}.`;
  }

  /** The user mentioned a member in a comment: the member hears it in the huddle and answers on that comment thread. */
  mentionInComment(threadId: string, name: string, commentId: number): void {
    const huddle = this.d.huddles.active(threadId);
    if (!huddle) {
      return;
    }

    const m = this.d.huddles.memberByName(huddle.id, name);
    if (!m) {
      return;
    }

    const c = this.d.comments.list(threadId).find((x) => x.id === commentId);
    if (!c) {
      throw new Error(`There is no comment #${commentId}.`);
    }

    const body = `[Huddle] The user mentioned you in comment thread #${commentId} on "${c.quote.slice(0, 200)}": ${c.body}\nAnswer with artifact_comment_reply id ${commentId}.`;
    this.send(huddle.id, { from: 'persona', to: m.threadId, rootId: null, artifactId: null, quote: '', body, depth: 0 }, [m.threadId]);
  }

  /** The facilitator ends its chat's huddle, after the members have wrapped up. */
  endFor(threadId: string) {
    const huddle = this.d.huddles.active(threadId);
    if (!huddle) {
      throw new Error('This chat has no huddle.');
    }

    // A huddle is not over because the facilitator has an answer of its own: every expert must have spoken or reported first.
    const spoke = new Set(this.d.huddles.floor(huddle.id).map((m) => m.from));
    const silent = this.d.huddles
      .members(huddle.id)
      .filter((m) => !m.onCall && m.status !== 'done' && m.status !== 'blocked' && !spoke.has(memberActor(m.threadId)));
    if (silent.length) {
      throw new Error(
        `The Huddle session cannot end yet: ${silent.map((m) => m.name).join(', ')} ${silent.length === 1 ? 'has' : 'have'} not weighed in. Do not answer the question yourself; wait for their [Huddle] messages, then end the huddle.`
      );
    }

    this.end(huddle.id, 'natural');
  }

  /** Removes a member: its run is stopped. Removing the last one ends the huddle. */
  remove(threadId: string, name: string) {
    const huddle = this.d.huddles.active(threadId);
    if (!huddle) {
      throw new Error('This chat has no huddle.');
    }

    const m = this.d.huddles.memberByName(huddle.id, name);
    if (!m) {
      throw new Error(`There is no member named "${name}".`);
    }

    if (this.d.runs.isBusy(m.threadId)) {
      this.d.runs.stop(m.threadId);
    }

    this.stopped.get(huddle.id)?.delete(m.threadId);
    this.d.huddles.setMemberStatus(m.threadId, 'removed');
    if (!this.d.huddles.members(huddle.id).length) {
      this.end(huddle.id, 'user');
    }

    this.publish(huddle.id);
  }

  /**
   * Asked before every model call of a huddle chat: whether the huddle has used its budget, so that call must not go ahead. The first
   * call to find it spent pauses the huddle (every member is stopped); a call that comes after, from a run that was mid-step, is refused
   * too. A huddle that is ending is let finish: its members are wrapping up.
   */
  overBudget(threadId: string): boolean {
    const huddle = this.huddleOf(threadId);
    if (!huddle) {
      return false;
    }

    if (huddle.status === 'paused') {
      return this.budgetReached.has(huddle.id);
    }

    if (huddle.status !== 'running') {
      return false;
    }

    const threads = [huddle.threadId, ...this.d.huddles.members(huddle.id).map((m) => m.threadId)];
    if (huddle.budgetTokens === UNLIMITED_BUDGET || this.d.usage(threads, huddle.startedAt) < huddle.budgetTokens) {
      return false;
    }

    this.checkBudget(huddle);

    return true;
  }

  /** Pauses the huddle when it has used its budget: members are stopped, and the user decides what happens next. */
  private checkBudget(huddle: HuddleRow) {
    const threads = [huddle.threadId, ...this.d.huddles.members(huddle.id).map((m) => m.threadId)];
    if (huddle.budgetTokens === UNLIMITED_BUDGET || this.d.usage(threads, huddle.startedAt) < huddle.budgetTokens) {
      return;
    }

    this.budgetReached.add(huddle.id);
    this.stopAll(huddle.id);
  }

  /** The facilitator gets its waiting messages when a paused huddle resumes. */
  private wakeFloor(huddleId: string) {
    const huddle = this.d.huddles.get(huddleId);
    if (huddle) {
      this.wake(huddle.threadId);
    }
  }
}
