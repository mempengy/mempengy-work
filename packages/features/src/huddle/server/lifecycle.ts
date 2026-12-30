import { agentActor, agentIdOf, type Actor } from '@mempengy/shared/feature-api/shared';
import { SILENT_MARKER, type Wait } from '@mempengy/feature-api/main';
import { BUDGET_STEP_TOKENS, UNLIMITED_BUDGET, WRAP_UP_TIMEOUT_MS } from '@mempengy/shared/features/huddle/common/hats';
import { huddleCopy } from '@mempengy/shared/features/huddle/copy';
import type { HuddleDelivery } from './delivery';
import { formatMessage, RESUMED, summaryRequest, waitingForUser, WRAP_UP } from './prompts';
import type { HuddleQuestions } from './questions';
import type { HuddleContext } from './runtime';
import { transition, type HuddleEffect, type HuddleEvent, type StatusReason } from './state';
import type { HuddleRow } from './store';

/** What a member's status says when the member did not report it itself. */
const noteFor = (reason: StatusReason | undefined): string | undefined => {
  if (!reason) {
    return undefined;
  }

  const notes = { notNeeded: huddleCopy.errors.notNeeded, unfinished: huddleCopy.errors.unfinished, stoppedByUser: huddleCopy.errors.stoppedByUser };

  return notes[reason];
};

type EffectOf<Type extends HuddleEffect['type']> = Extract<HuddleEffect, { type: Type }>;

/** Ending, pausing, resuming, budget enforcement, claim lines, and the summary the main chat writes after a huddle. */
export class HuddleLifecycle {
  /** How each effect of a transition is carried out. */
  private readonly carryOut: { [Type in HuddleEffect['type']]: (huddle: HuddleRow, effect: EffectOf<Type>) => void } = {
    setMember: (_, { threadId, status, reason }) => {
      this.ctx.deps.huddles.setMemberStatus(threadId, status, noteFor(reason));
      if (status === 'removed') {
        this.letGo(threadId);
      }
    },
    stopRun: (_, { threadId }) => this.ctx.deps.runs.stop(threadId),
    stopFacilitator: ({ threadId }) => {
      if (this.ctx.deps.runs.isBusy(threadId)) {
        this.ctx.deps.runs.stop(threadId);
      }
    },
    dropInbox: (_, { threadId }) => void this.ctx.deps.huddles.takeInbox(threadId),
    askToWrapUp: ({ id }, { threadId }) => this.delivery.tellMember(id, threadId, WRAP_UP),
    askToContinue: ({ id }, { threadId }) => this.delivery.tellMember(id, threadId, RESUMED),
    wake: (_, { threadId }) => this.delivery.wake(threadId),
    wakeFacilitator: ({ threadId }) => this.delivery.wake(threadId),
    startTimer: ({ id }, { members }) => {
      // Members wrap up a few at a time, so the wait grows with the number of rounds they need.
      const rounds = Math.max(1, Math.ceil(members / this.ctx.maxParallel()));
      this.ctx.timers.set(id, setTimeout(() => this.dispatch(id, { type: 'timeUp' }), WRAP_UP_TIMEOUT_MS * rounds).unref());
    },
    clearTimer: ({ id }) => this.ctx.clearTimer(id),
    close: (huddle) => this.close(huddle),
    askSummary: (huddle) => this.askSummary(huddle)
  };

  constructor(
    private readonly ctx: HuddleContext,
    private readonly delivery: HuddleDelivery,
    private readonly questions: HuddleQuestions
  ) {
    if (this.ctx.deps.claims) {
      this.ctx.deps.claims.line.keeper = {
        canWait: (actor) => this.ctx.deps.huddles.get(this.ctx.member(agentIdOf(actor) ?? '')?.huddleId ?? '')?.status === 'running',
        granted: (wait, isGone) => this.tellGranted(wait, isGone)
      };
    }
  }

  /**
   * Tells a huddle that something happened to it. The new state is stored before anything is done about it: stopping a run can end it at
   * once, and what that sets off must already see a huddle that is paused or over.
   */
  dispatch(huddleId: string, event: HuddleEvent) {
    const huddle = this.ctx.deps.huddles.get(huddleId);
    if (!huddle) {
      return;
    }

    const { state, effects } = transition(this.ctx.stateOf(huddle), event);
    this.ctx.keepRuntime(huddleId, state);
    if (state.status !== huddle.status) {
      this.storeStatus(huddle, state.status);
    }

    for (const effect of effects) {
      (this.carryOut[effect.type] as (huddle: HuddleRow, effect: HuddleEffect) => void)(huddle, effect);
    }

    if (effects.length || state.status !== huddle.status) {
      this.ctx.publish(huddleId);
    }
  }

  /** A member leaves every line and drops what it holds. */
  letGo(threadId: string) {
    this.leaveLine(threadId);
    this.releaseClaimsOf(threadId);
  }

  /** The huddle ends: members wrap up, and once they have all reported the huddle closes and the main chat summarizes it. */
  end(huddleId: string) {
    this.dispatch(huddleId, { type: 'end' });
  }

  /** Pauses the huddle: running members are stopped mid-task and no summary is written. */
  stopAll(huddleId: string) {
    this.dispatch(huddleId, { type: 'pause' });
  }

  /** Carries on after a pause: members that were stopped are told to continue where they stopped. */
  resume(huddleId: string) {
    this.dispatch(huddleId, { type: 'resume' });
  }

  /**
   * Stops everything now: every member's run and the facilitator's, with no summary asked for, so a huddle that is eating tokens
   * stops at once. The huddle is recorded as ended and members that had not finished are marked blocked.
   */
  forceStop(huddleId: string) {
    this.dispatch(huddleId, { type: 'forceStop' });
  }

  /**
   * At start-up no run is alive, so a huddle the last session left is not running any more. It is paused, and the user can resume it (its
   * members pick up where they stopped) or end it with a summary. Those in `elsewhere` are being run by another server, and are left alone.
   */
  recover(elsewhere: ReadonlySet<string> = new Set()) {
    for (const huddle of this.ctx.deps.huddles.unfinished().filter((unfinished) => !elsewhere.has(unfinished.id))) {
      this.dispatch(huddle.id, { type: 'restarted' });
      this.clearLine(huddle.id);
    }
  }

  /** The user lets a huddle that used its budget go on, with one more step of tokens. */
  keepGoing(huddleId: string) {
    const huddle = this.ctx.deps.huddles.get(huddleId);
    if (huddle && huddle.budgetTokens !== UNLIMITED_BUDGET) {
      // From what is used, if that is past the budget, so the step is never spent before it starts.
      this.ctx.deps.huddles.setBudget(huddleId, Math.max(huddle.budgetTokens, this.spent(huddle)) + BUDGET_STEP_TOKENS);
    }

    this.resume(huddleId);
  }

  /** The user lets this huddle go on with no budget at all. The one set in Settings stays as it is. */
  removeLimit(huddleId: string) {
    this.ctx.deps.huddles.setBudget(huddleId, UNLIMITED_BUDGET);
    this.resume(huddleId);
  }

  /**
   * Asked before every model call of a huddle chat: whether the huddle has used its budget, so that call must not go ahead. The first
   * call to find it spent pauses the huddle (every member is stopped); a call that comes after, from a run that was mid-step, is refused
   * too. A huddle that is ending is let finish: its members are wrapping up.
   */
  overBudget(threadId: string): boolean {
    const huddle = this.ctx.huddleOf(threadId);
    if (huddle?.status === 'paused') {
      return this.ctx.stateOf(huddle).isBudgetReached;
    }

    return huddle?.status === 'running' && this.checkBudget(huddle);
  }

  /** Pauses the huddle when it has used its budget, and the user decides what happens next. True when it did. */
  checkBudget(huddle: HuddleRow): boolean {
    if (huddle.budgetTokens === UNLIMITED_BUDGET || this.spent(huddle) < huddle.budgetTokens) {
      return false;
    }

    this.dispatch(huddle.id, { type: 'pause', isOverBudget: true });

    return true;
  }

  /** The user takes a lock from a member of this chat's huddle. */
  releaseClaim(chatId: string, { artifactId, part, actor, blockId }: { artifactId: number; part: string; actor: Actor; blockId?: string }) {
    const huddle = this.ctx.deps.huddles.active(chatId);
    if (huddle) {
      if (this.ctx.deps.claims) {
        void this.ctx.background.track(this.ctx.deps.claims.take(artifactId, part, actor, blockId));
      }

      this.ctx.publish(huddle.id);
    }
  }

  /** A member that waits for an answer is part way through: what it holds stays its own until it runs again. */
  releaseUnlessWaiting(threadId: string) {
    const actor = agentActor(threadId);
    if (!this.ctx.deps.claims) {
      return;
    }

    const release = this.ctx.deps.claims.line.holdersAhead(actor).then(async (holders) => {
      this.ctx.holdersCache.set(actor, holders);
      if (this.isWaiting(threadId)) {
        await this.ctx.deps.claims?.renew(actor);
      } else {
        await this.ctx.deps.claims?.line.leave(null, actor);
        await this.ctx.deps.claims?.releaseAll(actor);
      }
    });
    void this.ctx.background.track(release);
  }

  /** Whether an answer is still to come to this member: from the user, or from a colleague that can still give it. */
  isWaiting(threadId: string, seen = new Set<string>()): boolean {
    const member = this.ctx.deps.huddles.member(threadId);
    const huddle = member && this.ctx.deps.huddles.get(member.huddleId);
    if (!member || !huddle || huddle.status === 'ended' || member.status === 'removed' || member.status === 'done') {
      return false;
    }

    const actor = agentActor(threadId);
    if (this.ctx.deps.huddles.questions.open(huddle.id).some((question) => question.askedBy === actor)) {
      return true;
    }

    // Two that wait only for each other are not waiting for anything that will come.
    seen.add(threadId);

    // In line, it waits for whoever holds the part, while that one can still let go.
    if (this.ctx.deps.claims?.line) {
      void this.ctx.deps.claims.line.holdersAhead(actor).then((list) => this.ctx.holdersCache.set(actor, list));
    }

    const isInLine = (this.ctx.holdersCache.get(actor) ?? []).some((holder) => {
      const other = agentIdOf(holder);

      return !other || (!seen.has(other) && this.mayStillAnswer(other, seen));
    });

    return isInLine || this.ctx.deps.huddles.unansweredAsks(huddle.id, actor).some((other) => !seen.has(other) && this.mayStillAnswer(other, seen));
  }

  /** The facilitator ends its chat's huddle, after the members have wrapped up. */
  endFor(threadId: string) {
    const huddle = this.ctx.deps.huddles.active(threadId);
    if (!huddle) {
      throw new Error('This chat has no huddle.');
    }

    // A huddle is not over because the facilitator has an answer of its own: every expert must have spoken or reported first.
    const spoke = new Set(this.ctx.deps.huddles.floor(huddle.id).map((message) => message.from));
    const silent = this.ctx.deps.huddles
      .members(huddle.id)
      .filter((member) => !member.onCall && member.status !== 'done' && member.status !== 'blocked' && !spoke.has(agentActor(member.threadId)));
    if (silent.length) {
      throw new Error(
        `The Huddle session cannot end yet: ${silent.map((member) => member.name).join(', ')} ${silent.length === 1 ? 'has' : 'have'} not weighed in. This is not news for the user: do not mention it, do not answer the question yourself, and end your turn now with ${SILENT_MARKER}. Their [Huddle] messages wake you; call the huddle_end tool again once they have all weighed in.`
      );
    }

    const inLine = this.ctx.deps.huddles
      .members(huddle.id)
      .filter((member) => (this.ctx.holdersCache.get(agentActor(member.threadId))?.length ?? 0) > 0 && this.isWaiting(member.threadId));
    if (inLine.length) {
      throw new Error(
        `The Huddle session cannot end yet: ${inLine.map((member) => member.name).join(', ')} still waits for a part another is editing. End your turn now with ${SILENT_MARKER}.`
      );
    }

    // Ending over an open question would settle it without the user. They can still end the huddle themselves.
    const openQuestions = this.questions.openQuestions(huddle.id);
    if (openQuestions.length) {
      throw new Error(waitingForUser(openQuestions));
    }

    this.end(huddle.id);
  }

  /** Removes a member: its open question is withdrawn, its run is stopped, and removing the last one ends the huddle. */
  remove(threadId: string, name: string) {
    const huddle = this.ctx.deps.huddles.active(threadId);
    if (!huddle) {
      throw new Error('This chat has no huddle.');
    }

    const member = this.ctx.deps.huddles.memberByName(huddle.id, name);
    if (!member) {
      throw new Error(`There is no member named "${name}".`);
    }

    const asked = this.questions.withdrawFor(huddle.id, member);
    // Said first: removing the last one ends the huddle, and that line comes after.
    this.ctx.deps.emit?.(threadId, { type: 'huddle_roster', change: 'left', name: member.name });
    this.dispatch(huddle.id, { type: 'removed', threadId: member.threadId });
    if (asked) {
      this.questions.announceWithdrawal(huddle.id, threadId, member.name, asked);
    }
  }

  private storeStatus({ id, threadId }: HuddleRow, status: HuddleRow['status']) {
    // Nobody waits for the user once the huddle winds up: the report lists what they did not answer.
    if (status === 'ending' || status === 'ended') {
      this.ctx.deps.huddles.questions.close(id, 'unanswered');
    }

    if (status === 'ended') {
      this.ctx.deps.huddles.end(id, ''); // the summary is added when the main chat has written it
    } else {
      this.ctx.deps.huddles.setStatus(id, status);
    }

    if (status === 'ended' || status === 'paused') {
      this.ctx.stopAwaiting(threadId);
    }
  }

  private leaveLine(threadId: string) {
    if (this.ctx.deps.claims) {
      void this.ctx.background.track(this.ctx.deps.claims.line.leave(null, agentActor(threadId)));
    }
  }

  private releaseClaimsOf(threadId: string) {
    if (this.ctx.deps.claims) {
      void this.ctx.background.track(this.ctx.deps.claims.releaseAll(agentActor(threadId)));
    }
  }

  private close({ id, threadId }: HuddleRow) {
    // The line is emptied first, so that letting go gives nothing to anyone.
    for (const member of this.ctx.deps.huddles.members(id)) {
      this.leaveLine(member.threadId);
    }

    for (const member of this.ctx.deps.huddles.members(id)) {
      this.releaseClaimsOf(member.threadId);
    }

    this.ctx.dropCachedClaims(id, threadId);
    this.ctx.deps.emit?.(threadId, { type: 'huddle_marker', at: 'end', huddleId: id, ts: Date.now() });
  }

  /**
   * The huddle is closed before the main chat is asked to summarize it, so the summary is an ordinary reply in the chat after the
   * huddle's end line, not a moderator message inside it. It is told what each expert reported.
   */
  private askSummary({ id, threadId }: HuddleRow) {
    const reports = this.ctx.deps.huddles.members(id).map(({ name, status, note, assumptions }) => ({ name, status, note, assumptions }));
    const unanswered = this.ctx.deps.huddles.questions
      .list(id)
      .filter(({ status }) => status === 'unanswered')
      .map((question) => ({ id: question.id, name: this.ctx.nameOf(question.askedBy), question: question.question }));
    // What had reached the facilitator but was not read yet is handed over now: nothing wakes it once the huddle is closed.
    const unread = this.ctx.deps.huddles.takeInbox(threadId).map((message) => formatMessage(message, (actor) => this.ctx.nameOf(actor)));
    const text = summaryRequest(reports, unread, { decisions: this.questions.decisions(id), unanswered });
    if (this.ctx.deps.runs.isBusy(threadId)) {
      return void this.ctx.summaryWaiting.set(threadId, { huddleId: id, text });
    }

    this.ctx.summarizing.set(threadId, id);
    this.ctx.deps.runs.start(threadId, text);
  }

  /** A lock left by the last run only times out, which would move no line: those in one are told to claim again. */
  private clearLine(huddleId: string) {
    const clear = async () => {
      for (const { threadId } of this.ctx.deps.huddles.members(huddleId)) {
        const actor = agentActor(threadId);
        const [wait] = (await this.ctx.deps.claims?.line.waitsOf(actor)) ?? [];
        if (wait) {
          await this.ctx.deps.claims?.line.leave(null, actor);
          this.delivery.tellMember(
            huddleId,
            threadId,
            `[Huddle] The app restarted, so you are no longer in line for ${wait.part} of #${wait.artifactId}. Claim it again if you still need it.`
          );
        }
      }
    };

    void this.ctx.background.track(clear());
  }

  /** What the huddle has used of its budget: the facilitator and every member. */
  private spent(huddle: HuddleRow): number {
    const threads = [huddle.threadId, ...this.ctx.deps.huddles.members(huddle.id).map((member) => member.threadId)];

    return this.ctx.deps.usage(threads, huddle.startedAt);
  }

  /** Wakes a member that reached the head of the line. */
  private tellGranted({ artifactId, part, actor }: Wait, isGone: boolean) {
    const threadId = agentIdOf(actor) ?? '';
    const member = this.ctx.member(threadId);
    if (!member) {
      return;
    }

    const body = isGone
      ? `[Huddle] ${part} of #${artifactId}, which you waited for, was removed. Read #${artifactId} again.`
      : `[Huddle] ${part} of #${artifactId} is yours now, held for you for a short time. Read it, then make your change.`;
    this.delivery.send(member.huddleId, { from: 'persona', to: threadId, rootId: null, artifactId, quote: '', body, depth: 0 }, [threadId]);
  }

  private mayStillAnswer(threadId: string, seen: Set<string>): boolean {
    const status = this.ctx.deps.huddles.member(threadId)?.status;

    return status === 'running' || status === 'queued' || this.ctx.deps.huddles.hasInbox(threadId) || this.isWaiting(threadId, seen);
  }
}
