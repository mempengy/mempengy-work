import { movePending, pending, releasePending } from '@/attachments';
import { clearQuotes, quotes, withQuotes } from '@/quotes';
import { submitMessage } from '@/agent';
import { materializeDraftThread, notice } from '@/state';
import { ipcErrorMessage } from '@/lib/errors';
import { copy } from '../../../../themes/active';
import { loadFocus } from '../../huddle/api';

/**
 * Hands what is in the composer, with its quotes and attachments, to the main process, which decides who it is for. False when it was
 * not taken: the composer then keeps everything, for the user to send again.
 */
export async function submitDraft(openId: string | null, draft: string): Promise<boolean> {
  const quoted = quotes.value;
  const text = withQuotes(draft.trim(), quoted);
  const attachments = pending.value.map((attached) => attached.att);
  try {
    const created = openId ? null : await materializeDraftThread();
    const id = openId ?? created?.id;
    if (!id) {
      return false;
    }

    if (!openId) {
      movePending(null, id);
    }

    const outcome = await submitMessage(id, text, attachments);
    void loadFocus(id); // the message may have changed who the user is talking to
    if (outcome === 'queueFull') {
      notice.value = copy.chat.errors.queueFull;
    }

    if (outcome === 'queueFull' || outcome === 'notSent') {
      quotes.value = quoted; // opening the new chat cleared them

      return false;
    }

    releasePending(id, attachments);
    if (quotes.value === quoted) {
      clearQuotes();
    }

    return true;
  } catch (e) {
    notice.value = ipcErrorMessage(e);

    return false;
  }
}
