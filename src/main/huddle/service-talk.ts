import { memberActor, memberIdOf, type Actor } from '../../shared/actor';
import { MENTION_DEPTH_LIMIT } from '../../shared/huddle/hats';
import { consultRequest } from './prompts';
import type { MessageRow } from './store';
import { copy } from '../../themes/active';
import { HuddleEnding } from './service-ending';

/** What members, the facilitator and the user say to each other. */
export class HuddleTalk extends HuddleEnding {
  /** The facilitator moderates: a short message of its own to one member, sent in its name. */
  direct(threadId: string, name: string, text: string): void {
    const huddle = this.d.huddles.active(threadId);
    if (!huddle) {
      throw new Error(copy.system.huddle.none);
    }

    const member = this.d.huddles.memberByName(huddle.id, name);
    if (!member) {
      throw new Error(`There is no member named "${name}". Members: ${this.names(huddle.id)}.`);
    }

    const body = text.trim();
    if (!body) {
      throw new Error('A message needs some text.');
    }

    this.send(
      huddle.id,
      {
        from: 'persona',
        to: member.threadId,
        rootId: null,
        artifactId: null,
        quote: '',
        body: `[Huddle] ${this.d.personaName()}, the facilitator, says to you:\n${body}`,
        depth: 0
      },
      [member.threadId]
    );
  }

  /** The user speaks to one member: its words arrive as the user's own, in its thread. */
  tell(threadId: string, name: string, text: string): void {
    const huddle = this.d.huddles.active(threadId);
    if (!huddle) {
      throw new Error('This chat has no huddle.');
    }

    const member = this.d.huddles.memberByName(huddle.id, name);
    if (!member) {
      throw new Error(`There is no member named "${name}".`);
    }

    const body = text.trim();
    if (!body) {
      return;
    }

    this.awaitReply(threadId, [member.threadId]);
    this.send(huddle.id, { from: 'user', to: member.threadId, rootId: null, artifactId: null, quote: '', body, depth: 0 }, [member.threadId]);
  }

  /**
   * The user speaks to experts by name: the message shows in the chat as theirs and goes to those experts only. The facilitator is
   * not woken; it reads the exchange at its next turn.
   */
  say(threadId: string, names: string[], text: string): void {
    const huddle = this.d.huddles.active(threadId);
    if (!huddle) {
      throw new Error(copy.system.huddle.none);
    }

    const members = names.map((name) => {
      const member = this.d.huddles.memberByName(huddle.id, name);
      if (!member) {
        throw new Error(`There is no member named "${name}".`);
      }

      return member;
    });
    const body = text.trim();
    if (!body || !members.length) {
      return;
    }

    this.d.recordUser?.(threadId, body); // it names them with @, so the bubble needs no mark
    this.awaitReply(
      threadId,
      members.map((member) => member.threadId)
    );
    for (const member of members) {
      this.send(huddle.id, { from: 'user', to: member.threadId, rootId: null, artifactId: null, quote: '', body, depth: 0 }, [member.threadId]);
    }
  }

  /**
   * A question to one expert while no Huddle session runs. The expert answers in its own thread, in the chat, and nothing else starts: a
   * question to one expert is not a reason for a Huddle session. The facilitator is not woken. An expert this chat never had gets a thread
   * kept in a closed huddle that shows nothing, so it is the same expert at the next question. False when there is no such expert.
   */
  consult(threadId: string, hatId: string, text: string): boolean {
    if (this.d.huddles.active(threadId)) {
      return false;
    }

    const member = this.d.huddles.pastMember(threadId, hatId) ?? this.seat(threadId, hatId);
    if (!member || member.status === 'removed') {
      return false;
    }

    const body = text.trim();
    if (!body) {
      return true;
    }

    // A message that names the expert with @ says who it is for; one that does not (the user is talking to it) gets a "Reply to" mark.
    const named = new RegExp(`(^|[^\\w-])@${member.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w-])`, 'i').test(body);
    this.d.recordUser?.(threadId, body, named ? undefined : member.name, member.hatId); // the hat is kept so a rewind can put the focus back
    this.d.huddles.setFocus(threadId, member.hatId);
    this.awaitReply(threadId, [member.threadId]);
    // Still answering the last question: this one waits and goes in as soon as that answer is done.
    if (this.d.runs.isBusy(member.threadId)) {
      this.consultWaiting.set(member.threadId, [...(this.consultWaiting.get(member.threadId) ?? []), body]);

      return true;
    }

    this.askConsulted(member.threadId, body);

    return true;
  }

  /**
   * An expert answering a follow-up asks the facilitator to propose a Huddle session. The facilitator is woken with the suggestion (or when
   * its current run ends) and starts it with huddle_start, which the user approves.
   */
  suggest(memberThreadId: string, title: string, goal: string, experts: string[]) {
    const member = this.member(memberThreadId);
    const huddle = member && this.d.huddles.get(member.huddleId);
    if (!member || !huddle || huddle.status !== 'ended') {
      throw new Error('Only an expert answering a follow-up can suggest a Huddle session.');
    }

    if (this.d.huddles.active(huddle.threadId)) {
      throw new Error(copy.system.huddle.running);
    }

    const list = experts.map((e) => e.trim()).filter(Boolean);
    if (!list.length || !goal.trim()) {
      throw new Error('Give the goal and the experts to bring in.');
    }

    const text = `[Huddle] ${member.name}, who the user is talking to, suggests a Huddle session. Title: ${title.trim() || 'untitled'}. Goal: ${goal.trim()}. Experts it wants: ${list.join(', ')}. Pick them from huddle_experts, and give ${member.name} a first take if it should join. If it fits what the user asked, start it with huddle_start (the user approves) and say nothing else; if two experts are not needed, do not start one.`;
    if (this.d.runs.isBusy(huddle.threadId)) {
      this.suggestions.set(huddle.threadId, [...(this.suggestions.get(huddle.threadId) ?? []), text]);
    } else {
      this.d.runs.start(huddle.threadId, text);
    }
  }

  protected askConsulted(memberThreadId: string, body: string) {
    this.answeringUser.add(memberThreadId);
    this.depthOf.set(memberThreadId, 0);
    const who = this.nameOf('user');
    this.d.runs.start(memberThreadId, consultRequest(who === 'You' ? copy.system.huddle.theUser : who, body));
  }

  // The members' calls

  /** A message to the floor: the facilitator always gets it; members named in `mentions` get it too. */
  post(threadId: string, text: string, mentions: string[] = []): MessageRow {
    const me = this.requireMember(threadId);
    const huddle = this.d.huddles.get(me.huddleId)!;
    const body = text.trim();
    if (!body) {
      throw new Error('A message needs some text.');
    }

    // An answer to the user goes to the user (the chat shows it) and waits quietly for the facilitator; only the experts it names are woken.
    const toUser = this.answeringUser.delete(me.threadId);
    const recipients = toUser ? [] : [huddle.threadId];
    for (const name of mentions) {
      const member = this.d.huddles.memberByName(huddle.id, name);
      if (!member) {
        throw new Error(`There is no member named "${name}". Members: ${this.names(huddle.id)}.`);
      }

      if (member.threadId !== me.threadId) {
        recipients.push(member.threadId);
      }
    }

    return this.send(
      huddle.id,
      { from: memberActor(me.threadId), to: null, rootId: null, artifactId: null, quote: '', body, depth: this.depthOf.get(me.threadId) ?? 0 },
      recipients,
      toUser ? [huddle.threadId] : []
    );
  }

  /** Asks one member a question, in a new thread. With an artifact and a quote, also leaves a comment on that passage. */
  /** Whether members take their first turn without the others' posts (the default). */
  blindRound(): boolean {
    return this.options.blindRound;
  }

  ask(threadId: string, name: string, question: string, { artifactId, quote }: { artifactId?: number; quote?: string } = {}): MessageRow {
    const me = this.requireMember(threadId);
    const huddle = this.d.huddles.get(me.huddleId)!;
    const target = this.d.huddles.memberByName(huddle.id, name);
    if (!target) {
      throw new Error(`There is no member named "${name}". Members: ${this.names(huddle.id)}.`);
    }

    if (target.threadId === me.threadId) {
      throw new Error('You cannot ask yourself. Ask another member, or post to the floor with huddle_post.');
    }

    const depth = (this.depthOf.get(me.threadId) ?? 0) + 1;
    if (depth > MENTION_DEPTH_LIMIT) {
      throw new Error('This exchange has gone too deep. Post to the floor with huddle_post so the facilitator can decide.');
    }

    const body = question.trim();
    if (!this.options.directThreads) {
      return this.send(
        huddle.id,
        {
          from: 'persona',
          to: null,
          rootId: null,
          artifactId: null,
          quote: '',
          body: `[Huddle] ${this.nameOf(memberActor(me.threadId))} wants to ask ${target.name}: ${body}`,
          depth: 0
        },
        [huddle.threadId]
      );
    }

    const commentId =
      artifactId && quote
        ? this.d.comments.add(huddle.threadId, artifactId, { quote, body: `@${target.name} ${body}`, author: memberActor(me.threadId) }).id
        : null;

    return this.send(
      huddle.id,
      { from: memberActor(me.threadId), to: target.threadId, rootId: null, artifactId: artifactId ?? null, quote: quote ?? '', body, depth, commentId },
      [target.threadId]
    );
  }

  /** Replies in a member-to-member thread, up to its limit. A thread that fills is reported to the facilitator. */
  reply(threadId: string, rootId: number, text: string): MessageRow {
    const me = this.requireMember(threadId);
    const huddle = this.d.huddles.get(me.huddleId)!;
    const root = this.d.huddles.message(rootId);
    if (!root || root.huddleId !== huddle.id) {
      throw new Error(`There is no thread ${rootId} in this Huddle session.`);
    }

    if (this.d.huddles.threadLength(root.id) >= this.options.threadLimit) {
      throw new Error(`Thread ${root.id} has reached its limit. If you still disagree, say so in one huddle_post to the facilitator.`);
    }

    const body = text.trim();
    if (!body) {
      throw new Error('A reply needs some text.');
    }

    const myActor = memberActor(me.threadId);
    const partner = root.from === myActor ? root.to! : (memberIdOf(root.from) ?? huddle.threadId);
    const row = this.send(
      huddle.id,
      { from: myActor, to: partner, rootId: root.id, artifactId: null, quote: '', body, depth: (this.depthOf.get(me.threadId) ?? 0) + 1 },
      [partner]
    );
    // A thread that started on a document comment answers on that comment, as the member.
    if (root.commentId) {
      this.d.comments.reply(huddle.threadId, root.commentId, body, myActor);
    }

    const messages = this.d.huddles.thread(root.id);
    if (messages.length >= this.options.threadLimit) {
      if (root.commentId) {
        this.d.comments.resolve(huddle.threadId, root.commentId, true);
      }

      const other = this.nameOf(memberActor(partner) as Actor);
      const last = messages
        .slice(-2)
        .map((message) => `${this.nameOf(message.from as Actor)}: ${message.body}`)
        .join('\n');
      this.send(
        huddle.id,
        {
          from: 'persona',
          to: huddle.threadId,
          rootId: null,
          artifactId: null,
          quote: '',
          body: `[Huddle] Thread ${root.id} between ${this.nameOf(root.from as Actor)} and ${other} is full. Last two messages:\n${last}`,
          depth: 0
        },
        [huddle.threadId]
      );
    }

    return row;
  }

  /** The user mentioned a member in a comment: the member hears it in the huddle and answers on that comment thread. */
  mentionInComment(threadId: string, name: string, commentId: number): void {
    const huddle = this.d.huddles.active(threadId);
    if (!huddle) {
      return;
    }

    const member = this.d.huddles.memberByName(huddle.id, name);
    if (!member) {
      return;
    }

    const comment = this.d.comments.list(threadId).find((candidate) => candidate.id === commentId);
    if (!comment) {
      throw new Error(`There is no comment #${commentId}.`);
    }

    const body = `[Huddle] The user mentioned you in comment thread #${commentId} on "${comment.quote.slice(0, 200)}": ${comment.body}\nAnswer with artifact_comment_reply id ${commentId}.`;
    this.send(huddle.id, { from: 'persona', to: member.threadId, rootId: null, artifactId: null, quote: '', body, depth: 0 }, [member.threadId]);
  }
}
