import type { Comment } from '@mempengy/shared/ipc';
import type { Actor } from '@mempengy/shared/actor';
import { wordsOfAnchor } from './file-engine';

/** The model reads an author as user or agent; the persona and huddle members are both the agent. */
const who = (actor: Actor) => (actor === 'user' ? 'user' : 'agent');

/** The open comment threads among a chat's comments as text for the model, each with the document it is on. */
export function describeOpenComments(all: Comment[], titles: Map<number, string> = new Map()): string {
  const open = all.filter((comment) => comment.parentId === null && !comment.resolved);
  if (!open.length) {
    return 'There are no open comments.';
  }

  return open
    .map((thread) => {
      const replies = all.filter((comment) => comment.parentId === thread.id).map((comment) => `    ${who(comment.author)}: ${comment.body}`);
      const doc = thread.docId ? ` [artifact #${thread.docId}${titles.get(thread.docId) ? ` "${titles.get(thread.docId)}"` : ''}]` : '';
      const pinned = thread.pin ? (wordsOfAnchor(thread.pin)?.line ?? '') : '';

      return `#${thread.id}${doc} on "${thread.quote}"${pinned ? `\n  ${pinned}` : ''}\n  ${who(thread.author)}: ${thread.body}${replies.length ? `\n${replies.join('\n')}` : ''}`;
    })
    .join('\n\n');
}
