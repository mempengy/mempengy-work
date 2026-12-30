import { agentActor, guessField, pickLook, type Actor, type AgentEvent, type FieldId } from '@mempengy/shared/feature-api/shared';
import type { TurnOutcome } from '@mempengy/feature-api/main';
import { DEFAULT_HATCH_LIMIT, PRESET_HATS, type Hat } from '@mempengy/shared/features/huddle/common/hats';
import type { HuddleAnswer, HuddleInfo } from '@mempengy/shared/features/huddle/common/types';
import { huddleCopy } from '@mempengy/shared/features/huddle/copy';
import { Consultations, type Question } from './consultations';
import { HuddleDelivery } from './delivery';
import { HuddleLifecycle } from './lifecycle';
import { HuddleMessaging } from './messaging';
import {
  allFinishedNotice,
  commentRequest,
  consultRequest,
  finishNotice,
  formatMessage,
  HOW_TO_ANSWER,
  OPEN_COMMENTS_HEADING,
  openCommentsNote,
  type AskedQuestion,
  type Decision
} from './prompts';
import { HuddleQuestions, type Asked } from './questions';
import type { QuestionRow } from './question-store';
import { DEFAULT_HUDDLE_OPTIONS, HuddleContext, type HuddleOptions, type HuddleRunner, type HuddleServiceDeps } from './runtime';
import type { HuddleRow, MemberRow, MessageRow } from './store';

export { DEFAULT_HUDDLE_OPTIONS, type HuddleOptions, type HuddleRunner, type HuddleServiceDeps };

/**
 * Coordinates a chat's Huddle sessions by composing runtime state, message delivery, messaging, user questions,
 * lifecycle transitions, and off-session consultations.
 */
export class HuddleService {
  private readonly ctx: HuddleContext;
  private readonly consultations: Consultations;
  private readonly delivery: HuddleDelivery;
  private readonly questions: HuddleQuestions;
  private readonly lifecycle: HuddleLifecycle;
  private readonly messaging: HuddleMessaging;

  constructor(
    // oxlint-disable-next-line id-length -- the huddle service tests read this field as `d`
    private readonly d: HuddleServiceDeps,
    /** The experiment switches. The defaults are the product's behaviour; the evals change them one at a time. */
    options: HuddleOptions = DEFAULT_HUDDLE_OPTIONS
  ) {
    this.ctx = new HuddleContext(d, options);
    this.consultations = new Consultations({
      huddles: d.huddles,
      threads: d.threads,
      runs: d.runs,
      recordUser: (...said) => this.d.recordUser?.(...said),
      hatById: (id, chatId) => this.ctx.hatById(id, chatId),
      recentChat: (chatId, member) => this.ctx.recentChatFor(chatId, member),
      ask: (memberThreadId, question) => this.askConsulted(memberThreadId, question),
      awaitReply: (chatId, memberThreadIds) => this.ctx.awaitReply(chatId, memberThreadIds)
    });
    this.delivery = new HuddleDelivery(this.ctx, {
      dispatch: (huddleId, event) => this.lifecycle.dispatch(huddleId, event),
      hasQuestionFor: (threadId) => this.consultations.hasQuestionFor(threadId)
    });
    this.questions = new HuddleQuestions(this.ctx, this.delivery);
    this.lifecycle = new HuddleLifecycle(this.ctx, this.delivery, this.questions);
    this.messaging = new HuddleMessaging(this.ctx, this.delivery);
  }

  // Read & status queries

  facilitatorCatchUp(chatId: string): string | null {
    return this.ctx.facilitatorCatchUp(chatId);
  }

  publish(huddleId: string) {
    this.ctx.publish(huddleId);
  }

  // oxlint-disable-next-line id-denylist -- public method name used by other modules
  info(threadId: string): HuddleInfo | null {
    return this.ctx.info(threadId);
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

  replyingNames(chatId: string): string[] {
    return this.ctx.replyingNames(chatId);
  }

  /** The expert the user is talking to, as the window shows it; null when none, or when a Huddle session runs (it takes over). */
  focusOf(threadId: string): { hatId: string; name: string } | null {
    return this.consultations.focusOf(threadId);
  }

  clearFocus(threadId: string) {
    this.consultations.clearFocus(threadId);
  }

  /** A short line on who is in a chat's huddle, for the facilitator's reply. */
  members(threadId: string): string {
    const huddle = this.d.huddles.active(threadId);
    if (!huddle) {
      return '';
    }

    return `Members: ${this.ctx.names(huddle.id)}.`;
  }

  /** Whether members take their first turn without the others' posts (the default). */
  blindRound(): boolean {
    return this.ctx.options.blindRound;
  }

  openQuestions(huddleId: string): AskedQuestion[] {
    return this.questions.openQuestions(huddleId);
  }

  decisions(huddleId: string): Decision[] {
    return this.questions.decisions(huddleId);
  }

  /**
   * Whether something is under way that closing would cut off: a huddle working or winding up (its timer with it), an expert answering,
   * a summary still to come, or work nothing waits for. `elsewhere` are huddles another server is running.
   */
  isBusy(elsewhere: ReadonlySet<string> = new Set()): boolean {
    return (
      this.d.huddles.unfinished().some((huddle) => this.ctx.isAtWork(huddle, elsewhere)) ||
      this.ctx.timers.size > 0 ||
      this.ctx.replying.size > 0 ||
      this.ctx.summarizing.size > 0 ||
      this.ctx.summaryWaiting.size > 0 ||
      this.consultations.hasWaiting() ||
      this.ctx.background.isBusy()
    );
  }

  /** Stops every timer and waits for what is under way. */
  async settle() {
    for (const huddleId of [...this.ctx.timers.keys()]) {
      this.ctx.clearTimer(huddleId);
    }

    await this.ctx.background.settle();
  }

  inboxFor(threadId: string): string[] {
    return this.delivery.inboxFor(threadId);
  }

  // Events & lifecycle

  /** Reads a member's tool calls from its run, to say what it is doing now and route comment @mentions. */
  onEvent(threadId: string, ev: AgentEvent) {
    const member = this.ctx.member(threadId);
    if (member) {
      this.ctx.activity.onEvent(member, ev);
    }

    this.messaging.onEvent(threadId, ev);
  }

  end(huddleId: string) {
    this.lifecycle.end(huddleId);
  }

  stopAll(huddleId: string) {
    this.lifecycle.stopAll(huddleId);
  }

  /**
   * The user stops experts that answer a follow-up: one, or all the chat waits for. Their queued questions are dropped, so that no
   * other run starts, and the chat says who was stopped before answering. A running Huddle session has its own stop.
   */
  stopFollowUp(chatId: string, memberThreadId?: string) {
    if (this.d.huddles.active(chatId)) {
      return;
    }

    const awaited = [...(this.ctx.replying.get(chatId) ?? [])];
    const targets = memberThreadId === undefined ? awaited : [memberThreadId];
    const names: string[] = [];
    for (const target of targets) {
      const member = this.d.huddles.member(target);
      if (!member || this.d.huddles.get(member.huddleId)?.threadId !== chatId) {
        continue;
      }

      if (awaited.includes(target)) {
        names.push(member.name);
      }

      this.consultations.dropQuestions(target);
      this.ctx.stopAwaiting(chatId, target);
      this.d.runs.stop(target);
    }

    if (names.length) {
      this.d.emit?.(chatId, { type: 'huddle_stopped', names });
    }
  }

  resume(huddleId: string) {
    this.lifecycle.resume(huddleId);
  }

  forceStop(huddleId: string) {
    this.lifecycle.forceStop(huddleId);
  }

  /** A chat is about to be deleted. Its huddle stops first: otherwise a member whose run ends on the way would start another one, or the chat's own agent. */
  forget(threadId: string) {
    const huddle = this.d.huddles.active(threadId);
    if (huddle) {
      this.lifecycle.forceStop(huddle.id);
    }

    this.ctx.dropMemoryOf(threadId);
    for (const id of [threadId, ...this.d.huddles.allMembers(threadId).map((member) => member.threadId)]) {
      this.consultations.forget(id);
    }
  }

  recover(elsewhere: ReadonlySet<string> = new Set()) {
    this.lifecycle.recover(elsewhere);
  }

  keepGoing(huddleId: string) {
    this.lifecycle.keepGoing(huddleId);
  }

  removeLimit(huddleId: string) {
    this.lifecycle.removeLimit(huddleId);
  }

  overBudget(threadId: string): boolean {
    return this.lifecycle.overBudget(threadId);
  }

  releaseClaim(chatId: string, claim: { artifactId: number; part: string; actor: Actor; blockId?: string }) {
    this.lifecycle.releaseClaim(chatId, claim);
  }

  isWaiting(threadId: string, seen = new Set<string>()): boolean {
    return this.lifecycle.isWaiting(threadId, seen);
  }

  endFor(threadId: string) {
    this.lifecycle.endFor(threadId);
  }

  remove(threadId: string, name: string) {
    this.lifecycle.remove(threadId, name);
  }

  // Messaging & consultations

  direct(threadId: string, name: string, text: string, opts?: { isForChat?: boolean; commentId?: number }): Promise<void> {
    return this.messaging.direct(threadId, name, text, opts);
  }

  tell(threadId: string, name: string, text: string): void {
    this.messaging.tell(threadId, name, text);
  }

  say(threadId: string, names: string[], text: string): void {
    this.messaging.say(threadId, names, text);
  }

  expectAnswer(threadId: string, names: string[], text: string): void {
    this.messaging.expectAnswer(threadId, names, text);
  }

  /** A question to one expert while no Huddle session runs: see `Consultations`. */
  consult(threadId: string, hatId: string, text: string): Promise<boolean> {
    return this.ctx.background.track(this.consultations.consult(threadId, hatId, text));
  }

  /** A comment to one expert while no Huddle session runs: it answers under the comment. */
  askInThread(threadId: string, hatId: string, text: string, commentId: number): Promise<boolean> {
    return this.ctx.background.track(this.consultations.askInThread(threadId, hatId, text, commentId));
  }

  suggest(memberThreadId: string, title: string, goal: string, experts: string[]) {
    this.consultations.suggest(memberThreadId, title, goal, experts);
  }

  post(threadId: string, text: string, mentions: string[] = []): MessageRow & { notWoken: string[] } {
    return this.messaging.post(threadId, text, mentions);
  }

  ask(threadId: string, name: string, question: string, opts?: { artifactId?: number; quote?: string }): Promise<MessageRow> {
    return this.messaging.ask(threadId, name, question, opts);
  }

  reply(threadId: string, rootId: number, text: string): MessageRow {
    return this.messaging.reply(threadId, rootId, text);
  }

  mentionInComment(threadId: string, name: string, opts: { commentId: number; others: string[] }): Promise<void> {
    return this.messaging.mentionInComment(threadId, name, opts);
  }

  // User questions

  askUser(threadId: string, asked: Asked): { id: number; others: AskedQuestion[] } {
    return this.questions.askUser(threadId, asked);
  }

  answerQuestions(threadId: string, answers: HuddleAnswer[]) {
    this.questions.answerQuestions(threadId, answers);
  }

  userAnswered(threadId: string, questionId: number, quote: string): QuestionRow {
    return this.questions.userAnswered(threadId, questionId, quote);
  }

  // Session start & roster

  /** Starts a huddle in a chat with the given experts. Each joins with its own thread and a brief. */
  async start(threadId: string, goal: string, hatIds: string[], { title, firstTake }: { title?: string; firstTake?: string[] } = {}): Promise<HuddleRow> {
    if (this.d.huddles.active(threadId)) {
      throw new Error('This chat already has a Huddle session. Add experts to it with the huddle_add tool.');
    }

    if (!hatIds.length) {
      throw new Error(huddleCopy.errors.pickOne);
    }

    for (const id of hatIds) {
      this.ctx.hatById(id, threadId);
    }

    // Who gives a first take: all of them unless the facilitator names some. The rest are on call, and someone must call them.
    const named = firstTake?.length ? firstTake.filter((id) => hatIds.includes(id)) : hatIds;
    // A hatched expert is in the huddle for its expertise: it always gives a first take, whatever the facilitator listed.
    const first = [...named, ...hatIds.filter((id) => !named.includes(id) && this.ctx.hatById(id, threadId).hatched)];
    if (!first.length) {
      throw new Error('At least one expert must give a first take: name it in first_take.');
    }

    const huddle = this.d.huddles.create(threadId, goal.trim(), this.d.budget?.());
    this.d.huddles.setFocus(threadId, null); // a Huddle session takes over the conversation
    // Huddle mode did its job: the toggle goes off while the huddle runs and stays off after it.
    void this.d.threads.setMode?.(threadId, 'huddle', false);
    this.d.emit?.(threadId, { type: 'huddle_marker', at: 'start', huddleId: huddle.id, goal: huddle.goal, title: title?.trim() || undefined, ts: Date.now() });
    for (const id of hatIds) {
      await this.join(threadId, id, !first.includes(id)); // the start line says who is in it
    }

    return this.d.huddles.get(huddle.id)!;
  }

  /** Whether this expert is in the chat's running huddle now. */
  hasExpert(threadId: string, hatId: string): boolean {
    const huddle = this.d.huddles.active(threadId);

    return !!huddle && this.d.huddles.members(huddle.id).some((member) => member.hatId === hatId);
  }

  /** Adds an expert to the chat's running huddle, and says so in the chat. */
  async addMember(threadId: string, hatId: string, onCall = false): Promise<MemberRow> {
    const member = await this.join(threadId, hatId, onCall);
    this.d.emit?.(threadId, { type: 'huddle_roster', change: 'joined', name: member.name });

    return member;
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

  // Completion & turn-end lifecycle

  /** A member reports its part done. The facilitator hears of it once everyone has, or when the member is blocked. */
  async done(threadId: string, note: string, status: 'done' | 'blocked' = 'done', assumptions: string[] = []): Promise<void> {
    const me = this.ctx.requireMember(threadId);
    const huddle = this.d.huddles.get(me.huddleId)!;
    // In line for a part, its work is not over. A wind-up is different: the line is closed then.
    const waits = huddle.status === 'running' ? ((await this.d.claims?.line.waitsOf(agentActor(threadId))) ?? []) : [];
    if (waits.length) {
      const [{ part, artifactId }] = waits;
      throw new Error(
        `You are still in line for ${part} of #${artifactId}: end your turn, and you will be woken. To give it up, call artifact_release for it first.`
      );
    }

    this.d.huddles.setMemberStatus(me.threadId, status, note);
    this.d.huddles.addAssumptions(me.threadId, assumptions);
    if (huddle.status === 'running') {
      await this.reportFinished(huddle, me.name, status, note);
    } else {
      this.ctx.publish(huddle.id);
    }

    this.lifecycle.dispatch(huddle.id, { type: 'settled' });
  }

  /**
   * A chat's run has ended. A member with unread messages is woken again; otherwise it goes idle unless it is finished. The oldest
   * queued member gets its turn and the budget is checked. A facilitator's turn that ran to its end can close the huddle. A run that
   * waits for an approval has not ended, and does not come here.
   */
  onTurnEnd(threadId: string, outcome: TurnOutcome = 'done') {
    this.ctx.answering.delete(threadId); // a message it did not answer is not quoted by what it says later
    if (this.startWaiting(threadId)) {
      return;
    }

    const member = this.ctx.member(threadId);
    if (member) {
      this.settleMember(member);
    }

    const huddle = this.ctx.huddleOf(threadId);
    if (!huddle) {
      return;
    }

    // A free place goes to the member that has waited longest, also while the huddle is ending.
    if (huddle.status === 'running' || huddle.status === 'ending') {
      this.delivery.wakeOldestQueued(huddle.id);
    }

    if (huddle.status === 'running') {
      this.lifecycle.checkBudget(huddle);
    }

    if (member) {
      this.delivery.announceFirstTakes(huddle.id);
    } else if (outcome === 'done') {
      // The facilitator's run is over: what it claimed is free again.
      const release = Promise.resolve(this.d.artifacts.list(huddle.threadId)).then((list) =>
        this.d.claims?.releaseIn(
          list.map((artifact) => artifact.id),
          'persona'
        )
      );
      void this.ctx.background.track(release);
      this.closeIfFinished(huddle.id);
    }

    this.ctx.publish(huddle.id);
  }

  private askConsulted(memberThreadId: string, { text, recentChat, commentId, asked }: Question) {
    this.ctx.answeringUser.add(memberThreadId);
    if (asked) {
      this.ctx.answering.set(memberThreadId, asked);
    }

    this.ctx.depthOf.set(memberThreadId, 0);
    const request =
      commentId === undefined
        ? consultRequest(this.ctx.nameOf('user'), text, recentChat || undefined)
        : commentRequest({ userName: this.ctx.nameOf('user'), personaName: this.ctx.nameOf('persona'), commentId, body: text });
    this.d.runs.start(memberThreadId, request);
  }

  /** Puts an expert in the running huddle. A member that was in an earlier huddle here rejoins with its thread. */
  private async join(threadId: string, hatId: string, onCall: boolean): Promise<MemberRow> {
    const huddle = this.d.huddles.active(threadId);
    if (!huddle) {
      throw new Error('This chat has no huddle. Start one with the huddle_start tool.');
    }

    const hat = this.ctx.hatById(hatId, threadId);
    const current = this.d.huddles.members(huddle.id);
    if (current.some((member) => member.hatId === hat.id)) {
      throw new Error(huddleCopy.errors.alreadyIn(hat.name));
    }

    const past = this.d.huddles.pastMember(threadId, hat.id);
    let memberThreadId: string;
    if (past) {
      this.d.huddles.moveMember(past.threadId, huddle.id, onCall);
      memberThreadId = past.threadId;
    } else {
      const parent = await this.d.threads.get(threadId);
      if (!parent) {
        throw new Error(huddleCopy.chatGone);
      }

      const thread = await this.d.threads.create(parent.workspace, parent.model, {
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

    const artifacts = await this.d.artifacts.list(threadId);
    const docs = artifacts.map((artifact) => `#${artifact.id} "${artifact.title}"`).join(', ') || 'none yet';
    // With the blind round off, the brief carries the floor so far, so the member reads the others before its first take.
    const so = this.ctx.options.blindRound
      ? ''
      : this.d.huddles
          .floor(huddle.id)
          // What the Huddle session told the facilitator alone is not for the other members.
          .filter((message) => !(message.from === 'persona' && message.to === threadId))
          .map((message) => formatMessage(message, (actor) => this.ctx.nameOf(actor)))
          .join('\n\n');
    const ask = onCall
      ? `You are on call: do not start yet. Your first message will come when someone needs you, with what they need; then read the documents and do it.\n${HOW_TO_ANSWER.onCall}`
      : `Start with your first take.\n${HOW_TO_ANSWER.firstTake}`;
    const brief = `[Huddle] Goal: ${huddle.goal}\nDocuments in this chat: ${docs}.${so ? `\nSo far:\n${so}` : ''}\n${ask}`;
    // An on-call member's brief waits in its inbox, without waking it, and reaches it together with the first call.
    this.delivery.send(
      huddle.id,
      { from: 'persona', to: memberThreadId, rootId: null, artifactId: null, quote: '', body: brief, depth: 0 },
      onCall ? [] : [memberThreadId],
      { quiet: onCall ? [memberThreadId] : [] }
    );

    return this.d.huddles.member(memberThreadId)!;
  }

  private isEveryoneFinished(huddleId: string): boolean {
    const members = this.d.huddles.members(huddleId);

    return members.length > 0 && members.every((member) => member.status === 'done' || member.status === 'blocked');
  }

  /** Tells the facilitator, privately, that a member has finished, and whether it was the last one. */
  private async reportFinished(huddle: HuddleRow, name: string, status: 'done' | 'blocked', note: string): Promise<void> {
    const isLast = this.isEveryoneFinished(huddle.id);
    const notice = isLast ? allFinishedNotice(name, status, note, this.questions.openQuestions(huddle.id)) : finishNotice(name, status, note);
    const openComments = isLast ? await this.openCommentsFor(huddle) : '';
    const body = [notice, openComments].filter(Boolean).join('\n');
    this.delivery.send(huddle.id, { from: 'persona', to: huddle.threadId, rootId: null, artifactId: null, quote: '', body, depth: 0 }, [huddle.threadId], {
      beforeWaking: () => this.delivery.announceFirstTakes(huddle.id)
    });
  }

  /** The threads the experts opened in this Huddle session and nobody resolved. Empty once the facilitator has had the list. */
  private async openCommentsFor(huddle: HuddleRow): Promise<string> {
    const isListed = this.d.huddles.floor(huddle.id).some((message) => message.from === 'persona' && message.body.includes(OPEN_COMMENTS_HEADING));
    if (isListed) {
      return '';
    }

    const comments = await this.d.comments.list(huddle.threadId);
    const open = comments.filter(
      (comment) => comment.parentId === null && !comment.resolved && comment.author.startsWith('agent:') && comment.createdAt >= huddle.startedAt
    );
    const say = ({ author, body }: (typeof comments)[number]) => `${this.ctx.nameOf(author)}: ${body.slice(0, 300)}`;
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
    if (huddle?.status !== 'running' || !this.isEveryoneFinished(huddleId) || this.questions.openQuestions(huddleId).length) {
      return;
    }

    if (this.d.huddles.hasInbox(huddle.threadId)) {
      this.delivery.wake(huddle.threadId);
    } else {
      this.lifecycle.end(huddleId);
    }
  }

  /** Starts what was waiting for this chat's run to end. True when it did, so the turn is not over. */
  private startWaiting(threadId: string): boolean {
    if (this.consultations.startWaiting(threadId)) {
      return true;
    }

    // The summary of a closed huddle is in: it is kept with the huddle. A summary that waited for this run to end is asked for now.
    const summarized = this.ctx.summarizing.get(threadId);
    if (summarized) {
      this.ctx.summarizing.delete(threadId);
      this.d.huddles.setSummary(summarized, (this.d.summaryOf?.(threadId) ?? '').trim());
    }

    const waiting = this.ctx.summaryWaiting.get(threadId);
    if (waiting) {
      this.ctx.summaryWaiting.delete(threadId);
      this.ctx.summarizing.set(threadId, waiting.huddleId);
      this.d.runs.start(threadId, waiting.text);

      return true;
    }

    return false;
  }

  /** What becomes of a member whose run is over. */
  private settleMember(member: MemberRow) {
    const { threadId } = member;
    this.ctx.stopAwaiting(this.d.huddles.get(member.huddleId)?.threadId ?? '', threadId); // its run is over: no reply is coming
    const isEnding = this.d.huddles.get(member.huddleId)?.status === 'ending';
    const isUnfinished = member.status !== 'done' && member.status !== 'blocked' && member.status !== 'removed';
    if (isEnding) {
      // A member whose run ends while the huddle winds up is finished: it cannot go on, and what is waiting for it is dropped.
      this.d.huddles.takeInbox(threadId);
      this.lifecycle.letGo(threadId);
      if (isUnfinished) {
        this.d.huddles.setMemberStatus(threadId, 'done', member.note || huddleCopy.errors.stoppedAtEnd);
      }

      this.lifecycle.dispatch(member.huddleId, { type: 'settled' });

      return;
    }

    if (!this.d.huddles.hasInbox(threadId)) {
      this.lifecycle.releaseUnlessWaiting(threadId);
    }

    if (this.d.huddles.hasInbox(threadId)) {
      this.delivery.wake(threadId);

      return;
    }

    this.restoreStatus(member, isUnfinished);
  }

  /** A member that is not being woken again is what it was before it was called back, or idle if it never reported. */
  private restoreStatus({ threadId, huddleId, name, note }: MemberRow, isUnfinished: boolean) {
    const before = this.ctx.finishedAs.get(threadId);
    this.ctx.finishedAs.delete(threadId);
    if (!isUnfinished) {
      return;
    }

    this.d.huddles.setMemberStatus(threadId, before ?? 'idle');
    // It ended without reporting again: if it was the last one out, the facilitator hears so, or nothing would wake it.
    const huddle = this.d.huddles.get(huddleId);
    if (before && huddle?.status === 'running' && this.isEveryoneFinished(huddleId)) {
      void this.reportFinished(huddle, name, before, note);
    }
  }
}
