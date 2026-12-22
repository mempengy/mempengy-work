import { sendMessage, stateOf } from '@/agent';
import { api } from '@/api';
import { notice } from '@/state';
import { copy } from '../../../../themes/active';
import { mentionMembersInComment } from '../../huddle/mention';
import { personaName } from '../../state';
import { commentsOpen, focusedComment, loadComments } from './store';

type NewComment = { id: string; doc: number; quote: string; body: string; isAsking: boolean; onAdded: () => void };

/** Stores a comment, opens its thread and, when asked to, has the agent respond. */
export async function addComment({ id, doc, quote, body, isAsking, onAdded }: NewComment) {
  const comment = await api.comments.add(id, doc, quote, body);
  mentionMembersInComment(id, comment.id, body);
  await loadComments(id, doc);
  commentsOpen.value = true;
  focusedComment.value = comment.id;
  onAdded();
  if (isAsking && (stateOf(id).status === 'running' || stateOf(id).status === 'approval')) {
    notice.value = copy.editor.comments.busy(personaName());
  } else if (isAsking) {
    void sendMessage(copy.editor.comments.ask(comment.id, quote.slice(0, 200), comment.body));
  }
}
