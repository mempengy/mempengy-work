import type { ThreadStore } from '@mempengy/feature-api/main';
import type { Hat } from '@mempengy/shared/features/huddle/common/hats';
import { mentionedMembers } from '@mempengy/shared/features/huddle/common/mentions';
import type { HuddleStore, MemberRow } from './store';
import { huddleCopy } from '@mempengy/shared/features/huddle/copy';

/** Something the user asked an expert: in the chat, or in the comment thread `commentId`. */
export interface Question {
  text: string;
  recentChat: string;
  commentId?: number;
  /** The message in the chat that asked it, which the answer quotes. */
  asked?: string;
}

export interface ConsultationsDeps {
  huddles: HuddleStore;
  threads: Pick<ThreadStore, 'create' | 'get'> & Partial<Pick<ThreadStore, 'setMode'>>;
  runs: { start(threadId: string, text: string): void; stop(threadId: string): void; isBusy(threadId: string): boolean };
  recordUser?: (threadId: string, text: string, replyTo?: string, focusHatId?: string) => void;
  /** Finds an expert, or throws an error that lists the ones there are. */
  hatById: (id: string, chatId: string) => Hat;
  /** Recent visible chat turns this expert missed since it last spoke. */
  recentChat?: (chatId: string, member: MemberRow) => string;
  /** Starts the expert's run on the question. */
  ask: (memberThreadId: string, question: Question) => void;
  /** The user now waits for this expert to answer. */
  awaitReply: (chatId: string, memberThreadIds: string[]) => void;
}

const joinQuestions = (questions: Question[]): Question => ({
  text: questions.map((question) => question.text).join('\n\n'),
  recentChat: questions.find((question) => question.recentChat)?.recentChat ?? '',
  asked: questions.at(-1)?.asked
});

/** The user talking to one expert while no Huddle session runs, and an expert suggesting a session out of such a talk. */
export class Consultations {
  /** Questions to an expert that was still answering, in order, until its run ends. */
  private questions = new Map<string, Question[]>();

  /** Suggestions for a Huddle session, for a facilitator that was busy, by chat, until its run ends. */
  private suggestions = new Map<string, string[]>();

  constructor(private deps: ConsultationsDeps) {}

  /** The chat is being deleted: what waited in it is dropped. */
  forget(threadId: string) {
    this.questions.delete(threadId);
    this.suggestions.delete(threadId);
  }

  /** The expert the user is talking to, as the window shows it; null when none, or when a Huddle session runs (it takes over). */
  focusOf(chatId: string): { hatId: string; name: string } | null {
    const hatId = this.deps.huddles.focus(chatId);
    if (!hatId || this.deps.huddles.active(chatId)) {
      return null;
    }

    try {
      return { hatId, name: this.deps.hatById(hatId, chatId).name };
    } catch {
      this.clearFocus(chatId); // the expert is gone: nothing to talk to

      return null;
    }
  }

  clearFocus(chatId: string) {
    this.deps.huddles.setFocus(chatId, null);
  }

  /** The user stopped this expert: what waited for its current answer is not asked. */
  dropQuestions(memberThreadId: string) {
    this.questions.delete(memberThreadId);
  }

  /** Whether a question or a suggestion waits for a run to end. */
  hasWaiting(): boolean {
    return this.questions.size > 0 || this.suggestions.size > 0;
  }

  /** Whether the user asked this expert something that waits for its current answer. */
  hasQuestionFor(memberThreadId: string): boolean {
    return this.questions.has(memberThreadId);
  }

  /**
   * A question to one expert while no Huddle session runs. The expert answers in its own thread, in the chat, and nothing else starts: a
   * question to one expert is not a reason for a Huddle session. The facilitator is not woken. An expert this chat never had gets a thread
   * kept in a closed huddle that shows nothing, so it is the same expert at the next question. False when there is no such expert.
   */
  async consult(chatId: string, hatId: string, text: string): Promise<boolean> {
    const { huddles, recordUser, awaitReply } = this.deps;
    if (huddles.active(chatId)) {
      return false;
    }

    const member = await this.expertFor(chatId, hatId);
    if (!member) {
      return false;
    }

    const question = text.trim();
    if (!question) {
      return true;
    }

    const recentChat = this.deps.recentChat?.(chatId, member) ?? '';
    // A message that names the expert with @ says who it is for; one that does not (the user is talking to it) gets a "Reply to" mark.
    const isNamed = mentionedMembers(question, [member]).length > 0;
    recordUser?.(chatId, question, isNamed ? undefined : member.name, member.hatId); // the hat is kept so a rewind can put the focus back
    huddles.setFocus(chatId, member.hatId);
    awaitReply(chatId, [member.threadId]);
    this.hand(member.threadId, { text: question, recentChat, asked: question });

    return true;
  }

  /**
   * An expert answering a follow-up asks the facilitator to propose a Huddle session. The facilitator is woken with the suggestion (or when
   * its current run ends) and starts it with huddle_start, which the user approves.
   */
  suggest(memberThreadId: string, title: string, goal: string, experts: string[]) {
    const { huddles, runs } = this.deps;
    const member = huddles.member(memberThreadId);
    const huddle = member && huddles.get(member.huddleId);
    if (!member || !huddle || huddle.status !== 'ended') {
      throw new Error('Only an expert answering a follow-up can suggest a Huddle session.');
    }

    if (huddles.active(huddle.threadId)) {
      throw new Error(huddleCopy.errors.running);
    }

    const names = experts.map((expert) => expert.trim()).filter(Boolean);
    if (!names.length || !goal.trim()) {
      throw new Error('Give the goal and the experts to bring in.');
    }

    const text = `[Huddle] ${member.name}, who the user is talking to, suggests a Huddle session. Title: ${title.trim() || 'untitled'}. Goal: ${goal.trim()}. Experts it wants: ${names.join(', ')}. Pick them from the list the huddle_experts tool gives, and give ${member.name} a first take if it should join. If it fits what the user asked, start it with the huddle_start tool (the user approves), after the ask_user tool if the scope is unclear, and say nothing else; if two experts are not needed, do not start one.`;
    if (runs.isBusy(huddle.threadId)) {
      this.suggestions.set(huddle.threadId, [...(this.suggestions.get(huddle.threadId) ?? []), text]);
    } else {
      runs.start(huddle.threadId, text);
    }
  }

  /** Starts what waited for this chat's run to end. True when it did, so the chat is working again. */
  startWaiting(threadId: string): boolean {
    const suggested = this.suggestions.get(threadId);
    if (suggested) {
      this.suggestions.delete(threadId);
      this.deps.runs.start(threadId, suggested.join('\n\n'));

      return true;
    }

    return this.askWaiting(threadId);
  }

  /** Chat questions that came in while an expert was answering go in now, as one. Each comment is a turn of its own: its answer has its own place. */
  private askWaiting(memberThreadId: string): boolean {
    const waiting = this.questions.get(memberThreadId);
    if (!waiting) {
      return false;
    }

    const inChat = waiting.filter((question) => question.commentId === undefined);
    const [next, ...later] = inChat.length ? [joinQuestions(inChat), ...waiting.filter((question) => question.commentId !== undefined)] : waiting;
    if (later.length) {
      this.questions.set(memberThreadId, later);
    } else {
      this.questions.delete(memberThreadId);
    }

    this.deps.ask(memberThreadId, next);

    return true;
  }

  /** A thread for an expert the chat never had, kept in a huddle that is closed from the start: no marker, no roster, no brief. */
  /**
   * A comment to one expert while no Huddle session runs. It answers under the comment, so the chat shows nothing and whom the user is
   * talking to stays as it was. False when there is no such expert, or a Huddle session runs.
   */
  async askInThread(chatId: string, hatId: string, text: string, commentId: number): Promise<boolean> {
    const member = this.deps.huddles.active(chatId) ? undefined : await this.expertFor(chatId, hatId);
    if (!member) {
      return false;
    }

    this.deps.awaitReply(chatId, [member.threadId]);
    this.hand(member.threadId, { text, recentChat: '', commentId });

    return true;
  }

  /** The member that is this expert in the chat, seated now if it never was. None for a removed one. */
  private async expertFor(chatId: string, hatId: string): Promise<MemberRow | undefined> {
    const member = this.deps.huddles.pastMember(chatId, hatId) ?? (await this.seat(chatId, hatId));

    return member?.status === 'removed' ? undefined : member;
  }

  /** Asks now, or keeps the question until the expert's current answer is done. */
  private hand(memberThreadId: string, question: Question) {
    if (this.deps.runs.isBusy(memberThreadId)) {
      this.questions.set(memberThreadId, [...(this.questions.get(memberThreadId) ?? []), question]);
    } else {
      this.deps.ask(memberThreadId, question);
    }
  }

  private async seat(chatId: string, hatId: string): Promise<MemberRow | undefined> {
    const { huddles, threads } = this.deps;
    let hat: Hat;
    try {
      hat = this.deps.hatById(hatId, chatId);
    } catch {
      return undefined;
    }

    const parent = await threads.get(chatId);
    if (!parent) {
      return undefined;
    }

    const closed = huddles.create(chatId, huddleCopy.errors.expertQuestions);
    huddles.end(closed.id, '');
    const thread = await threads.create(parent.workspace, parent.model, {
      title: hat.name,
      projectId: parent.projectId,
      parentId: chatId,
      workspaceId: parent.workspaceId,
      mode: 'work',
      permission: parent.permission
    });

    return huddles.addMember(closed.id, thread.id, hat);
  }
}
