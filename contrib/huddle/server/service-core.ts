import { agentIdOf, type Actor } from '../../../src/shared/actor';
import { PRESET_HATS, THREAD_MESSAGE_LIMIT, type Hat } from '../common/hats';
import { DEFAULT_PARALLEL_AGENTS } from '../../../src/shared/parallel-agents';
import type { ArtifactStore } from '../../../src/main/artifacts';
import type { AgentEvent } from '../../../src/shared/events';
import type { HuddleEvent } from '../common/events';
import type { ThreadItem } from '../../../src/shared/ipc';
import type { HuddleInfo } from '../common/types';
import type { CommentStore } from '../../../src/main/comments';
import type { ThreadStore } from '../../../src/main/db';
import type { ClaimStore } from '../../../src/main/claims';
import type { HuddleLimitDeps } from './limits';
import { MemberActivity } from './activity';
import type { ChatHatStore } from './hat-store';
import { Consultations, type Question } from './consultations';
import { recentChatForExpert, recentChatForFacilitator } from './context';
import { huddleInfo } from './info';
import { commentRequest, consultRequest, facilitatorCatchUpNote } from './prompts';
import { newRuntime, type HuddleRuntime, type HuddleState } from './state';
import type { HuddleRow, HuddleStore, MemberRow, NewMessage } from './store';
import { copy } from '../../../src/themes/active';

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
  comments: Pick<CommentStore, 'add' | 'reply' | 'resolve' | 'list'>;
  runs: HuddleRunner;
  /** Tokens spent by these chats since a time. */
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

/** What every part of the huddle service shares: its state, who is who, and what the window is told. */
export class HuddleCore {
  /** The depth of the message that last woke each chat: a message it sends next is one deeper. */
  protected depthOf = new Map<string, number>();

  /** Members whose latest message came from the user: what they post next is their answer to the user, not something for the facilitator to act on. */
  protected answeringUser = new Set<string>();

  /** The user's words carried by a message that still waits in an inbox, by its number. */
  protected askedBy = new Map<number, string>();

  /** The user's words a member was handed and has not answered yet, by member thread: its next post quotes them. */
  protected answering = new Map<string, string>();

  /** What a member that had reported was before a message woke it again: it is that again when the run ends. */
  protected finishedAs = new Map<string, 'done' | 'blocked'>();

  /** The experts the user asked in each chat that have not replied yet (member thread ids, in the order asked). */
  protected replying = new Map<string, Set<string>>();

  /** What each huddle that has not ended is in the middle of, beyond what is stored. */
  private runtimes = new Map<string, HuddleRuntime>();

  /** The summary the main chat has been asked for, by chat, until its run ends and the summary is recorded. */
  protected summarizing = new Map<string, string>();

  /** A summary request for a chat that was busy when its huddle closed: it is sent when that run ends. */
  protected summaryWaiting = new Map<string, { huddleId: string; text: string }>();

  /** Wrap-up timers, one per huddle that is ending. */
  protected timers = new Map<string, ReturnType<typeof setTimeout>>();

  /** What each member is doing now. */
  private activity: MemberActivity;

  protected consultations: Consultations;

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
    this.consultations = new Consultations({
      huddles: d.huddles,
      threads: d.threads,
      runs: d.runs,
      recordUser: (...said) => this.d.recordUser?.(...said),
      hatById: (id, chatId) => this.hatById(id, chatId),
      recentChat: (chatId, member) => this.recentChatFor(chatId, member),
      ask: (memberThreadId, question) => this.askConsulted(memberThreadId, question),
      awaitReply: (chatId, memberThreadIds) => this.awaitReply(chatId, memberThreadIds)
    });
  }

  /** The state of a huddle now: what is stored, with what only this run of the app knows. */
  protected stateOf(huddle: HuddleRow): HuddleState {
    return {
      ...(this.runtimes.get(huddle.id) ?? newRuntime()),
      status: huddle.status,
      members: this.d.huddles.members(huddle.id).map(({ threadId, status, onCall }) => ({ threadId, status, isOnCall: onCall }))
    };
  }

  protected keepRuntime(huddleId: string, { status, isBudgetReached, stopped, waiting }: HuddleState) {
    if (status === 'ended') {
      this.runtimes.delete(huddleId);
    } else {
      this.runtimes.set(huddleId, { isBudgetReached, stopped, waiting });
    }
  }

  private askConsulted(memberThreadId: string, { text, recentChat, commentId, asked }: Question) {
    this.answeringUser.add(memberThreadId);
    if (asked) {
      this.answering.set(memberThreadId, asked);
    }

    this.depthOf.set(memberThreadId, 0);
    const request =
      commentId === undefined
        ? consultRequest(this.nameOf('user'), text, recentChat || undefined)
        : commentRequest({ userName: this.nameOf('user'), personaName: this.nameOf('persona'), commentId, body: text });
    this.d.runs.start(memberThreadId, request);
  }

  /** Recent visible chat turns this member missed since it last spoke in `chatId`. */
  protected recentChatFor(chatId: string, member: MemberRow, activeHuddleId?: string): string {
    const items = this.d.transcriptOf?.(chatId);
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
    if (this.d.huddles.active(chatId)) {
      return null;
    }

    const items = this.d.transcriptOf?.(chatId);
    if (!items?.length) {
      return null;
    }

    const recent = recentChatForFacilitator(items, { user: this.nameOf('user'), persona: this.nameOf('persona') });

    return recent ? facilitatorCatchUpNote(this.nameOf('user'), recent) : null;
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

    return this.d.huddles.member(agentIdOf(actor) ?? '')?.name ?? copy.system.huddle.member;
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
    return this.consultations.focusOf(threadId);
  }

  clearFocus(threadId: string) {
    this.consultations.clearFocus(threadId);
  }

  private infoOf(huddleId: string): HuddleInfo | null {
    return huddleInfo(
      {
        huddles: this.d.huddles,
        artifacts: this.d.artifacts,
        claims: this.d.claims,
        usage: this.d.usage,
        hatOf: this.d.hatOf,
        nameOf: (actor) => this.nameOf(actor),
        doing: (id) => this.activity.get(id),
        budgetReached: (id) => !!this.runtimes.get(id)?.isBudgetReached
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

  /** Drops everything held in memory for a chat. */
  protected dropMemoryOf(threadId: string) {
    this.depthOf.delete(threadId);
    this.answeringUser.delete(threadId);
    this.answering.delete(threadId);
    this.finishedAs.delete(threadId);
    this.replying.delete(threadId);
    this.summarizing.delete(threadId);
    this.summaryWaiting.delete(threadId);
    this.activity.forget(threadId);
    this.consultations.forget(threadId);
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
