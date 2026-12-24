import { api } from '@/api';
import { notice } from '@/state';
import type { QuoteAnchor } from '../../../../shared/quote-anchor';
import type { SlideSpotPick } from '../../../../shared/slide-pin';
import { commentsDocked, loadComments, selectComment, showComments } from './store';

type NewComment = { id: string; doc: number; quote: string; anchor?: QuoteAnchor; spot?: SlideSpotPick; body: string; onAdded: () => void };

/** Stores a comment and opens its thread. Whoever it mentions is asked by the app. A refusal is said, and keeps what was typed. */
export async function addComment({ id, doc, quote, anchor, spot, body, onAdded }: NewComment) {
  try {
    const comment = await api.comments.add(id, doc, { quote, anchor, spot }, body);
    await loadComments(id, doc);
    // Over a narrow pane the list would cover the puck, whose own card shows the thread.
    if (!spot?.at || commentsDocked.peek()) {
      showComments();
    }

    selectComment(comment.id);
    onAdded();
  } catch (e) {
    notice.value = e instanceof Error ? e.message : String(e);
  }
}
