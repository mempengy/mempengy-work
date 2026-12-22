import { memberIdOf, type Actor } from '../../shared/actor';
import { DEFAULT_PARALLEL_AGENTS, PRESET_HATS, THREAD_MESSAGE_LIMIT, type Hat } from '../../shared/huddle/hats';
import type { ArtifactStore } from '../artifacts';
import type { AgentEvent } from '../../shared/events';
import type { HuddleInfo } from '../../shared/ipc';
import type { CommentStore } from '../comments';
import type { ThreadStore } from '../db';
import type { ClaimStore } from '../claims';
import { MemberActivity } from './activity';
import type { ChatHatStore } from './hat-store';
import { huddleInfo } from './info';
import type { HuddleRow, HuddleStore, MemberRow, NewMessage } from './store';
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

export type Draft = Omit<NewMessage, 'huddleId'>;

/** What every part of the huddle service shares: its state, who is who, and what the window is told. */
export class HuddleCore {
  /** The depth of the message that last woke each chat: a message it sends next is one deeper. */
  protected depthOf = new Map<string, number>();

  /** Members whose latest message came from the user: what they post next is their answer to the user, not something for the facilitator to act on. */
  protected answeringUser = new Set<string>();

  /** Follow-up questions to an expert that was still answering, in order, until its run ends. */
  protected consultWaiting = new Map<string, string[]>();

  /** The experts the user asked in each chat that have not replied yet (member thread ids, in the order asked). */
  private replying = new Map<string, Set<string>>();

  /** Suggestions for a Huddle session from a consulted expert, for a facilitator that was busy, until its run ends. */
  protected suggestions = new Map<string, string[]>();

  /** For each paused huddle, the members whose runs the pause stopped, so a resume can tell them to go on. */
  protected stopped = new Map<string, Set<string>>();

  /** Huddles that used up their budget, until the user keeps going. */
  readonly budgetReached = new Set<string>();

  /** The summary the main chat has been asked for, by chat, until its run ends and the summary is recorded. */
  protected summarizing = new Map<string, string>();

  /** A summary request for a chat that was busy when its huddle closed: it is sent when that run ends. */
  protected summaryWaiting = new Map<string, { huddleId: string; text: string }>();

  /** Wrap-up timers, one per huddle that is ending. */
  protected timers = new Map<string, ReturnType<typeof setTimeout>>();

  /** What each member is doing now. */
  private activity: MemberActivity;

  constructor(
    // oxlint-disable-next-line id-length -- the huddle service tests read this field as `d`
    protected d: HuddleServiceDeps,
    /** The experiment switches. The defaults are the product's behaviour; the evals change them one at a time. */
    protected options: HuddleOptions = DEFAULT_HUDDLE_OPTIONS
  ) {
    this.activity = new MemberActivity({
      huddles: d.huddles,
      artifacts: d.artifacts,
      emit: d.emit,
      nameOf: (actor) => this.nameOf(actor),
      publish: (id) => this.publish(id)
    });
  }

  // Who is who

  protected member(threadId: string): MemberRow | undefined {
    return this.d.huddles.member(threadId);
  }

  /** The member's own record, or an error the model can act on. */
  protected requireMember(threadId: string): MemberRow {
    const member = this.member(threadId);
    if (!member || member.status === 'removed') {
      throw new Error('Only a member of Huddle can do this. This chat has no Huddle session.');
    }

    return member;
  }

  /** The huddle a chat works in: a member's huddle, or the chat's own active one for the facilitator. */
  protected huddleOf(threadId: string): HuddleRow | undefined {
    const member = this.member(threadId);
    if (member) {
      return this.d.huddles.get(member.huddleId);
    }

    return this.d.huddles.active(threadId);
  }

  /** What messages to agents call someone. A user who gave no name is "The user": "You", as the window says it, would mean the agent itself. */
  protected nameOf(actor: Actor): string {
    if (actor === 'user') {
      return this.d.userName?.().trim() || copy.system.huddle.theUser;
    }

    if (actor === 'persona') {
      return this.d.personaName();
    }

    return this.d.huddles.member(memberIdOf(actor) ?? '')?.name ?? copy.system.huddle.member;
  }

  /** The huddle as the window shows it, to the chat it works in. Nothing is shown once it has ended. */
  publish(huddleId: string) {
    const huddle = this.d.huddles.get(huddleId);
    if (!huddle) {
      return;
    }

    this.d.emit?.(huddle.threadId, { type: 'huddle_state', huddle: this.infoOf(huddleId) });
  }

  /** The chat's running (or ending or paused) huddle, as the window shows it. */
  // oxlint-disable-next-line id-denylist -- public method name used by other modules
  info(threadId: string): HuddleInfo | null {
    const huddle = this.d.huddles.active(threadId);

    return huddle ? this.infoOf(huddle.id) : null;
  }

  /** Member thread id to name, for every member the chat has had, so the window can label old messages. */
  memberNames(threadId: string): Record<string, string> {
    return Object.fromEntries(this.d.huddles.allMembers(threadId).map((member) => [member.threadId, member.name]));
  }

  /** Members that were not asked for a first take and have not been called yet. */
  onCallNames(threadId: string): string[] {
    const huddle = this.d.huddles.active(threadId);

    return huddle
      ? this.d.huddles
          .members(huddle.id)
          .filter((member) => member.onCall)
          .map((member) => member.name)
      : [];
  }

  /** The user asked these experts something: each is "replying" until its first message or the end of its run. */
  protected awaitReply(chatId: string, memberThreadIds: string[]) {
    const set = this.replying.get(chatId) ?? new Set<string>();
    for (const id of memberThreadIds) {
      set.delete(id); // asked again: it goes to the end
      set.add(id);
    }

    this.replying.set(chatId, set);
    this.publishReplying(chatId);
  }

  protected stopAwaiting(chatId: string, memberThreadId?: string) {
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
    return [...(this.replying.get(chatId) ?? [])].map((id) => this.d.huddles.member(id)?.name).filter((name): name is string => !!name);
  }

  private publishReplying(chatId: string) {
    this.d.emit?.(chatId, { type: 'huddle_replying', names: this.replyingNames(chatId) });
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
  protected seat(threadId: string, hatId: string): MemberRow | undefined {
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
    const thread = this.d.threads.create(parent.workspace, parent.model, {
      title: hat.name,
      projectId: parent.projectId,
      parentId: threadId,
      workspaceId: parent.workspaceId,
      mode: 'work',
      permission: parent.permission
    });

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
    const member = this.member(threadId);
    if (member) {
      this.activity.onEvent(member, ev);
    }
  }

  protected maxParallel(): number {
    return Math.max(1, this.d.maxParallelAgents?.() ?? DEFAULT_PARALLEL_AGENTS);
  }

  /** Members running now, not counting `except`: the one being woken does not take its own place. */
  protected runningMembers(huddleId: string, except?: string): number {
    return this.d.huddles.members(huddleId).filter((member) => member.status === 'running' && member.threadId !== except).length;
  }

  protected hatById(id: string, threadId?: string): Hat {
    const hat = this.d.hatOf?.(id, threadId) ?? PRESET_HATS.find((hat) => hat.id === id);
    if (!hat) {
      const hatched = threadId ? (this.d.chatHats?.list(threadId) ?? []).map((hat) => hat.id) : [];
      throw new Error(`There is no expert "${id}". Use one of: ${[...PRESET_HATS.map((hat) => hat.id), ...hatched].join(', ')}.`);
    }

    return hat;
  }

  /** The names of the members still in a huddle, for error messages. */
  protected names(huddleId: string): string {
    return (
      this.d.huddles
        .members(huddleId)
        .map((member) => member.name)
        .join(', ') || 'none'
    );
  }

  protected clearTimer(huddleId: string) {
    const timer = this.timers.get(huddleId);
    if (timer) {
      clearTimeout(timer);
    }

    this.timers.delete(huddleId);
  }

  /** A short line on who is in a chat's huddle, for the facilitator's reply. */
  members(threadId: string): string {
    const huddle = this.d.huddles.active(threadId);
    if (!huddle) {
      return '';
    }

    return `Members: ${this.names(huddle.id)}.`;
  }
}
