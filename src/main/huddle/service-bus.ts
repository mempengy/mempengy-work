import { memberIdOf, type Actor } from '../../shared/actor';
import { UNLIMITED_BUDGET } from '../../shared/huddle/hats';
import { formatMessage, MODERATOR_HINT } from './prompts';
import type { HuddleRow, MessageRow } from './store';
import { HuddleCore } from './service-core';
import { type Draft } from './service-core';

/** Delivery: storing a message, waking who it is for, and stopping them when the budget is spent. */
export class HuddleBus extends HuddleCore {
  // Delivery

  /** Stores a message, queues it for each recipient and wakes them. */
  protected send(huddleId: string, draft: Draft, recipients: string[], quiet: string[] = []): MessageRow {
    const row = this.d.huddles.post({ ...draft, huddleId });
    const huddle = this.d.huddles.get(huddleId)!;
    this.announce(huddle, draft);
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
    }

    for (const recipient of unique) {
      this.wake(recipient, draft.from === 'user');
    }

    this.publish(huddleId);

    return row;
  }

  /**
   * A member's message is shown in the chat as a huddle message. The facilitator's own lines are shown as they are, and the user's
   * is already in the chat as their own bubble.
   */
  private announce(huddle: HuddleRow, draft: Draft) {
    if (draft.from === 'persona' || draft.from === 'user') {
      return;
    }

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
    // The limit holds while the huddle winds up too: members asked to wrap up wait their turn like any other.
    if (member && this.runningMembers(huddle.id, recipient) >= this.maxParallel()) {
      this.d.huddles.setMemberStatus(recipient, 'queued');

      return;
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

    this.depthOf.set(recipient, Math.max(0, ...msgs.map((message) => message.depth)));
    this.d.runs.start(
      recipient,
      [...msgs.map((message) => formatMessage(message, (actor) => this.nameOf(actor))), ...(member ? [] : [MODERATOR_HINT])].join('\n\n')
    );
  }

  /** The waiting messages of a chat, formatted, taken now. Its run takes them at the next step. */
  inboxFor(threadId: string): string[] {
    const status = this.huddleOf(threadId)?.status;
    if (status !== 'running' && status !== 'ending') {
      return [];
    } // paused or ended: the messages wait

    const msgs = this.d.huddles.takeInbox(threadId);
    if (msgs.length) {
      this.depthOf.set(threadId, Math.max(...msgs.map((message) => message.depth)));
    }

    return [
      ...msgs.map((message) => formatMessage(message, (actor) => this.nameOf(actor))),
      ...(msgs.length && !this.member(threadId) ? [MODERATOR_HINT] : [])
    ];
  }

  protected noteStopped(huddleId: string, memberThreadId: string) {
    const members = this.stopped.get(huddleId) ?? new Set<string>();
    this.stopped.set(huddleId, members.add(memberThreadId));
  }

  /** Pauses the huddle: running members are stopped mid-task and no summary is written. */
  stopAll(huddleId: string) {
    const huddle = this.d.huddles.get(huddleId);
    if (!huddle || huddle.status === 'ended') {
      return;
    }

    this.stopAwaiting(huddle.threadId);
    this.clearTimer(huddleId);
    for (const member of this.d.huddles.members(huddleId)) {
      if (member.status !== 'running') {
        continue;
      }

      this.d.runs.stop(member.threadId);
      this.noteStopped(huddleId, member.threadId);
      this.d.huddles.setMemberStatus(member.threadId, 'idle');
    }

    this.d.huddles.setStatus(huddleId, 'paused');
    // The moderator is part of the pause: it stops too, and wakes again when the huddle resumes.
    if (this.d.runs.isBusy(huddle.threadId)) {
      this.d.runs.stop(huddle.threadId);
    }

    this.publish(huddleId);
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

    const threads = [huddle.threadId, ...this.d.huddles.members(huddle.id).map((member) => member.threadId)];
    if (huddle.budgetTokens === UNLIMITED_BUDGET || this.d.usage(threads, huddle.startedAt) < huddle.budgetTokens) {
      return false;
    }

    this.checkBudget(huddle);

    return true;
  }

  /** Pauses the huddle when it has used its budget: members are stopped, and the user decides what happens next. */
  protected checkBudget(huddle: HuddleRow) {
    const threads = [huddle.threadId, ...this.d.huddles.members(huddle.id).map((member) => member.threadId)];
    if (huddle.budgetTokens === UNLIMITED_BUDGET || this.d.usage(threads, huddle.startedAt) < huddle.budgetTokens) {
      return;
    }

    this.budgetReached.add(huddle.id);
    this.stopAll(huddle.id);
  }

  /** The facilitator gets its waiting messages when a paused huddle resumes. */
  protected wakeFloor(huddleId: string) {
    const huddle = this.d.huddles.get(huddleId);
    if (huddle) {
      this.wake(huddle.threadId);
    }
  }
}
