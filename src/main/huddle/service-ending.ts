import { memberActor } from '../../shared/actor';
import { BUDGET_STEP_TOKENS, UNLIMITED_BUDGET, WRAP_UP_TIMEOUT_MS } from '../../shared/huddle/hats';
import { formatMessage, summaryRequest, WRAP_UP } from './prompts';
import { copy } from '../../themes/active';
import { HuddleBus } from './service-bus';

/** Ending, pausing and resuming a huddle, and the summary the main chat writes after it. */
export class HuddleEnding extends HuddleBus {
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
    for (const member of this.d.huddles.members(huddleId).filter((member) => member.onCall && member.status === 'idle')) {
      this.d.huddles.takeInbox(member.threadId);
      this.d.huddles.setMemberStatus(member.threadId, 'done', copy.system.huddle.notNeeded);
    }

    const live = this.d.huddles.members(huddleId).filter((member) => member.status === 'running' || member.status === 'idle' || member.status === 'queued');
    for (const member of live) {
      this.send(huddleId, { from: 'persona', to: member.threadId, rootId: null, artifactId: null, quote: '', body: WRAP_UP, depth: 0 }, [member.threadId]);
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
    for (const member of this.d.huddles.members(huddleId)) {
      if (member.status === 'running' && this.d.runs.isBusy(member.threadId)) {
        this.d.runs.stop(member.threadId);
      }

      if (member.status !== 'done' && member.status !== 'blocked' && member.status !== 'removed') {
        this.d.huddles.setMemberStatus(member.threadId, 'blocked', copy.system.huddle.unfinished);
      }
    }

    this.askSummary(huddleId);
  }

  /** Asks for the summary once no member is still working. */
  protected maybeAskSummary(huddleId: string) {
    const huddle = this.d.huddles.get(huddleId);
    if (!huddle || huddle.status !== 'ending') {
      return;
    }

    const waiting = this.d.huddles.members(huddleId).some((member) => member.status === 'running' || member.status === 'idle' || member.status === 'queued');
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

    const reports = this.d.huddles.members(huddleId).map((member) => ({ name: member.name, status: member.status, note: member.note }));
    // What had reached the facilitator but was not read yet is handed over now: nothing wakes it once the huddle is closed.
    const unread = this.d.huddles.takeInbox(huddle.threadId).map((message) => formatMessage(message, (actor) => this.nameOf(actor)));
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
    for (const member of this.d.huddles.members(huddleId)) {
      this.d.huddles.takeInbox(member.threadId);
      if (member.status !== 'done' && member.status !== 'blocked' && member.status !== 'removed') {
        this.d.huddles.setMemberStatus(member.threadId, 'blocked', copy.system.huddle.stoppedByUser);
      }

      this.d.claims?.releaseAll(memberActor(member.threadId));
      if (this.d.runs.isBusy(member.threadId)) {
        this.d.runs.stop(member.threadId);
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
    for (const member of this.d.huddles.members(huddleId)) {
      this.d.claims?.releaseAll(memberActor(member.threadId));
    }

    this.d.huddles.end(huddleId, '');
    this.d.emit?.(huddle.threadId, { type: 'huddle_marker', at: 'end', huddleId, ts: Date.now() });
    this.publish(huddleId);
  }

  /**
   * At start-up no run is alive, so a huddle the last session left running or ending is not running any more. It is paused, its working
   * members are marked stopped, and the user can resume it (they pick up where they stopped) or end it with a summary.
   */
  recover() {
    for (const huddle of this.d.huddles.unfinished()) {
      if (huddle.status !== 'running' && huddle.status !== 'ending') {
        continue;
      }

      for (const member of this.d.huddles.members(huddle.id)) {
        if (member.status !== 'running' && member.status !== 'queued') {
          continue;
        }

        this.d.huddles.setMemberStatus(member.threadId, 'idle');
        this.noteStopped(huddle.id, member.threadId);
      }

      this.d.huddles.setStatus(huddle.id, 'paused');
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
      const member = this.member(threadId);
      if (!member || member.status === 'removed') {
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

  /** The facilitator ends its chat's huddle, after the members have wrapped up. */
  endFor(threadId: string) {
    const huddle = this.d.huddles.active(threadId);
    if (!huddle) {
      throw new Error('This chat has no huddle.');
    }

    // A huddle is not over because the facilitator has an answer of its own: every expert must have spoken or reported first.
    const spoke = new Set(this.d.huddles.floor(huddle.id).map((message) => message.from));
    const silent = this.d.huddles
      .members(huddle.id)
      .filter((member) => !member.onCall && member.status !== 'done' && member.status !== 'blocked' && !spoke.has(memberActor(member.threadId)));
    if (silent.length) {
      throw new Error(
        `The Huddle session cannot end yet: ${silent.map((member) => member.name).join(', ')} ${silent.length === 1 ? 'has' : 'have'} not weighed in. Do not answer the question yourself; wait for their [Huddle] messages, then end the huddle.`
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

    const member = this.d.huddles.memberByName(huddle.id, name);
    if (!member) {
      throw new Error(`There is no member named "${name}".`);
    }

    if (this.d.runs.isBusy(member.threadId)) {
      this.d.runs.stop(member.threadId);
    }

    this.stopped.get(huddle.id)?.delete(member.threadId);
    this.d.huddles.setMemberStatus(member.threadId, 'removed');
    if (!this.d.huddles.members(huddle.id).length) {
      this.end(huddle.id, 'user');
    }

    this.publish(huddle.id);
  }
}
