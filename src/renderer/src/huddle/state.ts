import { signal } from '@preact/signals';
import type { HuddleInfo } from '../../../shared/ipc';
import { PRESET_HATS, type Hat } from '../../../shared/huddle/hats';
import { api } from '../api';

/** The experts the user can pick: the presets until their own are loaded. Past members are looked up here, by name, once the huddle is over. */
export const hatList = signal<Hat[]>(PRESET_HATS);
let hatsAsked = false;

export function loadHats() {
  if (hatsAsked) {
    return;
  }

  hatsAsked = true;
  // This list has no chat's hatched experts: keep the ones already loaded, or their colours would fall back to the default.
  void api.hats.list().then(
    (listed) => {
      if (Array.isArray(listed) && listed.length) {
        hatList.value = [...listed, ...hatList.value.filter((hat) => hat.hatched && !listed.some((other) => other.id === hat.id))];
      }
    },
    () => undefined
  );
}

/** The huddle dialog is open (and, when the approval card asked, with its hats and goal). One dialog serves the chat and the approval card. */
export const huddleDialog = signal<{ goal?: string; hatIds?: string[]; draft?: boolean } | null>(null);

/** Per-thread caches so inactive split panes keep their huddle expert colors, avatars, and names when another pane is focused. */
export const huddlesByThread = signal<Record<string, HuddleInfo | null>>({});
export const memberNamesByThread = signal<Record<string, Record<string, string>>>({});
export const hatsByThread = signal<Record<string, Hat[]>>({});

/** The running huddle of the open chat, or null. Kept up to date from `huddle_state` events and loaded when the chat opens. */
export const huddle = signal<HuddleInfo | null>(null);
/** The expert the user is talking to in the open chat: a message with no @ goes to it. Null when none. */
export const focus = signal<{ hatId: string; name: string } | null>(null);
/** The experts the user asked in the open chat who have not replied yet, in the order asked. */
export const replying = signal<string[]>([]);
/** Member thread id to name, for every member the open chat has had, so old messages keep their names. */
export const memberNames = signal<Record<string, string>>({});
