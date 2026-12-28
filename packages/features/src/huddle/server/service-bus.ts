import { agentActor, agentIdOf, type Actor } from '@mempengy/shared/feature-api/shared';
import type { HuddleQuote } from '@mempengy/shared/features/huddle/common/events';
import { quotedText } from '@mempengy/shared/features/huddle/common/lines';
import { formatMessage, MODERATOR_HINT, type AskedQuestion, type Decision } from './prompts';
import type { HuddleEvent } from './state';
import type { HuddleRow, MessageRow } from './store';
import { HuddleCore } from './service-core';
import { type Draft } from './service-core';

interface Delivery {
  quiet?: string[];
  beforeWaking?: () => void;
  /** What the user wrote, when this message carries it to a member. */
  asked?: string;
}

/** Delivery: storing a message, waking who it is for, and stopping them when the budget is spent. */
export abstract class HuddleBus extends HuddleCore {
  /** Tells a huddle that something happened to it, and does what follows from that. */
  protected abstract dispatch(huddleId: string, event: HuddleEvent): void;

  /** What the user has been asked in a huddle and has not answered. */
  openQuestions(huddleId: string): AskedQuestion[] {
    return this.d.huddles.questions.open(huddleId).map(({ id, askedBy, question }) => ({ id, name: this.nameOf(askedBy), question }));
  }

  /** What the user has decided in a huddle, or has left to the experts. */
  decisions(huddleId: string): Decision[] {
    return this.d.huddles.questions
      .list(huddleId)
      .filter(({ status }) => status === 'answered' || status === 'skipped')
      .map(({ question, answer }) => ({ question, answer }));
  }

  /** Drops what was read about a huddle's claims, once nothing shows it. */
  protected dropCachedClaims(huddleId: string, chatId: string) {
    this.claimsCache.delete(chatId);
    for (const member of this.d.huddles.everyMember(huddleId)) {
      this.holdersCache.delete(agentActor(member.threadId));
    }
  }

  /**
   * Whether something is under way that closing would cut off: a huddle working or winding up (its timer with it), an expert answering,
   * a summary still to come, or work nothing waits for. `elsewhere` are huddles another server is running.
   */
  isBusy(elsewhere: ReadonlySet<string> = new Set()): boolean {
    return (
      this.d.huddles.unfinished().some((huddle) => this.isAtWork(huddle, elsewhere)) ||
      this.timers.size > 0 ||
      this.replying.size > 0 ||
      this.summarizing.size > 0 ||
      this.summaryWaiting.size > 0 ||
      this.consultations.hasWaiting() ||
      this.background.isBusy()
    );
  }

  /** Whether closing would cut off this huddle. One another server runs is not this one's to wait for, unless a run of it started here. */
  private isAtWork({ id, threadId, status }: HuddleRow, elsewhere: ReadonlySet<string>): boolean {
    if (status !== 'running' && status !== 'ending') {
      return false;
    }

    return !elsewhere.has(id) || [threadId, ...this.d.huddles.members(id).map((member) => member.threadId)].some((chat) => this.d.runs.isBusy(chat));
  }

  /** Stops every timer and waits for what is under way. */
  async settle() {
    for (const huddleId of [...this.timers.keys()]) {
      this.clearTimer(huddleId);
    }

    await this.background.settle();
  }

  /** Drops everything held in memory for a chat. */
  protected dropMemoryOf(threadId: string) {
    for (const huddle of this.d.huddles.ofThread(threadId)) {
      this.dropCachedClaims(huddle.id, threadId);
    }

    // Its members' chats go with it.
    for (const id of [threadId, ...this.d.huddles.allMembers(threadId).map((member) => member.threadId)]) {
      this.depthOf.delete(id);
      this.answeringUser.delete(id);
      this.answering.delete(id);
      this.finishedAs.delete(id);
      this.replying.delete(id);
      this.summarizing.delete(id);
      this.summaryWaiting.delete(id);
      this.activity.forget(id);
      this.consultations.forget(id);
    }
  }

  // Delivery

  /** Stores a message, queues it for each recipient and wakes them. `quiet` recipients get it without being woken; `beforeWaking` adds what should reach a recipient in the same turn. */
  protected send(huddleId: string, draft: Draft, recipients: string[], { quiet = [], beforeWaking, asked }: Delivery = {}): MessageRow {
    const row = this.store(huddleId, draft, asked);
    const huddle = this.d.huddles.get(huddleId)!;
    this.announce(huddle, row);
    if (draft.from === 'user') {
      for (const recipient of recipients) {
        if (this.member(recipient)) {
          this.answeringUser.add(recipient);
        }
      }
    }

    // Once the huddle is ending, what members say to each other goes nowhere (the user can still speak to a member): a message that woke its recipient would start
    // another turn, whose answer would wake the first again, and the wrap-up would never finish.
    const isClosedToMembers = huddle.status === 'ending' && draft.from !== 'persona' && draft.from !== 'user';
    const unique = [...new Set(isClosedToMembers ? recipients.filter((recipient) => recipient === huddle.threadId) : recipients)];
    for (const recipient of quiet) {
      if (!unique.includes(recipient)) {
        this.d.huddles.queue(recipient, row.id);
      }
    } // read at its next run, without waking it

    for (const recipient of unique) {
      this.d.huddles.queue(recipient, row.id);
      if (recipient !== huddle.threadId) {
        this.dispatch(huddleId, { type: 'messaged', threadId: recipient });
      }
    }

    beforeWaking?.();

    for (const recipient of unique) {
      this.wake(recipient, draft.from === 'user');
    }

    this.publish(huddleId);

    return row;
  }

  private store(huddleId: string, draft: Draft, asked?: string): MessageRow {
    const row = this.d.huddles.post({ ...draft, huddleId });
    if (asked) {
      this.askedBy.set(row.id, asked);
    }

    return row;
  }

  /**
   * A member's message is shown in the chat as a huddle message. The facilitator's own lines are shown as they are, and the user's
   * is already in the chat as their own bubble.
   */
  private announce(huddle: HuddleRow, draft: MessageRow) {
    if (draft.from === 'persona' || draft.from === 'user') {
      return;
    }

    // Its first reply to the user ends the wait, unless the user already asked it something else that is waiting its turn.
    const author = agentIdOf(draft.from as Actor);
    if (author && !this.consultations.hasQuestionFor(author)) {
      this.stopAwaiting(huddle.threadId, author);
    }

    const to = draft.to ? this.d.huddles.member(draft.to)?.name : undefined;
    this.d.emit?.(huddle.threadId, {
      type: 'huddle_post',
      from: draft.from as Actor,
      name: this.nameOf(draft.from as Actor),
      text: draft.body,
      mentions: to ? [to] : [],
      messageId: draft.id,
      quote: this.quoteFor(draft),
      answers: author && draft.to === null ? this.takeAnswered(huddle.threadId, author) : undefined
    });
  }

  /**
   * Which of the user's messages a member's post answers, as its place among the chat's user messages. None when it was handed
   * none, or the message is not in the chat yet because it waits for the facilitator to be free.
   */
  private takeAnswered(chatId: string, memberThreadId: string): number | undefined {
    const asked = this.answering.get(memberThreadId);
    if (asked === undefined) {
      return undefined;
    }

    this.answering.delete(memberThreadId);
    const said = (this.d.transcriptOf?.(chatId) ?? []).flatMap((item) => (item.kind === 'user' ? [item.text] : []));
    const userIndex = said.lastIndexOf(asked);

    return userIndex >= 0 ? userIndex : undefined;
  }

  /** A recipient takes its waiting messages. The latest of the user's among them is what it answers next. */
  private takeMessages(recipient: string): MessageRow[] {
    const messages = this.d.huddles.takeInbox(recipient);
    for (const message of messages) {
      const asked = this.askedBy.get(message.id);
      if (asked !== undefined) {
        this.answering.set(recipient, asked);
        this.askedBy.delete(message.id);
      }
    }

    return messages;
  }

  /** What a reply in a member thread answers: the latest message there from the member it is sent to. */
  private quoteFor({ id, rootId, to }: MessageRow): HuddleQuote | undefined {
    if (rootId === null || !to) {
      return undefined;
    }

    const answered = this.d.huddles
      .thread(rootId)
      .filter((message) => message.id < id && message.from === agentActor(to))
      .at(-1);

    return answered && { messageId: answered.id, name: this.nameOf(answered.from as Actor), text: quotedText(answered.body) };
  }

  /** Whether the state of the huddle and of the member lets a message start a run. */
  private mayWake(huddle: HuddleRow, recipient: string, byUser: boolean): boolean {
    if (huddle.status !== 'running' && huddle.status !== 'ending') {
      return false;
    }

    if (this.d.runs.isBusy(recipient)) {
      return false;
    } // its run takes the inbox at the next step

    const member = this.member(recipient);
    if (huddle.status === 'ending') {
      // The facilitator is not woken while members wrap up: it summarizes once the huddle is closed. A member that reported or was stopped does not start again.
      if (recipient === huddle.threadId) {
        return false;
      }

      if (!byUser && member && (member.status === 'done' || member.status === 'blocked')) {
        return false;
      }
    }

    return member?.status !== 'removed';
  }

  /**
   * Starts a recipient with its waiting messages, if it is free to run. Nothing happens while the huddle is paused or ended. While it
   * is ending, members still wake to finish and report, but the floor is not reopened.
   */
  protected wake(recipient: string, byUser = false) {
    const huddle = this.huddleOf(recipient);
    if (!huddle || !this.mayWake(huddle, recipient, byUser)) {
      return;
    }

    const member = this.member(recipient);
    if (member && (member.status === 'done' || member.status === 'blocked')) {
      this.finishedAs.set(recipient, member.status);
    }

    // The limit holds while the huddle winds up too: members asked to wrap up wait their turn like any other.
    if (member && this.runningMembers(huddle.id, recipient) >= this.maxParallel()) {
      this.d.huddles.setMemberStatus(recipient, 'queued');

      return;
    }

    const msgs = this.takeMessages(recipient);
    if (!msgs.length) {
      return;
    }

    if (member?.onCall) {
      this.d.huddles.setOnCall(recipient, false);
    }

    if (member) {
      this.d.huddles.setMemberStatus(recipient, 'running');
    }

    this.depthOf.set(recipient, Math.max(0, ...msgs.map((message) => message.depth)));
    this.d.runs.start(
      recipient,
      [...msgs.map((message) => formatMessage(message, (actor) => this.nameOf(actor), !!member)), ...(member ? [] : [MODERATOR_HINT])].join('\n\n')
    );
  }

  /** The waiting messages of a chat, formatted, taken now. Its run takes them at the next step. */
  inboxFor(threadId: string): string[] {
    const status = this.huddleOf(threadId)?.status;
    if (status !== 'running' && status !== 'ending') {
      return [];
    } // paused or ended: the messages wait

    const msgs = this.takeMessages(threadId);
    if (msgs.length) {
      this.depthOf.set(threadId, Math.max(...msgs.map((message) => message.depth)));
    }

    const isMember = !!this.member(threadId);

    return [...msgs.map((message) => formatMessage(message, (actor) => this.nameOf(actor), isMember)), ...(msgs.length && !isMember ? [MODERATOR_HINT] : [])];
  }
}
