import { agentActor, agentIdOf, withAlsoAsked, type Actor, type AgentEvent } from '@mempengy/shared/feature-api/shared';
import { lineOfAnchor } from '@mempengy/feature-api/main';
import { mentionedMembers } from '@mempengy/shared/features/huddle/common/mentions';
import { huddleCopy } from '@mempengy/shared/features/huddle/copy';
import type { HuddleDelivery } from './delivery';
import { getDepthLimit, getThreadLimit } from './limits';
import { commentMention, facilitatorMessage, HOW_TO_ANSWER, sayWithContext } from './prompts';
import type { HuddleContext } from './runtime';
import type { MessageRow } from './store';

/** What members, the facilitator and the user say to each other inside a running huddle. */
export class HuddleMessaging {
  /** The text of each comment a member is writing now, by tool call. */
  private readonly commentsBeingWritten = new Map<string, string>();

  /** The comments already passed on to whoever they name. */
  private readonly heardComments = new Set<number>();

  constructor(
    private readonly ctx: HuddleContext,
    private readonly delivery: HuddleDelivery
  ) {}

  /**
   * The facilitator moderates: a short message of its own to one member, sent in its name. The chat does not show it; `isForChat` when
   * the member's answer belongs there, as when it passes on what the user asked.
   */
  async direct(
    threadId: string,
    name: string,
    text: string,
    { isForChat = false, commentId }: { isForChat?: boolean; commentId?: number } = {}
  ): Promise<void> {
    const huddle = this.ctx.deps.huddles.active(threadId);
    if (!huddle) {
      throw new Error(huddleCopy.errors.none);
    }

    const member = this.ctx.deps.huddles.memberByName(huddle.id, name);
    if (!member) {
      throw new Error(`There is no member named "${name}". Members: ${this.ctx.names(huddle.id)}.`);
    }

    let body = text.trim();
    if (!body) {
      throw new Error('A message needs some text.');
    }

    if (commentId !== undefined) {
      const comments = await this.ctx.deps.comments.list(threadId);
      const comment = comments.find((candidate) => candidate.id === commentId && candidate.parentId === null);
      if (!comment) {
        throw new Error(`There is no comment thread #${commentId}.`);
      }

      body = `${body}\nComment thread #${commentId} on "${comment.quote.slice(0, 200)}": ${comment.body}`;
    }

    this.delivery.send(
      huddle.id,
      {
        from: 'persona',
        to: member.threadId,
        rootId: null,
        artifactId: null,
        quote: '',
        body: facilitatorMessage(this.ctx.deps.personaName(), body, isForChat, commentId),
        depth: 0
      },
      [member.threadId]
    );
  }

  /** The user speaks to one member: its words arrive as the user's own, in its thread. */
  tell(threadId: string, name: string, text: string): void {
    const huddle = this.ctx.deps.huddles.active(threadId);
    if (!huddle) {
      throw new Error('This chat has no huddle.');
    }

    const member = this.ctx.deps.huddles.memberByName(huddle.id, name);
    if (!member) {
      throw new Error(`There is no member named "${name}".`);
    }

    const body = text.trim();
    if (!body) {
      return;
    }

    this.ctx.awaitReply(threadId, [member.threadId]);
    this.delivery.send(huddle.id, { from: 'user', to: member.threadId, rootId: null, artifactId: null, quote: '', body, depth: 0 }, [member.threadId], {
      asked: body
    });
  }

  /**
   * The user speaks to experts by name: the message shows in the chat as theirs and goes to those experts only. The facilitator is
   * not woken; it reads the exchange at its next turn.
   */
  say(threadId: string, names: string[], text: string): void {
    const huddle = this.ctx.deps.huddles.active(threadId);
    if (!huddle) {
      throw new Error(huddleCopy.errors.none);
    }

    const members = names.map((name) => {
      const member = this.ctx.deps.huddles.memberByName(huddle.id, name);
      if (!member) {
        throw new Error(`There is no member named "${name}".`);
      }

      return member;
    });
    const body = text.trim();
    if (!body || !members.length) {
      return;
    }

    const contexts = new Map(members.map((member) => [member.threadId, this.ctx.recentChatFor(threadId, member, huddle.id)]));
    this.ctx.deps.recordUser?.(threadId, body); // it names them with @, so the bubble needs no mark
    this.ctx.awaitReply(
      threadId,
      members.map((member) => member.threadId)
    );
    for (const member of members) {
      const memberBody = sayWithContext(body, contexts.get(member.threadId));
      this.delivery.send(
        huddle.id,
        { from: 'user', to: member.threadId, rootId: null, artifactId: null, quote: '', body: memberBody, depth: 0 },
        [member.threadId],
        { asked: body }
      );
    }
  }

  /** These experts were brought in by the user's message: what each posts next answers it. */
  expectAnswer(threadId: string, names: string[], text: string): void {
    const huddle = this.ctx.deps.huddles.active(threadId);
    for (const name of huddle ? names : []) {
      const member = this.ctx.deps.huddles.memberByName(huddle!.id, name);
      if (member) {
        this.ctx.answering.set(member.threadId, text.trim());
      }
    }
  }

  /** Hears what members write on documents: a comment is routed once its tool call is over. */
  onEvent(threadId: string, ev: AgentEvent) {
    if (ev.type === 'tool_start' && (ev.call.name === 'artifact_comment_add' || ev.call.name === 'artifact_comment_reply')) {
      this.commentsBeingWritten.set(ev.call.id, String((ev.call.args as { text?: unknown }).text ?? '').trim());
    } else if (ev.type === 'tool_end') {
      const written = this.commentsBeingWritten.get(ev.id);
      this.commentsBeingWritten.delete(ev.id);
      if (written) {
        this.passOnComment(threadId, written);
      }
    }
  }

  /**
   * A message to the floor: the facilitator always gets it; members named with @ in the text or in `mentions` get it too. Posts that wake
   * others make a chain, and past its limit a post wakes nobody: `notWoken` names whom it left out.
   */
  post(threadId: string, text: string, mentions: string[] = []): MessageRow & { notWoken: string[] } {
    const me = this.ctx.requireMember(threadId);
    const huddle = this.ctx.deps.huddles.get(me.huddleId)!;
    const body = text.trim();
    if (!body) {
      throw new Error('A message needs some text.');
    }

    const named = new Map(mentionedMembers(body, this.ctx.deps.huddles.members(huddle.id)).map((member) => [member.threadId, member.name]));
    for (const name of mentions) {
      const member = this.ctx.deps.huddles.memberByName(huddle.id, name);
      if (!member) {
        throw new Error(`There is no member named "${name}". Members: ${this.ctx.names(huddle.id)}.`);
      }

      named.set(member.threadId, member.name);
    }

    named.delete(me.threadId);
    const depth = (this.ctx.depthOf.get(me.threadId) ?? 0) + (named.size ? 1 : 0);
    const isTooDeep = depth > getDepthLimit(this.ctx.deps);

    // An answer to the user goes to the user (the chat shows it) and waits quietly for the facilitator; only the experts it names are woken.
    const toUser = this.ctx.answeringUser.delete(me.threadId);
    const recipients = [...(toUser ? [] : [huddle.threadId]), ...(isTooDeep ? [] : named.keys())];
    const row = this.delivery.send(huddle.id, { from: agentActor(me.threadId), to: null, rootId: null, artifactId: null, quote: '', body, depth }, recipients, {
      quiet: toUser ? [huddle.threadId] : [],
      beforeWaking: () => this.delivery.announceFirstTakes(huddle.id)
    });

    return { ...row, notWoken: isTooDeep ? [...named.values()] : [] };
  }

  /** Asks one member a question, in a new thread. With an artifact and a quote, also leaves a comment on that passage. */
  async ask(threadId: string, name: string, question: string, { artifactId, quote }: { artifactId?: number; quote?: string } = {}): Promise<MessageRow> {
    const me = this.ctx.requireMember(threadId);
    const huddle = this.ctx.deps.huddles.get(me.huddleId)!;
    const target = this.ctx.deps.huddles.memberByName(huddle.id, name);
    if (!target) {
      throw new Error(`There is no member named "${name}". Members: ${this.ctx.names(huddle.id)}.`);
    }

    if (target.threadId === me.threadId) {
      throw new Error('You cannot ask yourself. Ask another member, or post to the floor with the huddle_post tool.');
    }

    const depth = (this.ctx.depthOf.get(me.threadId) ?? 0) + 1;
    if (depth > getDepthLimit(this.ctx.deps)) {
      throw new Error('This exchange has gone too deep. Post to the floor with the huddle_post tool so the facilitator can decide.');
    }

    const body = question.trim();
    if (!this.ctx.options.directThreads) {
      return this.delivery.send(
        huddle.id,
        {
          from: 'persona',
          to: null,
          rootId: null,
          artifactId: null,
          quote: '',
          body: `[Huddle] ${this.ctx.nameOf(agentActor(me.threadId))} wants to ask ${target.name}: ${body}`,
          depth: 0
        },
        [huddle.threadId]
      );
    }

    const addedComment =
      artifactId && quote
        ? await this.ctx.deps.comments.add(huddle.threadId, artifactId, { quote, body: `@${target.name} ${body}`, author: agentActor(me.threadId) })
        : null;
    const commentId = addedComment?.id ?? null;

    return this.delivery.send(
      huddle.id,
      { from: agentActor(me.threadId), to: target.threadId, rootId: null, artifactId: artifactId ?? null, quote: quote ?? '', body, depth, commentId },
      [target.threadId]
    );
  }

  /** Replies in a member-to-member thread, up to its limit. A thread that fills is reported to the facilitator. */
  reply(threadId: string, rootId: number, text: string): MessageRow {
    const me = this.ctx.requireMember(threadId);
    const huddle = this.ctx.deps.huddles.get(me.huddleId)!;
    const root = this.ctx.deps.huddles.message(rootId);
    if (!root || root.huddleId !== huddle.id) {
      throw new Error(`There is no thread ${rootId} in this Huddle session.`);
    }

    if (this.ctx.deps.huddles.threadLength(root.id) >= getThreadLimit(this.ctx.deps, this.ctx.options.threadLimit)) {
      throw new Error(`Thread ${root.id} has reached its limit. If you still disagree, say so in one message to the facilitator with the huddle_post tool.`);
    }

    const body = text.trim();
    if (!body) {
      throw new Error('A reply needs some text.');
    }

    const myActor = agentActor(me.threadId);
    const partner = root.from === myActor ? root.to! : (agentIdOf(root.from) ?? huddle.threadId);
    const row = this.delivery.send(
      huddle.id,
      { from: myActor, to: partner, rootId: root.id, artifactId: null, quote: '', body, depth: (this.ctx.depthOf.get(me.threadId) ?? 0) + 1 },
      [partner]
    );
    // A thread that started on a document comment answers on that comment, as the member.
    if (root.commentId) {
      this.ctx.deps.comments.reply(huddle.threadId, root.commentId, body, myActor);
    }

    const messages = this.ctx.deps.huddles.thread(root.id);
    if (messages.length >= getThreadLimit(this.ctx.deps, this.ctx.options.threadLimit)) {
      if (root.commentId) {
        this.ctx.deps.comments.resolve(huddle.threadId, root.commentId, true);
      }

      const other = this.ctx.nameOf(agentActor(partner) as Actor);
      const last = messages
        .slice(-2)
        .map((message) => `${this.ctx.nameOf(message.from as Actor)}: ${message.body}`)
        .join('\n');
      this.delivery.send(
        huddle.id,
        {
          from: 'persona',
          to: huddle.threadId,
          rootId: null,
          artifactId: null,
          quote: '',
          body: `[Huddle] Thread ${root.id} between ${this.ctx.nameOf(root.from as Actor)} and ${other} is full. Last two messages:\n${last}`,
          depth: 0
        },
        [huddle.threadId]
      );
    }

    return row;
  }

  /** The user mentioned a member in a comment: the member hears it in the huddle and answers on that comment thread. */
  async mentionInComment(threadId: string, name: string, { commentId, others }: { commentId: number; others: string[] }): Promise<void> {
    const huddle = this.ctx.deps.huddles.active(threadId);
    if (!huddle) {
      return;
    }

    const member = this.ctx.deps.huddles.memberByName(huddle.id, name);
    if (!member) {
      return;
    }

    const comments = await this.ctx.deps.comments.list(threadId);
    const comment = comments.find((candidate) => candidate.id === commentId);
    if (!comment) {
      throw new Error(`There is no comment #${commentId}.`);
    }

    const pinned = lineOfAnchor(comment.pin);
    const mention = withAlsoAsked(
      `[Huddle] The user mentioned you in comment thread #${commentId} on "${comment.quote.slice(0, 200)}": ${comment.body}${pinned ? `\n${pinned}` : ''}`,
      others
    );
    const body = `${mention}\n${HOW_TO_ANSWER.comment(commentId)}`;
    this.delivery.send(huddle.id, { from: 'persona', to: member.threadId, rootId: null, artifactId: null, quote: '', body, depth: 0 }, [member.threadId]);
  }

  /**
   * A member named others with @ in a comment: each is woken to answer in that thread. This counts in the chain of mentions, like a
   * post. A call that was refused stored nothing, so there is nothing to find.
   */
  private passOnComment(threadId: string, body: string) {
    const me = this.ctx.member(threadId);
    const huddle = me && this.ctx.deps.huddles.get(me.huddleId);
    if (!me || huddle?.status !== 'running') {
      return;
    }

    const passOn = Promise.resolve(this.ctx.deps.comments.list(huddle.threadId)).then((comments) => {
      const written = comments.filter((comment) => comment.author === agentActor(threadId) && comment.body === body).at(-1);
      if (!written || this.heardComments.has(written.id)) {
        return;
      }

      this.heardComments.add(written.id);
      const depth = (this.ctx.depthOf.get(threadId) ?? 0) + 1;
      const named = mentionedMembers(body, this.ctx.deps.huddles.members(huddle.id)).filter((member) => member.threadId !== threadId);
      if (depth > getDepthLimit(this.ctx.deps)) {
        return;
      }

      const commentId = written.parentId ?? written.id;
      const root = comments.find((comment) => comment.id === commentId);
      const quote = root?.quote ?? '';
      const pinned = lineOfAnchor(root?.pin);
      for (const member of named) {
        const notice = commentMention({ name: me.name, commentId, quote, body, pinned });
        this.delivery.send(huddle.id, { from: 'persona', to: member.threadId, rootId: null, artifactId: null, quote: '', body: notice, depth }, [
          member.threadId
        ]);
      }
    });
    void this.ctx.background.track(passOn);
  }
}
