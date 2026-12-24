import { api } from '@/api';
import { notice } from '@/state';
import type { QuoteAnchor } from '../../../../shared/quote-anchor';
import { loadComments, selectComment, showComments } from './store';

type NewComment = { id: string; doc: number; quote: string; anchor?: QuoteAnchor; body: string; onAdded: () => void };

/** Stores a comment and opens its thread. Whoever it mentions is asked by the app. A refusal is said, and keeps what was typed. */
export async function addComment({ id, doc, quote, anchor, body, onAdded }: NewComment) {
  try {
    const comment = await api.comments.add(id, doc, { quote, anchor }, body);
    await loadComments(id, doc);
    showComments();
    selectComment(comment.id);
    onAdded();
  } catch (e) {
    notice.value = e instanceof Error ? e.message : String(e);
  }
}
