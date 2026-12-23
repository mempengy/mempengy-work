import { askMessage, withAlsoAsked } from '../shared/comment-asks';
import { mentionedNames } from '../shared/comment-rules';
import type { QuoteAnchor } from '../shared/quote-anchor';
import { copy } from '../themes/active';
import type { CommentStore } from './comments';
import type { MessageSubmission } from './message-submission';
import type { RunHooks } from './run-hooks';

export interface CommentAsksDeps {
  comments: Pick<CommentStore, 'add' | 'reply' | 'list'>;
  submission: Pick<MessageSubmission, 'canDeliver' | 'deliver'>;
  hooks: Pick<RunHooks, 'onComment' | 'checkComment'>;
  personaName: () => string;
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
