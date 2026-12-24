import { memberActor } from '../../shared/actor';
import { DEFAULT_HATCH_LIMIT, PRESET_HATS, type Hat } from '../../shared/huddle/hats';
import { guessField, pickLook, type FieldId } from '../../shared/huddle/looks';
import { allFinishedNotice, finishNotice, formatMessage, HOW_TO_ANSWER, OPEN_COMMENTS_HEADING, openCommentsNote } from './prompts';
import type { TurnOutcome } from '../run-hooks';
import type { HuddleRow, MemberRow } from './store';
import { copy } from '../../themes/active';
import { HuddleQuestions } from './service-questions';

export { type HuddleRunner, type HuddleOptions, DEFAULT_HUDDLE_OPTIONS, type HuddleServiceDeps } from './service-core';

/**
 * The bus of a huddle. Every message is stored, then queued for each recipient; a recipient that is idle is started with its
 * waiting messages, one that is busy takes them at its next step (see `inboxFor`), and a member beyond the running limit waits
 * its turn. The facilitator is the parent chat itself, so its messages come through the same path.
 */
export class HuddleService extends HuddleQuestions {
  // The facilitator's calls

  /** Starts a huddle in a chat with the given experts. Each joins with its own thread and a brief. */
  start(threadId: string, goal: string, hatIds: string[], { title, firstTake }: { title?: string; firstTake?: string[] } = {}): HuddleRow {
    if (this.d.huddles.active(threadId)) {
      throw new Error('This chat already has a Huddle session. Add experts to it with the huddle_add tool.');
    }

    if (!hatIds.length) {
      throw new Error(copy.system.huddle.pickOne);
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
      this.join(threadId, id, !first.includes(id)); // the start line says who is in it
    }

    return this.d.huddles.get(huddle.id)!;
  }

  /** Whether this expert is in the chat's running huddle now. */
  hasExpert(threadId: string, hatId: string): boolean {
    const huddle = this.d.huddles.active(threadId);

    return !!huddle && this.d.huddles.members(huddle.id).some((member) => member.hatId === hatId);
  }

  /** Adds an expert to the chat's running huddle, and says so in the chat. */
  addMember(threadId: string, hatId: string, onCall = false): MemberRow {
    const member = this.join(threadId, hatId, onCall);
    this.d.emit?.(threadId, { type: 'huddle_roster', change: 'joined', name: member.name });

    return member;
  }

  /** Puts an expert in the running huddle. A member that was in an earlier huddle here rejoins with its thread. */
  private join(threadId: string, hatId: string, onCall: boolean): MemberRow {
    const huddle = this.d.huddles.active(threadId);
    if (!huddle) {
      throw new Error('This chat has no huddle. Start one with the huddle_start tool.');
    }

    const hat = this.hatById(hatId, threadId);
    const current = this.d.huddles.members(huddle.id);
    if (current.some((member) => member.hatId === hat.id)) {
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

      const thread = this.d.threads.create(parent.workspace, parent.model, {
        title: hat.name,
        projectId: parent.projectId,
        parentId: threadId,
        workspaceId: parent.workspaceId,
        mode: 'work',
        permission: parent.permission
      });
      this.d.huddles.addMember(huddle.id, thread.id, hat, onCall);
      memberThreadId = thread.id;
    }

    const docs =
      this.d.artifacts
        .list(threadId)
        .map((artifact) => `#${artifact.id} "${artifact.title}"`)
        .join(', ') || 'none yet';
    // With the blind round off, the brief carries the floor so far, so the member reads the others before its first take.
    const so = this.options.blindRound
      ? ''
      : this.d.huddles
          .floor(huddle.id)
          // What the Huddle session told the facilitator alone is not for the other members.
          .filter((message) => !(message.from === 'persona' && message.to === threadId))
          .map((message) => formatMessage(message, (actor) => this.nameOf(actor)))
          .join('\n\n');
    const ask = onCall
      ? `You are on call: do not start yet. Your first message will come when someone needs you, with what they need; then read the documents and do it.\n${HOW_TO_ANSWER.onCall}`
      : `Start with your first take.\n${HOW_TO_ANSWER.firstTake}`;
    const brief = `[Huddle] Goal: ${huddle.goal}\nDocuments in this chat: ${docs}.${so ? `\nSo far:\n${so}` : ''}\n${ask}`;
    // An on-call member's brief waits in its inbox, without waking it, and reaches it together with the first call.
    this.send(
      huddle.id,
      { from: 'persona', to: memberThreadId, rootId: null, artifactId: null, quote: '', body: brief, depth: 0 },
      onCall ? [] : [memberThreadId],
      { quiet: onCall ? [memberThreadId] : [] }
    );

    return this.d.huddles.member(memberThreadId)!;
  }

  /** The experts this chat can use, as lines for the facilitator: the presets, then the ones hatched here. */
  expertLines(threadId: string): string {
    const line = (hat: Hat) => `- ${hat.id}: ${hat.name}. ${hat.short}`;
    const hatched = this.d.chatHats?.list(threadId) ?? [];

    return [...PRESET_HATS.map(line), ...(hatched.length ? ['Hatched in this chat (reusable):', ...hatched.map(line)] : [])].join('\n');
  }

  /** The facilitator hatches an expert for this chat: it can join any huddle here, now or later, until the chat is deleted. */
  hatch(threadId: string, input: { name: string; short?: string; prompt: string; color?: number; initials?: string; field?: FieldId }): Hat {
    if (!this.d.chatHats || this.d.hatchEnabled?.() === false) {
      throw new Error('Hatching experts is switched off in Settings. Use the experts that exist.');
    }

    const hatched = this.d.chatHats.list(threadId);
    const used = hatched.map((hat) => hat.color);
    // Without a colour given, the least used one: hatched experts then look different from each other.
    const color =
      input.color ??
      [2, 3, 4, 5, 6, 7, 8].reduce((best, color) =>
        used.filter((used) => used === color).length < used.filter((used) => used === best).length ? color : best
      );

    const short = input.short ?? '';
    const taken = [...PRESET_HATS, ...hatched].flatMap((hat) => hat.avatar ?? []);
    const avatar = pickLook(input.field ?? guessField(input.name, short), input.name.trim(), taken);

    return this.d.chatHats.create(
      threadId,
      { name: input.name, initials: input.initials, color, short, prompt: input.prompt, avatar },
      this.d.hatchLimit?.() ?? DEFAULT_HATCH_LIMIT
    );
  }

  /**
   * The member has finished its part (or is blocked). Nothing is shown in the chat: what the member wants said there it posts itself. The
   * facilitator is told privately while the huddle goes on, and after the last report it decides what happens (see `closeIfFinished`).
   */
  done(threadId: string, note: string, status: 'done' | 'blocked' = 'done', assumptions: string[] = []): void {
    const me = this.requireMember(threadId);
    const huddle = this.d.huddles.get(me.huddleId)!;
    this.d.huddles.setMemberStatus(me.threadId, status, note);
    this.d.huddles.addAssumptions(me.threadId, assumptions);
    if (huddle.status === 'running') {
      this.reportFinished(huddle, me.name, status, note);
    } else {
      this.publish(huddle.id);
    }

    this.dispatch(huddle.id, { type: 'settled' });
  }

  private isEveryoneFinished(huddleId: string): boolean {
    const members = this.d.huddles.members(huddleId);

    return members.length > 0 && members.every((member) => member.status === 'done' || member.status === 'blocked');
  }

  /** Tells the facilitator, privately, that a member has finished, and whether it was the last one. */
  private reportFinished(huddle: HuddleRow, name: string, status: 'done' | 'blocked', note: string) {
    const isLast = this.isEveryoneFinished(huddle.id);
    const notice = isLast ? allFinishedNotice(name, status, note, this.openQuestions(huddle.id)) : finishNotice(name, status, note);
    const openComments = isLast ? this.openCommentsFor(huddle) : '';
    const body = [notice, openComments].filter(Boolean).join('\n');
    this.send(huddle.id, { from: 'persona', to: huddle.threadId, rootId: null, artifactId: null, quote: '', body, depth: 0 }, [huddle.threadId], {
      beforeWaking: () => this.announceFirstTakes(huddle.id)
    });
  }

  /** The threads the experts opened in this Huddle session and nobody resolved. Empty once the facilitator has had the list. */
  private openCommentsFor(huddle: HuddleRow): string {
    const isListed = this.d.huddles.floor(huddle.id).some((message) => message.from === 'persona' && message.body.includes(OPEN_COMMENTS_HEADING));
    if (isListed) {
      return '';
    }

    const comments = this.d.comments.list(huddle.threadId);
    const open = comments.filter(
      (comment) => comment.parentId === null && !comment.resolved && comment.author.startsWith('member:') && comment.createdAt >= huddle.startedAt
    );
    const say = ({ author, body }: (typeof comments)[number]) => `${this.nameOf(author)}: ${body.slice(0, 300)}`;
    const lines = open.map((thread) => {
      const last = comments.filter((comment) => comment.parentId === thread.id).at(-1);

      return `- #${thread.id} on "${thread.quote.slice(0, 100)}". ${say(thread)}${last ? ` | last reply, ${say(last)}` : ''}`;
    });

    return lines.length ? openCommentsNote(lines) : '';
  }

  /**
   * The facilitator's turn is over and every member has finished: it has had its say, so the huddle closes. It does not while a message
   * still waits for the facilitator, which is woken to read it first, or while the user has a question to answer. A turn that called a member back leaves that member unfinished.
   */
  private closeIfFinished(huddleId: string) {
    const huddle = this.d.huddles.get(huddleId);
    if (huddle?.status !== 'running' || !this.isEveryoneFinished(huddleId) || this.openQuestions(huddleId).length) {
      return;
    }

    if (this.d.huddles.hasInbox(huddle.threadId)) {
      this.wake(huddle.threadId);
    } else {
      this.end(huddleId);
    }
  }

  // A run ended

  /**
   * A chat's run has ended. A member with unread messages is woken again; otherwise it goes idle unless it is finished. The oldest
   * queued member gets its turn and the budget is checked. A facilitator's turn that ran to its end can close the huddle. A run that
   * waits for an approval has not ended, and does not come here.
   */
  onTurnEnd(threadId: string, outcome: TurnOutcome = 'done') {
    this.answering.delete(threadId); // a message it did not answer is not quoted by what it says later
    if (this.startWaiting(threadId)) {
      return;
    }

    const member = this.member(threadId);
    if (member) {
      this.settleMember(member);
    }

    const huddle = this.huddleOf(threadId);
    if (!huddle) {
      return;
    }

    // A free place goes to the member that has waited longest, also while the huddle is ending.
    if (huddle.status === 'running' || huddle.status === 'ending') {
      this.wakeOldestQueued(huddle.id);
    }

    if (huddle.status === 'running') {
      this.checkBudget(huddle);
    }

    if (member) {
      this.announceFirstTakes(huddle.id);
    } else if (outcome === 'done') {
      this.closeIfFinished(huddle.id);
    }

    this.publish(huddle.id);
  }

  /** Starts what was waiting for this chat's run to end. True when it did, so the turn is not over. */
  private startWaiting(threadId: string): boolean {
    if (this.consultations.startWaiting(threadId)) {
      return true;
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

      return true;
    }

    return false;
  }

  /** A member that waits for an answer is part way through: what it holds stays its own until it runs again. */
  private releaseUnlessWaiting(threadId: string) {
    if (this.isWaiting(threadId)) {
      this.d.claims?.renew(memberActor(threadId));
    } else {
      this.d.claims?.releaseAll(memberActor(threadId));
    }
  }

  /** Whether an answer is still to come to this member: from the user, or from a colleague that can still give it. */
  isWaiting(threadId: string, seen = new Set<string>()): boolean {
    const member = this.d.huddles.member(threadId);
    const huddle = member && this.d.huddles.get(member.huddleId);
    if (!member || !huddle || huddle.status === 'ended' || member.status === 'removed' || member.status === 'done') {
      return false;
    }

    const actor = memberActor(threadId);
    if (this.d.huddles.questions.open(huddle.id).some((question) => question.askedBy === actor)) {
      return true;
    }

    // Two that wait only for each other are not waiting for anything that will come.
    seen.add(threadId);

    return this.d.huddles.unansweredAsks(huddle.id, actor).some((other) => !seen.has(other) && this.mayStillAnswer(other, seen));
  }

  private mayStillAnswer(threadId: string, seen: Set<string>): boolean {
    const status = this.d.huddles.member(threadId)?.status;

    return status === 'running' || status === 'queued' || this.d.huddles.hasInbox(threadId) || this.isWaiting(threadId, seen);
  }

  /** What becomes of a member whose run is over. */
  private settleMember(member: MemberRow) {
    const { threadId } = member;
    this.stopAwaiting(this.d.huddles.get(member.huddleId)?.threadId ?? '', threadId); // its run is over: no reply is coming
    const isEnding = this.d.huddles.get(member.huddleId)?.status === 'ending';
    const isUnfinished = member.status !== 'done' && member.status !== 'blocked' && member.status !== 'removed';
    if (isEnding) {
      // A member whose run ends while the huddle winds up is finished: it cannot go on, and what is waiting for it is dropped.
      this.d.huddles.takeInbox(threadId);
      this.d.claims?.releaseAll(memberActor(threadId));
      if (isUnfinished) {
        this.d.huddles.setMemberStatus(threadId, 'done', member.note || copy.system.huddle.stoppedAtEnd);
      }

      this.dispatch(member.huddleId, { type: 'settled' });

      return;
    }

    if (!this.d.huddles.hasInbox(threadId)) {
      this.releaseUnlessWaiting(threadId);
    }

    if (this.d.huddles.hasInbox(threadId)) {
      this.wake(threadId);

      return;
    }

    this.restoreStatus(member, isUnfinished);
  }

  /** A member that is not being woken again is what it was before it was called back, or idle if it never reported. */
  private restoreStatus({ threadId, huddleId, name, note }: MemberRow, isUnfinished: boolean) {
    const before = this.finishedAs.get(threadId);
    this.finishedAs.delete(threadId);
    if (!isUnfinished) {
      return;
    }

    this.d.huddles.setMemberStatus(threadId, before ?? 'idle');
    // It ended without reporting again: if it was the last one out, the facilitator hears so, or nothing would wake it.
    const huddle = this.d.huddles.get(huddleId);
    if (before && huddle?.status === 'running' && this.isEveryoneFinished(huddleId)) {
      this.reportFinished(huddle, name, before, note);
    }
  }

  private wakeOldestQueued(huddleId: string) {
    const oldest = this.d.huddles
      .members(huddleId)
      .filter((member) => member.status === 'queued')
      .sort((left, right) => left.createdAt - right.createdAt)[0];
    if (oldest) {
      this.wake(oldest.threadId);
    }
  }
}
