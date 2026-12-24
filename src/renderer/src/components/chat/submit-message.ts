import { movePending, pendingOf, releasePending } from '@/attachments';
import { clearQuotes, quotesOf, setQuotes, withQuotes } from '@/quotes';
import { submitMessage } from '@/agent';
import { materializeDraftThread, notice } from '@/state';
import { ipcErrorMessage } from '@/lib/errors';
import { copy } from '../../../../themes/active';
import { chatSlots } from '../../chat-slots';

/**
 * Hands what is in the composer, with its quotes and attachments, to the main process, which decides who it is for. False when it was
 * not taken: the composer then keeps everything, for the user to send again.
 */
export async function submitDraft(openId: string | null, key: string, draft: string): Promise<boolean> {
  const quoted = quotesOf(key);
  const text = withQuotes(draft.trim(), quoted);
  const attachments = pendingOf(key).map((attached) => attached.att);
  try {
    const created = openId ? null : await materializeDraftThread();
    const id = openId ?? created?.id;
    if (!id) {
      return false;
    }

    if (!openId) {
      movePending(key, id);
      clearQuotes(key);
    }

    const outcome = await submitMessage(id, text, attachments);
    chatSlots.onSubmitted?.(id);
    if (outcome === 'queueFull') {
      notice.value = copy.chat.errors.queueFull;
    }

    if (outcome === 'queueFull' || outcome === 'notSent') {
      setQuotes(id, quoted); // opening the new chat cleared them

      return false;
    }

    releasePending(id, attachments);
    if (quotesOf(id) === quoted || quotesOf(key) === quoted) {
      clearQuotes(id);
      clearQuotes(key);
    }

    return true;
  } catch (e) {
    notice.value = ipcErrorMessage(e);

    return false;
  }
}
