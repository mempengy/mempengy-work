import type { ThreadRow } from '../../../shared/ipc';
import { appMode, draftHuddle, setHuddleMode, settings } from '../state';
import { isHuddleLive } from './members';

/** Huddle mode is for work chats, with the feature on in Settings. */
export const hasHuddleMode = (thread: ThreadRow | undefined): boolean => !!settings.value?.huddleEnabled && (thread?.mode ?? appMode.value) === 'work';

/** It cannot be switched while a huddle runs. */
export const canStartHuddle = (thread: ThreadRow | undefined): boolean => hasHuddleMode(thread) && !isHuddleLive(thread?.id ?? null);

export function toggleHuddle(thread: ThreadRow | undefined) {
  if (thread) {
    void setHuddleMode(thread.id, !thread.huddle);
  } else {
    draftHuddle.value = !draftHuddle.value;
  } // no chat yet: applied when the first message creates it
}
