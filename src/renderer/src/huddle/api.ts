import { effect } from '@preact/signals';
import { api } from '../api';
import { activeId } from '../state';
import { focus, hatList, hatsByThread, huddle, huddlesByThread, memberNames, memberNamesByThread, replying } from './state';
import { PRESET_HATS } from '../../../shared/huddle/hats';

/** The experts the open chat knows: the presets, the user's own, and the ones hatched in this chat. */
export async function refreshHats(threadId: string | null) {
  try {
    const listed = await api.hats.list(threadId ?? undefined);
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

/** Loads the open chat's huddle and member names. A failure leaves them empty: a chat without huddle features still works. */
export async function loadHuddle(threadId: string | null) {
  if (!threadId) {
    huddle.value = null;
    memberNames.value = {};
    focus.value = null;
    replying.value = [];

    return;
  }

  try {
    const [allHats, names, flags, rest] = await Promise.all([
      api.huddle.get(threadId),
      api.huddle.names(threadId),
      api.huddle.focus(threadId),
      api.huddle.replying(threadId)
    ]);
    huddlesByThread.value = { ...huddlesByThread.value, [threadId]: allHats };
    memberNamesByThread.value = { ...memberNamesByThread.value, [threadId]: names };
    if (activeId.value !== threadId) {
      return;
    } // the chat changed while loading

    huddle.value = allHats;
    memberNames.value = names;
    focus.value = flags;
    replying.value = rest;
    void refreshHats(threadId);
  } catch {
    if (activeId.value === threadId) {
      huddle.value = null;
      memberNames.value = {};
      focus.value = null;
      replying.value = [];
    }
  }
}

/** Refreshes only the member names, when a huddle reports a change to a chat that is open. */
export async function loadMemberNames(threadId: string) {
  try {
    const names = await api.huddle.names(threadId);
    memberNamesByThread.value = { ...memberNamesByThread.value, [threadId]: names };
    if (activeId.value === threadId) {
      memberNames.value = names;
    }

    void refreshHats(threadId);
  } catch {
    // keep the names we have
  }
}

/** Refreshes who the user is talking to, after a message that may have changed it. */
export async function loadFocus(threadId: string) {
  try {
    const current = await api.huddle.focus(threadId);
    if (activeId.value === threadId) {
      focus.value = current;
    }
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
  if (huddle.value && huddle.value.status !== 'ended') {
    focus.value = null;
  }
});
