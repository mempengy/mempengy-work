import { movePending, pendingOf, releasePending } from '@/attachments';
import { clearQuotes, quotesOf, setQuotes, withQuotes } from '@/quotes';
import { submitMessage } from '@/agent';
import { materializeDraftThread, notice, focusedNewChat } from '@/state';
import { draftPlace } from '../../state/drafts';
import { placeOf } from '../../state/library';
import { ipcErrorMessage } from '@/lib/errors';
import { copy } from '../../../../themes/active';
import { chatSlots } from '../../chat-slots';
import { composerKeyFor } from '@/pane-context';

/**
 * Hands what is in the composer, with its quotes and attachments, to the main process, which decides who it is for. False when it was
 * not taken: the composer then keeps everything, for the user to send again.
 */
export async function submitDraft(openId: string | null, key: string, draft: string): Promise<boolean> {
  const quoted = quotesOf(key);
  const text = withQuotes(draft.trim(), quoted);
  const attachments = pendingOf(key).map((attached) => attached.att);
  const place = openId ? placeOf(openId) : draftPlace(focusedNewChat());
  if (attachments.some((attachment) => placeOf(attachment.id) !== place)) {
    notice.value = copy.chat.errors.attachmentPlace;

    return false;
  }

  try {
    const created = openId ? null : await materializeDraftThread();
    const id = openId ?? created?.id;
    if (!id) {
      return false;
    }

    const sentKey = composerKeyFor(key, id);
    if (!openId) {
      movePending(key, sentKey);
      clearQuotes(key);
    }

    const outcome = await submitMessage(id, text, attachments);
    chatSlots.onSubmitted?.(id);
    if (outcome === 'queueFull') {
      notice.value = copy.chat.errors.queueFull;
    }

    if (outcome === 'queueFull' || outcome === 'notSent') {
      setQuotes(sentKey, quoted); // opening the new chat cleared them

      return false;
    }

    releasePending(sentKey, attachments);
    if (quotesOf(sentKey) === quoted || quotesOf(key) === quoted) {
      clearQuotes(sentKey);
      clearQuotes(key);
    }

    return true;
  } catch (e) {
    notice.value = ipcErrorMessage(e);

    return false;
  }
}
