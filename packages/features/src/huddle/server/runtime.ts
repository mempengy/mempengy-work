import { agentActor, agentIdOf, DEFAULT_PARALLEL_AGENTS, type Actor, type ThreadItem } from '@mempengy/shared/feature-api/shared';
import { PRESET_HATS, THREAD_MESSAGE_LIMIT, type Hat } from '@mempengy/shared/features/huddle/common/hats';
import type { ArtifactStore, ClaimStore, CommentData, ThreadStore } from '@mempengy/feature-api/main';
import type { HuddleEvent } from '@mempengy/shared/features/huddle/common/events';
import type { HuddleInfo } from '@mempengy/shared/features/huddle/common/types';
import { huddleCopy } from '@mempengy/shared/features/huddle/copy';
import { MemberActivity } from './activity';
import { recentChatForExpert, recentChatForFacilitator } from './context';
import type { ChatHatStore } from './hat-store';
import { huddleInfo } from './info';
import type { HuddleLimitDeps } from './limits';
import { PendingWork } from './pending';
import { facilitatorCatchUpNote } from './prompts';
import { newRuntime, type HuddleRuntime, type HuddleState } from './state';
import type { HuddleRow, HuddleStore, MemberRow, NewMessage } from './store';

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

export interface HuddleServiceDeps extends HuddleLimitDeps {
  huddles: HuddleStore;
  threads: Pick<ThreadStore, 'create' | 'get'> & Partial<Pick<ThreadStore, 'setMode'>>;
  artifacts: Pick<ArtifactStore, 'list'> & Partial<Pick<ArtifactStore, 'get'>>;
  comments: Pick<CommentData, 'add' | 'reply' | 'resolve' | 'list'>;
  runs: HuddleRunner;
  usage: (threadIds: string[], since: number) => number;
  personaName: () => string;
  /** The nickname the user gave in their profile; empty when there is none. */
  userName?: () => string;
  /** The facilitator's latest answer: the summary, once a huddle is asked to end. */
  summaryOf?: (threadId: string) => string;
  /** Claims a member holds are dropped when its run ends and when the huddle ends. */
  claims?: Pick<ClaimStore, 'releaseAll' | 'list' | 'renew' | 'take' | 'releaseIn' | 'line'>;
  /** Finds an expert by id: a preset, one hatched in the chat, or one the user made. */
  hatOf?: (id: string, chatId?: string) => Hat | undefined;
  /** The experts hatched for each chat, and the settings that govern hatching; read at each call, so a change applies at once. */
  chatHats?: Pick<ChatHatStore, 'list' | 'create'>;
  hatchEnabled?: () => boolean;
  /** Shows the user's own message in the chat, without sending it to the facilitator. */
  recordUser?: (threadId: string, text: string, replyTo?: string, focusHatId?: string) => void;
  /** Reads a chat's saved transcript so experts and the facilitator can catch up on missed exchanges. */
  transcriptOf?: (threadId: string) => ThreadItem[];
  /** Tells the window: the huddle's state (to the chat) and a member's messages (saved in the chat). */
  emit?: (threadId: string, ev: HuddleEvent) => void;
}

export type Draft = Omit<NewMessage, 'huddleId'>;

/** Shared runtime state and read/publish primitives composed by every huddle collaborator. */
export class HuddleContext {
  /** The depth of the message that last woke each chat: a message it sends next is one deeper. */
  readonly depthOf = new Map<string, number>();

  /** Members whose latest message came from the user: what they post next is their answer to the user, not something for the facilitator to act on. */
  readonly answeringUser = new Set<string>();

  /** The user's words a member was handed and has not answered yet, by member thread: its next post quotes them. */
  readonly answering = new Map<string, string>();

  /** What a member that had reported was before a message woke it again: it is that again when the run ends. */
  readonly finishedAs = new Map<string, 'done' | 'blocked'>();

  /** The experts the user asked in each chat that have not replied yet (member thread ids, in the order asked). */
  readonly replying = new Map<string, Set<string>>();

  /** What each huddle that has not ended is in the middle of, beyond what is stored. */
  private readonly runtimes = new Map<string, HuddleRuntime>();

  /** The summary the main chat has been asked for, by chat, until its run ends and the summary is recorded. */
  readonly summarizing = new Map<string, string>();

  /** A summary request for a chat that was busy when its huddle closed: it is sent when that run ends. */
  readonly summaryWaiting = new Map<string, { huddleId: string; text: string }>();

  /** Wrap-up timers, one per huddle that is ending. */
  readonly timers = new Map<string, ReturnType<typeof setTimeout>>();

  /** Claims and holders as last read, shared with what the window is shown. Dropped when the huddle ends or the chat goes. */
  readonly claimsCache = new Map<string, HuddleInfo['claims']>();
  readonly holdersCache = new Map<string, Actor[]>();

  /** Work nothing waits for: claims being let go, comments being passed on, an expert being seated. */
  readonly background = new PendingWork();

  /** What each member is doing now. */
  readonly activity: MemberActivity;

  constructor(
    readonly deps: HuddleServiceDeps,
    readonly options: HuddleOptions = DEFAULT_HUDDLE_OPTIONS
  ) {
    this.activity = new MemberActivity({
      huddles: deps.huddles,
      artifacts: deps.artifacts,
      emit: deps.emit,
      nameOf: (actor) => this.nameOf(actor),
      publish: (id) => this.publish(id)
    });
  }

  /** The state of a huddle now: what is stored, with what only this run of the app knows. */
  stateOf(huddle: HuddleRow): HuddleState {
    return {
      ...(this.runtimes.get(huddle.id) ?? newRuntime()),
      status: huddle.status,
      members: this.deps.huddles.members(huddle.id).map(({ threadId, status, onCall }) => ({ threadId, status, isOnCall: onCall }))
    };
  }

  keepRuntime(huddleId: string, { status, isBudgetReached, stopped, waiting }: HuddleState) {
    if (status === 'ended') {
      this.runtimes.delete(huddleId);
    } else {
      this.runtimes.set(huddleId, { isBudgetReached, stopped, waiting });
    }
  }

  /** Recent visible chat turns this member missed since it last spoke in `chatId`. */
  recentChatFor(chatId: string, member: MemberRow, activeHuddleId?: string): string {
    const items = this.deps.transcriptOf?.(chatId);
    if (!items?.length) {
      return '';
    }

    return recentChatForExpert(
      items,
      { memberThreadId: member.threadId, memberName: member.name, activeHuddleId, blindRound: this.options.blindRound },
      { user: this.nameOf('user'), persona: this.nameOf('persona') }
    );
  }

  /** Catch-up note for the facilitator when the user returns to the main chat after consulting experts. */
  facilitatorCatchUp(chatId: string): string | null {
    if (this.deps.huddles.active(chatId)) {
      return null;
    }

    const items = this.deps.transcriptOf?.(chatId);
    if (!items?.length) {
      return null;
    }

    const recent = recentChatForFacilitator(items, { user: this.nameOf('user'), persona: this.nameOf('persona') });

    return recent ? facilitatorCatchUpNote(this.nameOf('user'), recent) : null;
  }

  member(threadId: string): MemberRow | undefined {
    return this.deps.huddles.member(threadId);
  }

  /** The member's own record, or an error the model can act on. */
  requireMember(threadId: string): MemberRow {
    const member = this.member(threadId);
    if (!member || member.status === 'removed') {
      throw new Error('Only a member of Huddle can do this. This chat has no Huddle session.');
    }

    return member;
  }

  /** The huddle a chat works in: a member's huddle, or the chat's own active one for the facilitator. */
  huddleOf(threadId: string): HuddleRow | undefined {
    const member = this.member(threadId);
    if (member) {
      return this.deps.huddles.get(member.huddleId);
    }

    return this.deps.huddles.active(threadId);
  }

  /** What messages to agents call someone. A user who gave no name is "The user": "You", as the window says it, would mean the agent itself. */
  nameOf(actor: Actor): string {
    if (actor === 'user') {
      return this.deps.userName?.().trim() || huddleCopy.errors.theUser;
    }

    if (actor === 'persona') {
      return this.deps.personaName();
    }

    return this.deps.huddles.member(agentIdOf(actor) ?? '')?.name ?? huddleCopy.errors.member;
  }

  /** The huddle as the window shows it, to the chat it works in. Nothing is shown once it has ended. */
  publish(huddleId: string) {
    const huddle = this.deps.huddles.get(huddleId);
    if (!huddle) {
      return;
    }

    this.deps.emit?.(huddle.threadId, { type: 'huddle_state', huddle: this.infoOf(huddleId) });
  }

  /** The chat's running (or ending or paused) huddle, as the window shows it. */
  // oxlint-disable-next-line id-denylist -- public method name used by other modules
  info(threadId: string): HuddleInfo | null {
    const huddle = this.deps.huddles.active(threadId);

    return huddle ? this.infoOf(huddle.id) : null;
  }

  private infoOf(huddleId: string): HuddleInfo | null {
    return huddleInfo(
      {
        huddles: this.deps.huddles,
        artifacts: this.deps.artifacts,
        claims: this.deps.claims,
        usage: this.deps.usage,
        hatOf: this.deps.hatOf,
        nameOf: (actor) => this.nameOf(actor),
        doing: (id) => this.activity.get(id),
        budgetReached: (id) => !!this.runtimes.get(id)?.isBudgetReached,
        claimsCache: this.claimsCache,
        holdersCache: this.holdersCache
      },
      huddleId
    );
  }

  /** The user asked these experts something: each is "replying" until its first message or the end of its run. */
  awaitReply(chatId: string, memberThreadIds: string[]) {
    const set = this.replying.get(chatId) ?? new Set<string>();
    for (const id of memberThreadIds) {
      set.delete(id); // asked again: it goes to the end
      set.add(id);
    }

    this.replying.set(chatId, set);
    this.publishReplying(chatId);
  }

  stopAwaiting(chatId: string, memberThreadId?: string) {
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
    return [...(this.replying.get(chatId) ?? [])].map((id) => this.deps.huddles.member(id)?.name).filter((name): name is string => !!name);
  }

  private publishReplying(chatId: string) {
    this.deps.emit?.(chatId, { type: 'huddle_replying', names: this.replyingNames(chatId) });
  }

  maxParallel(): number {
    return Math.max(1, this.deps.maxParallelAgents?.() ?? DEFAULT_PARALLEL_AGENTS);
  }

  /** Members running now, not counting `except`: the one being woken does not take its own place. */
  runningMembers(huddleId: string, except?: string): number {
    return this.deps.huddles.members(huddleId).filter((member) => member.status === 'running' && member.threadId !== except).length;
  }

  hatById(id: string, threadId?: string): Hat {
    const hat = this.deps.hatOf?.(id, threadId) ?? PRESET_HATS.find((hat) => hat.id === id);
    if (!hat) {
      const hatched = threadId ? (this.deps.chatHats?.list(threadId) ?? []).map((hat) => hat.id) : [];
      throw new Error(`There is no expert "${id}". Use one of: ${[...PRESET_HATS.map((hat) => hat.id), ...hatched].join(', ')}.`);
    }

    return hat;
  }

  /** The names of the members still in a huddle, for error messages. */
  names(huddleId: string): string {
    return (
      this.deps.huddles
        .members(huddleId)
        .map((member) => member.name)
        .join(', ') || 'none'
    );
  }

  clearTimer(huddleId: string) {
    const timer = this.timers.get(huddleId);
    if (timer) {
      clearTimeout(timer);
    }

    this.timers.delete(huddleId);
  }

  /** Drops what was read about a huddle's claims, once nothing shows it. */
  dropCachedClaims(huddleId: string, chatId: string) {
    this.claimsCache.delete(chatId);
    for (const member of this.deps.huddles.everyMember(huddleId)) {
      this.holdersCache.delete(agentActor(member.threadId));
    }
  }

  /** Drops everything held in memory for a chat (excluding consultations, handled by the service). */
  dropMemoryOf(threadId: string) {
    for (const huddle of this.deps.huddles.ofThread(threadId)) {
      this.dropCachedClaims(huddle.id, threadId);
    }

    // Its members' chats go with it.
    for (const id of [threadId, ...this.deps.huddles.allMembers(threadId).map((member) => member.threadId)]) {
      this.depthOf.delete(id);
      this.answeringUser.delete(id);
      this.answering.delete(id);
      this.finishedAs.delete(id);
      this.replying.delete(id);
      this.summarizing.delete(id);
      this.summaryWaiting.delete(id);
      this.activity.forget(id);
    }
  }

  /** Whether closing would cut off this huddle. One another server runs is not this one's to wait for, unless a run of it started here. */
  isAtWork({ id, threadId, status }: HuddleRow, elsewhere: ReadonlySet<string>): boolean {
    if (status !== 'running' && status !== 'ending') {
      return false;
    }

    return !elsewhere.has(id) || [threadId, ...this.deps.huddles.members(id).map((member) => member.threadId)].some((chat) => this.deps.runs.isBusy(chat));
  }
}
