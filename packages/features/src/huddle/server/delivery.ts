import { agentActor, agentIdOf, type Actor } from '@mempengy/shared/feature-api/shared';
import type { HuddleQuote } from '@mempengy/shared/features/huddle/common/events';
import { quotedText } from '@mempengy/shared/features/huddle/common/lines';
import { FIRST_TAKES_IN, formatMessage, MODERATOR_HINT } from './prompts';
import type { Draft, HuddleContext } from './runtime';
import type { HuddleEvent } from './state';
import type { HuddleRow, MessageRow } from './store';

export interface DeliveryOptions {
  quiet?: string[];
  beforeWaking?: () => void;
  /** What the user wrote, when this message carries it to a member. */
  asked?: string;
}

export interface DeliveryHooks {
  dispatch: (huddleId: string, event: HuddleEvent) => void;
  hasQuestionFor: (threadId: string) => boolean;
}

/** Delivery: storing a message, queuing it for recipients, waking who is free, and formatting inboxes. */
export class HuddleDelivery {
  /** The user's words carried by a message that still waits in an inbox, by its number. */
  private readonly askedBy = new Map<number, string>();

  constructor(
    private readonly ctx: HuddleContext,
    private readonly hooks: DeliveryHooks
  ) {}

  /** Stores a message, queues it for each recipient and wakes them. `quiet` recipients get it without being woken; `beforeWaking` adds what should reach a recipient in the same turn. */
  send(huddleId: string, draft: Draft, recipients: string[], { quiet = [], beforeWaking, asked }: DeliveryOptions = {}): MessageRow {
    const row = this.store(huddleId, draft, asked);
    const huddle = this.ctx.deps.huddles.get(huddleId)!;
    this.announce(huddle, row);
    if (draft.from === 'user') {
      for (const recipient of recipients) {
        if (this.ctx.member(recipient)) {
          this.ctx.answeringUser.add(recipient);
        }
      }
    }

    // Once the huddle is ending, what members say to each other goes nowhere (the user can still speak to a member): a message that woke its recipient would start
    // another turn, whose answer would wake the first again, and the wrap-up would never finish.
    const isClosedToMembers = huddle.status === 'ending' && draft.from !== 'persona' && draft.from !== 'user';
    const unique = [...new Set(isClosedToMembers ? recipients.filter((recipient) => recipient === huddle.threadId) : recipients)];
    for (const recipient of quiet) {
      if (!unique.includes(recipient)) {
        this.ctx.deps.huddles.queue(recipient, row.id);
      }
    } // read at its next run, without waking it

    for (const recipient of unique) {
      this.ctx.deps.huddles.queue(recipient, row.id);
      if (recipient !== huddle.threadId) {
        this.hooks.dispatch(huddleId, { type: 'messaged', threadId: recipient });
      }
    }

    beforeWaking?.();

    for (const recipient of unique) {
      this.wake(recipient, draft.from === 'user');
    }

    this.ctx.publish(huddleId);

    return row;
  }

  tellMember(huddleId: string, threadId: string, body: string) {
    this.send(huddleId, { from: 'persona', to: threadId, rootId: null, artifactId: null, quote: '', body, depth: 0 }, [threadId]);
  }

  /**
   * Tells the facilitator, once in a Huddle session, that every expert asked for a first take has posted, or has stopped without one.
   * An expert on call is not waited for. The stored message is what says it was told, so a restart does not tell it again.
   */
  announceFirstTakes(huddleId: string) {
    const huddle = this.ctx.deps.huddles.get(huddleId);
    if (huddle?.status !== 'running') {
      return;
    }

    const floor = this.ctx.deps.huddles.floor(huddleId);
    if (floor.some((message) => message.from === 'persona' && message.body === FIRST_TAKES_IN)) {
      return;
    }

    // A question to the user is not a first take.
    const asking = new Set(this.ctx.deps.huddles.questions.list(huddleId).map((question) => question.messageId));
    const posted = new Set(floor.filter((message) => !asking.has(message.id)).map((message) => message.from));
    const asked = this.ctx.deps.huddles.members(huddleId).filter((member) => !member.onCall);
    // When everyone has finished, the facilitator is told that instead.
    const isStillOut = asked.some((member) => !posted.has(agentActor(member.threadId)) && (member.status === 'running' || member.status === 'queued'));
    const isAllFinished = this.ctx.deps.huddles.members(huddleId).every((member) => member.status === 'done' || member.status === 'blocked');
    if (isStillOut || isAllFinished) {
      return;
    }

    this.send(huddleId, { from: 'persona', to: huddle.threadId, rootId: null, artifactId: null, quote: '', body: FIRST_TAKES_IN, depth: 0 }, [huddle.threadId]);
  }

  /**
   * Starts a recipient with its waiting messages, if it is free to run. Nothing happens while the huddle is paused or ended. While it
   * is ending, members still wake to finish and report, but the floor is not reopened.
   */
  wake(recipient: string, byUser = false) {
    const huddle = this.ctx.huddleOf(recipient);
    if (!huddle || !this.mayWake(huddle, recipient, byUser)) {
      return;
    }

    const member = this.ctx.member(recipient);
    if (member && (member.status === 'done' || member.status === 'blocked')) {
      this.ctx.finishedAs.set(recipient, member.status);
    }

    // The limit holds while the huddle winds up too: members asked to wrap up wait their turn like any other.
    if (member && this.ctx.runningMembers(huddle.id, recipient) >= this.ctx.maxParallel()) {
      this.ctx.deps.huddles.setMemberStatus(recipient, 'queued');

      return;
    }

    const msgs = this.takeMessages(recipient);
    if (!msgs.length) {
      return;
    }

    if (member?.onCall) {
      this.ctx.deps.huddles.setOnCall(recipient, false);
    }

    if (member) {
      this.ctx.deps.huddles.setMemberStatus(recipient, 'running');
    }

    this.ctx.depthOf.set(recipient, Math.max(0, ...msgs.map((message) => message.depth)));
    this.ctx.deps.runs.start(
      recipient,
      [...msgs.map((message) => formatMessage(message, (actor) => this.ctx.nameOf(actor), !!member)), ...(member ? [] : [MODERATOR_HINT])].join('\n\n')
    );
  }

  wakeOldestQueued(huddleId: string) {
    const oldest = this.ctx.deps.huddles
      .members(huddleId)
      .filter((member) => member.status === 'queued')
      .sort((left, right) => left.createdAt - right.createdAt)[0];
    if (oldest) {
      this.wake(oldest.threadId);
    }
  }

  /** The waiting messages of a chat, formatted, taken now. Its run takes them at the next step. */
  inboxFor(threadId: string): string[] {
    const status = this.ctx.huddleOf(threadId)?.status;
    if (status !== 'running' && status !== 'ending') {
      return [];
    } // paused or ended: the messages wait

    const msgs = this.takeMessages(threadId);
    if (msgs.length) {
      this.ctx.depthOf.set(threadId, Math.max(...msgs.map((message) => message.depth)));
    }

    const isMember = !!this.ctx.member(threadId);

    return [
      ...msgs.map((message) => formatMessage(message, (actor) => this.ctx.nameOf(actor), isMember)),
      ...(msgs.length && !isMember ? [MODERATOR_HINT] : [])
    ];
  }

  private store(huddleId: string, draft: Draft, asked?: string): MessageRow {
    const row = this.ctx.deps.huddles.post({ ...draft, huddleId });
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
    if (author && !this.hooks.hasQuestionFor(author)) {
      this.ctx.stopAwaiting(huddle.threadId, author);
    }

    const to = draft.to ? this.ctx.deps.huddles.member(draft.to)?.name : undefined;
    this.ctx.deps.emit?.(huddle.threadId, {
      type: 'huddle_post',
      from: draft.from as Actor,
      name: this.ctx.nameOf(draft.from as Actor),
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
    const asked = this.ctx.answering.get(memberThreadId);
    if (asked === undefined) {
      return undefined;
    }

    this.ctx.answering.delete(memberThreadId);
    const said = (this.ctx.deps.transcriptOf?.(chatId) ?? []).flatMap((item) => (item.kind === 'user' ? [item.text] : []));
    const userIndex = said.lastIndexOf(asked);

    return userIndex >= 0 ? userIndex : undefined;
  }

  /** A recipient takes its waiting messages. The latest of the user's among them is what it answers next. */
  private takeMessages(recipient: string): MessageRow[] {
    const messages = this.ctx.deps.huddles.takeInbox(recipient);
    for (const message of messages) {
      const asked = this.askedBy.get(message.id);
      if (asked !== undefined) {
        this.ctx.answering.set(recipient, asked);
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

    const answered = this.ctx.deps.huddles
      .thread(rootId)
      .filter((message) => message.id < id && message.from === agentActor(to))
      .at(-1);

    return answered && { messageId: answered.id, name: this.ctx.nameOf(answered.from as Actor), text: quotedText(answered.body) };
  }

  /** Whether the state of the huddle and of the member lets a message start a run. */
  private mayWake(huddle: HuddleRow, recipient: string, byUser: boolean): boolean {
    if (huddle.status !== 'running' && huddle.status !== 'ending') {
      return false;
    }

    if (this.ctx.deps.runs.isBusy(recipient)) {
      return false;
    } // its run takes the inbox at the next step

    const member = this.ctx.member(recipient);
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
}
