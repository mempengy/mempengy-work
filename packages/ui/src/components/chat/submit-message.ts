import type { Attachment } from '@mempengy/shared/attachments';
import type { SubmitResult } from '@mempengy/shared/ipc';
import { batch } from '@preact/signals-react';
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
import { addPendingBubble, movePendingBubbles, removePendingBubble, type PendingBubble } from '@/session-progress';
import { composerKeyFor } from '@/pane-context';

/** Says why a message was not taken, unless the chat itself says that its session failed because the connection was lost. */
function tellFailure(error: unknown, threadId: string | null): void {
  const isShownInChat = !!threadId && workspaceStarting.value[threadId]?.phase === 'failed';
  if (!(error instanceof ConnectionLost && isShownInChat)) {
    notice.value = ipcErrorMessage(error);
  }
}

async function createChat(draft: string, onBeforeActivate?: (threadId: string) => void): Promise<string | undefined> {
  const created = await materializeDraftThread(draft, onBeforeActivate);

  return created?.id;
}

export interface SubmitDraftCallbacks {
  /** Called immediately on a new-chat send so the composer clears as the view switches to the conversation. */
  onImmediateClear?: () => void;
  /** Called if creating the new chat failed, to put the user's unsent text back in the composer. */
  onRestoreDraft?: () => void;
  /** Called once the chat exists and the message has been handed off so the user can send consecutive messages. */
  onHandedOff?: (threadId: string) => void;
}

function startOptimisticDraft(key: string, text: string, attachments: Attachment[], onImmediateClear?: () => void): PendingBubble {
  let bubble!: PendingBubble;
  // Switch to the conversation screen on this frame with the user's bubble already shown, while `threads:create` runs.
  batch(() => {
    bubble = addPendingBubble(key, { text, attachments, at: Date.now() });
    releasePending(key, attachments);
    clearQuotes(key);
    onImmediateClear?.();
  });

  return bubble;
}

function finishOutcome(outcome: SubmitResult): boolean {
  if (outcome === 'queueFull') {
    notice.value = copy.chat.errors.queueFull;

    return false;
  }

  return outcome !== 'notSent';
}

/**
 * Hands what is in the composer, with its quotes and attachments, to the main process, which decides who it is for.
 * Switches a new chat to the conversation view immediately (before `threads:create` finishes), then hands off once the chat exists.
 */
export async function submitDraft(openId: string | null, key: string, draft: string, callbacks: SubmitDraftCallbacks = {}): Promise<boolean> {
  const { onImmediateClear, onRestoreDraft, onHandedOff } = callbacks;
  const text = withQuotes(draft.trim(), quotesOf(key));
  const attachments = pendingOf(key).map((attached) => attached.att);
  const place = openId ? placeOf(openId) : draftPlace(focusedNewChat());
  if (attachments.some((attachment) => placeOf(attachment.id) !== place)) {
    notice.value = copy.chat.errors.attachmentPlace;

    return false;
  }

  let sentTo = openId;
  const pendingBubble = openId ? undefined : startOptimisticDraft(key, text, attachments, onImmediateClear);
  let bubbleOwnerKey: string | null = openId ? null : key;
  const rollbackDraft = () => {
    if (pendingBubble && bubbleOwnerKey) {
      removePendingBubble(bubbleOwnerKey, pendingBubble.id);
    }

    onRestoreDraft?.();
  };

  try {
    const id =
      openId ??
      (await createChat('', (threadId) => {
        movePending(key, composerKeyFor(key, threadId));
        movePendingBubbles(key, threadId);
        bubbleOwnerKey = threadId;
        onHandedOff?.(threadId);
      }));
    if (!id) {
      rollbackDraft();

      return false;
    }

    sentTo = id;
    if (openId) {
      releasePending(key, attachments);
      clearQuotes(key);
      onHandedOff?.(id);
    }

    const outcome = await submitMessage(id, text, attachments, pendingBubble);
    chatSlots.onSubmitted?.(id);

    return finishOutcome(outcome);
  } catch (e) {
    if (!sentTo) {
      rollbackDraft();
    }

    tellFailure(e, sentTo);

    return false;
  }
}
