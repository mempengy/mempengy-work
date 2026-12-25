import type { ThreadMode } from '../../../src/shared/events';
import type { ThreadRow } from '../../../src/shared/ipc';
import { changeNewChat, focusedNewChat, setChatMode } from '../../../src/renderer/src/state';
import { HUDDLE_FEATURE } from '../common/events';
import { isHuddleLive } from './members';
import { isHuddleEnabled } from './settings';

/** Huddle mode is for work chats, with the feature on in Settings. */
export const hasHuddleMode = (mode: ThreadMode): boolean => isHuddleEnabled() && mode === 'work';

/** It cannot be switched while a huddle runs. */
export const canStartHuddle = (thread: ThreadRow | undefined, mode: ThreadMode): boolean => hasHuddleMode(mode) && !isHuddleLive(thread?.id ?? null);

/** Whether huddle mode is on, for the chat or, with no chat yet, the one about to be made. */
export const isHuddleModeOn = (thread: ThreadRow | undefined, newChatModes: string[]): boolean =>
  (thread ? thread.modes : newChatModes).includes(HUDDLE_FEATURE);

export function toggleHuddle(thread: ThreadRow | undefined) {
  if (thread) {
    void setChatMode(thread.id, HUDDLE_FEATURE, !isHuddleModeOn(thread, []));
  } else {
    // No chat yet: applied when the first message creates it.
    const { modes } = focusedNewChat();
    changeNewChat({ modes: modes.includes(HUDDLE_FEATURE) ? modes.filter((feature) => feature !== HUDDLE_FEATURE) : [...modes, HUDDLE_FEATURE] });
  }
}
