import { movePending, pendingOf, releasePending } from '@/attachments';
import { clearQuotes, quotesOf, withQuotes } from '@/quotes';
import { submitMessage } from '@/agent';
import { materializeDraftThread, notice, focusedNewChat } from '@/state';
import { draftPlace } from '../../state/drafts';
import { placeOf } from '../../state/library';
import { ipcErrorMessage } from '@/lib/errors';
import { copy } from '@mempengy/themes/active';
import { chatSlots } from '../../chat-slots';
import { ConnectionLost } from '@mempengy/shared/transport';
import { workspaceStarting } from '@/tool-drafts';
import { composerKeyFor } from '@/pane-context';

/** Says why a message was not taken, unless the chat itself says that its session failed because the connection was lost. */
function tellFailure(error: unknown, threadId: string | null): void {
  const isShownInChat = !!threadId && workspaceStarting.value[threadId]?.phase === 'failed';
  if (!(error instanceof ConnectionLost && isShownInChat)) {
    notice.value = ipcErrorMessage(error);
  }
}

async function createChat(draft: string): Promise<string | undefined> {
  const created = await materializeDraftThread(draft);

  return created?.id;
}

/**
 * Hands what is in the composer, with its quotes and attachments, to the main process, which decides who it is for.
 * Clears the composer via `onHandedOff` as soon as the chat exists so the user can type consecutive messages while a session starts.
 */
export async function submitDraft(openId: string | null, key: string, draft: string, onHandedOff?: (threadId: string) => void): Promise<boolean> {
  const quoted = quotesOf(key);
  const text = withQuotes(draft.trim(), quoted);
  const attachments = pendingOf(key).map((attached) => attached.att);
  const place = openId ? placeOf(openId) : draftPlace(focusedNewChat());
  if (attachments.some((attachment) => placeOf(attachment.id) !== place)) {
    notice.value = copy.chat.errors.attachmentPlace;

    return false;
  }

  let sentTo = openId;
  try {
    const id = openId ?? (await createChat(draft));
    if (!id) {
      return false;
    }

    sentTo = id;
    const sentKey = composerKeyFor(key, id);
    if (!openId) {
      movePending(key, sentKey);
      clearQuotes(key);
    }

    releasePending(sentKey, attachments);
    clearQuotes(sentKey);
    clearQuotes(key);
    onHandedOff?.(id);

    const outcome = await submitMessage(id, text, attachments);
    chatSlots.onSubmitted?.(id);
    if (outcome === 'queueFull') {
      notice.value = copy.chat.errors.queueFull;

      return false;
    }

    if (outcome === 'notSent') {
      return false;
    }

    return true;
  } catch (e) {
    tellFailure(e, sentTo);

    return false;
  }
}
