import { askedComment, askMessage, withAlsoAsked } from '../shared/comment-asks';
import { mentionedNames, unanswered } from '../shared/comment-rules';
import type { Block } from '../shared/transcript';
import type { QuoteAnchor } from '../shared/quote-anchor';
import { copy } from '../themes/active';
import type { CommentStore } from './comments';
import type { MessageSubmission } from './message-submission';
import type { RunHooks, TurnOutcome } from './run-hooks';

export interface CommentAsksDeps {
  comments: Pick<CommentStore, 'add' | 'reply' | 'list'>;
  submission: Pick<MessageSubmission, 'canDeliver' | 'deliver'>;
  hooks: Pick<RunHooks, 'onComment' | 'checkComment'>;
  personaName: () => string;
  /** The chat's transcript as it stands. */
  blocks: (threadId: string) => Block[];
}

/** The user's comments and replies: each is stored, and goes to those it mentions and to nobody else. */
export class CommentAsks {
  constructor(private deps: CommentAsksDeps) {}

  add(threadId: string, docId: number, passage: { quote: string; anchor?: QuoteAnchor }, body: string) {
    this.check(threadId, body);
    const comment = this.deps.comments.add(threadId, docId, { ...passage, body, author: 'user' });
    this.ask(threadId, { id: comment.id, quote: comment.quote, body });

    return comment;
  }

  reply(threadId: string, parentId: number, body: string) {
    this.check(threadId, body);
    const reply = this.deps.comments.reply(threadId, parentId, body, 'user');
    const quote = this.deps.comments.list(threadId).find((comment) => comment.id === parentId)?.quote;
    this.ask(threadId, { id: parentId, quote, body });

    return reply;
  }

  /** Sends the user's latest request in a thread to the chat's agent again, after a run that did not finish. */
  retry(threadId: string, commentId: number) {
    const name = this.deps.personaName();
    const thread = this.threadOf(threadId, commentId);
    const request = [...thread].reverse().find((entry) => entry.author === 'user' && mentionedNames(entry.body, [name]).length > 0);
    if (request) {
      this.check(threadId, request.body);
      this.deps.submission.deliver(threadId, askMessage({ id: commentId, quote: thread[0].quote, body: request.body }));
    }
  }

  /** The answer belongs in the thread: one the agent only said in the chat is put there for it. */
  turnEnded(threadId: string, outcome: TurnOutcome) {
    if (outcome !== 'done') {
      return;
    }

    const blocks = this.deps.blocks(threadId);
    const request = [...blocks].reverse().find((block) => block.kind === 'user');
    const commentId = request?.kind === 'user' ? askedComment(request.text) : null;
    const answer = [...blocks.slice(request ? blocks.indexOf(request) + 1 : 0)].reverse().find((block) => block.kind === 'text');
    if (commentId === null || answer?.kind !== 'text' || !answer.text.trim()) {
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
      this.deps.comments.reply(threadId, commentId, answer.text, 'persona');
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

    this.deps.hooks.checkComment?.(threadId, body);
  }

  private ask(threadId: string, asked: { id: number; quote?: string; body: string }) {
    const experts = this.deps.hooks.onComment?.(threadId, asked.id, asked.body) ?? [];
    if (this.isForPersona(asked.body)) {
      this.deps.submission.deliver(threadId, withAlsoAsked(askMessage(asked), experts));
    }
  }
}
