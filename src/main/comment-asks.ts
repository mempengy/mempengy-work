import { askedComment, askMessage, withAlsoAsked } from '../shared/comment-asks';
import { mentionedNames, unanswered } from '../shared/comment-rules';
import type { Block } from '../shared/transcript';
import { pinLine } from '../shared/pin-words';
import type { SlidePin } from '../shared/slide-pin';
import { isHuddleLine } from '../shared/huddle/lines';
import type { QuoteAnchor } from '../shared/quote-anchor';
import { copy } from '../themes/active';
import type { CommentStore } from './comments';
import type { MessageSubmission } from './message-submission';
import type { RunHooks, TurnOutcome } from './run-hooks';

export interface CommentAsksDeps {
  comments: Pick<CommentStore, 'add' | 'reply' | 'list' | 'delete'>;
  submission: Pick<MessageSubmission, 'canDeliver' | 'deliver'>;
  hooks: Pick<RunHooks, 'onComment'>;
  personaName: () => string;
  /** The chat's transcript as it stands. */
  blocks: (threadId: string) => Block[];
}

/** A sentence for each expert the agent asked, added or removed, from the tool calls that worked. Empty when it did none of that. */
function whatWasDone(blocks: Block[]): string {
  const lines = blocks.flatMap((block) => {
    if (block.kind !== 'tool' || block.state !== 'done') {
      return [];
    }

    if (block.name === 'huddle_tell') {
      return [copy.editor.comments.didAsk(String(block.args.member))];
    }

    // These two answer in words for the user already: who joined, or who left.
    return (block.name === 'huddle_add' || block.name === 'huddle_remove') && block.output && !block.output.startsWith('Error') ? [block.output] : [];
  });

  return [...new Set(lines)].join(' ');
}

/** The user's comments and replies: each is stored, and goes to those it mentions and to nobody else. */
export class CommentAsks {
  /** The threads the agent was asked in by name and has not finished a turn about, by chat and thread. */
  private pendingAsks = new Set<string>();
  /** The threads whose answer from the agent the user deleted, so that it is not put there again. */
  private dismissedAnswers = new Set<string>();

  constructor(private deps: CommentAsksDeps) {}

  add(threadId: string, docId: number, passage: { quote: string; anchor?: QuoteAnchor; pin?: SlidePin }, body: string) {
    this.check(threadId, body);
    const comment = this.deps.comments.add(threadId, docId, { ...passage, body, author: 'user' });
    this.ask(threadId, { id: comment.id, quote: comment.quote, pin: comment.pin, body });

    return comment;
  }

  reply(threadId: string, parentId: number, body: string) {
    this.check(threadId, body);
    const reply = this.deps.comments.reply(threadId, parentId, body, 'user');
    const root = this.deps.comments.list(threadId).find((comment) => comment.id === parentId);
    this.ask(threadId, { id: parentId, quote: root?.quote, pin: root?.pin, body });

    return reply;
  }

  /** Removes a reply, or a whole thread when `id` is its first comment. */
  delete(threadId: string, id: number) {
    const comment = this.deps.comments.list(threadId).find((candidate) => candidate.id === id);
    if (comment?.author === 'persona' && comment.parentId !== null) {
      this.dismissedAnswers.add(`${threadId}:${comment.parentId}`);
    }

    this.deps.comments.delete(threadId, id);
  }

  /** Sends the user's latest request in a thread to the chat's agent again, after a run that did not finish. */
  retry(threadId: string, commentId: number) {
    const name = this.deps.personaName();
    const thread = this.threadOf(threadId, commentId);
    const request = [...thread].reverse().find((entry) => entry.author === 'user' && mentionedNames(entry.body, [name]).length > 0);
    if (request) {
      this.check(threadId, request.body);
      this.dismissedAnswers.delete(`${threadId}:${commentId}`);
      this.deps.submission.deliver(threadId, askMessage({ id: commentId, quote: thread[0].quote, pin: thread[0].pin, body: request.body }));
    }
  }

  /**
   * The answer belongs in the thread: one the agent only said in the chat is put there for it. An agent that asked experts and said
   * nothing anywhere gets one written from what it did, on the first turn that ends after the request.
   */
  turnEnded(threadId: string, outcome: TurnOutcome) {
    if (outcome !== 'done') {
      return;
    }

    const blocks = this.deps.blocks(threadId);
    // What a Huddle session tells the agent is not the user speaking: the request is still the one before it.
    const request = [...blocks].reverse().find((block) => block.kind === 'user' && !isHuddleLine(block.text));
    const commentId = request?.kind === 'user' ? askedComment(request.text) : null;
    if (!request || commentId === null) {
      return;
    }

    const since = blocks.slice(blocks.indexOf(request) + 1);
    const said = [...since].reverse().find((block) => block.kind === 'text');
    const wasPending = this.pendingAsks.delete(`${threadId}:${commentId}`);
    const answer = (said?.kind === 'text' && said.text.trim()) || (wasPending ? whatWasDone(since) : '');
    if (!answer || this.dismissedAnswers.has(`${threadId}:${commentId}`)) {
      return;
    }

    const name = this.deps.personaName();
    const entries = this.threadOf(threadId, commentId).map((entry) => ({
      id: entry.id,
      isUser: entry.author === 'user',
      authorName: entry.author === 'persona' ? name : entry.author,
      body: entry.body
    }));
    if (unanswered(entries, [name]).size > 0) {
      this.deps.comments.reply(threadId, commentId, answer, 'persona');
    }
  }

  /** The thread's first comment and its replies; empty once it is deleted. */
  private threadOf(threadId: string, commentId: number) {
    return this.deps.comments.list(threadId).filter((comment) => comment.id === commentId || comment.parentId === commentId);
  }

  private isForPersona(body: string): boolean {
    return mentionedNames(body, [this.deps.personaName()]).length > 0;
  }

  /** Throws before anything is stored, so that a refused comment can be sent again without appearing twice. */
  private check(threadId: string, body: string) {
    if (this.isForPersona(body) && !this.deps.submission.canDeliver(threadId)) {
      throw new Error(copy.chat.errors.queueFull);
    }
  }

  private ask(threadId: string, asked: { id: number; quote?: string; pin?: SlidePin | null; body: string }) {
    const experts = this.deps.hooks.onComment?.(threadId, asked.id, asked.body, asked.pin ? pinLine(asked.pin) : '') ?? [];
    if (this.isForPersona(asked.body)) {
      this.dismissedAnswers.delete(`${threadId}:${asked.id}`);
      this.pendingAsks.add(`${threadId}:${asked.id}`);
      this.deps.submission.deliver(threadId, withAlsoAsked(askMessage(asked), experts));
    }
  }
}
