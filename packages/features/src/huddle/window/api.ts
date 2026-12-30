import { effect } from '@preact/signals-react';
import { activeId } from '@mempengy/feature-api/renderer';
import { focusByThread, hatList, hatsByThread, huddlesByThread, setFocus, setHuddle, setMemberNames, setReplying } from './state';
import { PRESET_HATS } from '@mempengy/shared/features/huddle/common/hats';
import { huddleClient } from './client';

/** The experts the open chat knows: the presets, the user's own, and the ones hatched in this chat. */
export async function refreshHats(threadId: string | null) {
  try {
    const listed = await huddleClient.listHats(threadId ?? undefined);
    if (Array.isArray(listed) && listed.length) {
      if (threadId) {
        hatsByThread.value = { ...hatsByThread.value, [threadId]: listed };
      }

      if (activeId.value === threadId) {
        // Keep hatched experts from other open split panes so their colours and avatars do not revert while inactive.
        const otherHatched = hatList.value.filter((hat) => hat.hatched && !listed.some((other) => other.id === hat.id));
        hatList.value = [...listed, ...otherHatched];
      }
    }
  } catch {
    if (!threadId && Object.keys(hatsByThread.value).length === 0) {
      hatList.value = PRESET_HATS;
    }
  }
}

/** Loads a chat's huddle and member names. A failure leaves them empty: a chat without huddle features still works. */
export async function loadHuddle(threadId: string | null) {
  if (!threadId) {
    return;
  }

  try {
    const [allHats, names, flags, rest] = await Promise.all([
      huddleClient.get(threadId),
      huddleClient.names(threadId),
      huddleClient.focus(threadId),
      huddleClient.replying(threadId)
    ]);
    setHuddle(threadId, allHats);
    setMemberNames(threadId, names);
    setFocus(threadId, flags);
    setReplying(threadId, rest);
    void refreshHats(threadId);
  } catch {
    setHuddle(threadId, null);
    setMemberNames(threadId, {});
    setFocus(threadId, null);
    setReplying(threadId, []);
  }
}

/** Refreshes only the member names, when a huddle reports a change to a chat. */
export async function loadMemberNames(threadId: string) {
  try {
    setMemberNames(threadId, await huddleClient.names(threadId));
    void refreshHats(threadId);
  } catch {
    // keep the names we have
  }
}

/** Refreshes who the user is talking to, after a message that may have changed it. */
export async function loadFocus(threadId: string) {
  try {
    setFocus(threadId, await huddleClient.focus(threadId));
  } catch {
    // keep what we have
  }
}

// Whenever the open chat changes, its huddle is loaded.
effect(() => {
  void loadHuddle(activeId.value);
});

// A Huddle session takes over the conversation: nobody is talked to alone once one runs (the main process clears it when it starts).
effect(() => {
  for (const [threadId, current] of Object.entries(huddlesByThread.value)) {
    if (current && current.status !== 'ended' && focusByThread.peek()[threadId]) {
      setFocus(threadId, null);
    }
  }
});
