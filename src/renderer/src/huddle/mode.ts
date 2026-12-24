import type { ThreadMode } from '../../../shared/events';
import type { ThreadRow } from '../../../shared/ipc';
import { changeNewChat, focusedNewChat, setHuddleMode } from '../state';
import { isHuddleLive } from './members';
import { isHuddleEnabled } from './settings';

/** Huddle mode is for work chats, with the feature on in Settings. */
export const hasHuddleMode = (mode: ThreadMode): boolean => isHuddleEnabled() && mode === 'work';

/** It cannot be switched while a huddle runs. */
export const canStartHuddle = (thread: ThreadRow | undefined, mode: ThreadMode): boolean => hasHuddleMode(mode) && !isHuddleLive(thread?.id ?? null);

export function toggleHuddle(thread: ThreadRow | undefined) {
  if (thread) {
    void setHuddleMode(thread.id, !thread.huddle);
  } else {
    changeNewChat({ isHuddled: !focusedNewChat().isHuddled });
  } // no chat yet: applied when the first message creates it
}
