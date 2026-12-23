import type { Hat } from '../../shared/huddle/hats';
import { mentionedMembers } from '../../shared/huddle/mentions';
import { copy } from '../../themes/active';
import type { HuddleRunner, HuddleServiceDeps } from './service-core';
import type { HuddleStore, MemberRow } from './store';

export interface ConsultationsDeps {
  huddles: HuddleStore;
  threads: HuddleServiceDeps['threads'];
  runs: HuddleRunner;
  recordUser?: HuddleServiceDeps['recordUser'];
  /** Finds an expert, or throws an error that lists the ones there are. */
  hatById: (id: string, chatId: string) => Hat;
  /** Recent visible chat turns this expert missed since it last spoke. */
  recentChat?: (chatId: string, member: MemberRow) => string;
  /** Starts the expert's run with the user's question and optional missed room context. */
  ask: (memberThreadId: string, question: string, recentChat?: string) => void;
  /** The user now waits for this expert to answer. */
  awaitReply: (chatId: string, memberThreadIds: string[]) => void;
}

/** The user talking to one expert while no Huddle session runs, and an expert suggesting a session out of such a talk. */
export class Consultations {
  /** Questions to an expert that was still answering, in order, until its run ends. */
  private questions = new Map<string, { text: string; recentChat: string }[]>();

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

  /** Whether the user asked this expert something that waits for its current answer. */
  hasQuestionFor(memberThreadId: string): boolean {
    return this.questions.has(memberThreadId);
  }

  /**
   * A question to one expert while no Huddle session runs. The expert answers in its own thread, in the chat, and nothing else starts: a
   * question to one expert is not a reason for a Huddle session. The facilitator is not woken. An expert this chat never had gets a thread
   * kept in a closed huddle that shows nothing, so it is the same expert at the next question. False when there is no such expert.
   */
  consult(chatId: string, hatId: string, text: string): boolean {
    const { huddles, recordUser, runs, awaitReply, ask } = this.deps;
    if (huddles.active(chatId)) {
      return false;
    }

    const member = huddles.pastMember(chatId, hatId) ?? this.seat(chatId, hatId);
    if (!member || member.status === 'removed') {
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
    // Still answering the last question: this one waits and goes in as soon as that answer is done.
    if (runs.isBusy(member.threadId)) {
      this.questions.set(member.threadId, [...(this.questions.get(member.threadId) ?? []), { text: question, recentChat }]);
    } else {
      ask(member.threadId, question, recentChat || undefined);
    }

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
      throw new Error(copy.system.huddle.running);
    }

    const names = experts.map((expert) => expert.trim()).filter(Boolean);
    if (!names.length || !goal.trim()) {
      throw new Error('Give the goal and the experts to bring in.');
    }

    const text = `[Huddle] ${member.name}, who the user is talking to, suggests a Huddle session. Title: ${title.trim() || 'untitled'}. Goal: ${goal.trim()}. Experts it wants: ${names.join(', ')}. Pick them from the list the huddle_experts tool gives, and give ${member.name} a first take if it should join. If it fits what the user asked, start it with the huddle_start tool (the user approves) and say nothing else; if two experts are not needed, do not start one.`;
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

    // Questions that came in while an expert was answering go in now, as one.
    const questions = this.questions.get(threadId);
    if (questions) {
      this.questions.delete(threadId);
      const recentChat = questions.find((entry) => entry.recentChat)?.recentChat;
      this.deps.ask(threadId, questions.map((entry) => entry.text).join('\n\n'), recentChat || undefined);
    }

    return !!questions;
  }

  /** A thread for an expert the chat never had, kept in a huddle that is closed from the start: no marker, no roster, no brief. */
  private seat(chatId: string, hatId: string): MemberRow | undefined {
    const { huddles, threads } = this.deps;
    let hat: Hat;
    try {
      hat = this.deps.hatById(hatId, chatId);
    } catch {
      return undefined;
    }

    const parent = threads.get(chatId);
    if (!parent) {
      return undefined;
    }

    const closed = huddles.create(chatId, copy.system.huddle.expertQuestions);
    huddles.end(closed.id, '');
    const thread = threads.create(parent.workspace, parent.model, {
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
