import { effect } from '@preact/signals';
import { api } from '../api';
import { activeId } from '../state';
import { focus, hatList, huddle, memberNames, replying } from './state';
import { PRESET_HATS } from '../../../shared/huddle/hats';

/** The experts the open chat knows: the presets, the user's own, and the ones hatched in this chat. */
export async function refreshHats(threadId: string | null) {
  try {
    const l = await api.hats.list(threadId ?? undefined);
    if (Array.isArray(l) && l.length && activeId.value === threadId) {
      hatList.value = l;
    }
  } catch {
    if (!threadId) {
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
    const [h, names, f, r] = await Promise.all([
      api.huddle.get(threadId),
      api.huddle.names(threadId),
      api.huddle.focus(threadId),
      api.huddle.replying(threadId)
    ]);
    if (activeId.value !== threadId) {
      return;
    } // the chat changed while loading

    huddle.value = h;
    memberNames.value = names;
    focus.value = f;
    replying.value = r;
    void refreshHats(threadId);
  } catch {
    huddle.value = null;
    memberNames.value = {};
    focus.value = null;
    replying.value = [];
  }
}

/** Refreshes only the member names, when a huddle reports a change to a chat that is open. */
export async function loadMemberNames(threadId: string) {
  try {
    const names = await api.huddle.names(threadId);
    if (activeId.value === threadId) {
      memberNames.value = names;
    }

    void refreshHats(threadId);
  } catch {
    // keep the names we have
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
