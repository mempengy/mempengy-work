import { computed, signal } from '@preact/signals-react';
import type { HuddleInfo } from '@mempengy/shared/features/huddle/common/types';
import { PRESET_HATS, type Hat } from '@mempengy/shared/features/huddle/common/hats';
import { activeId } from '@mempengy/feature-api/renderer';
import { huddleClient } from './client';

/** The experts the user can pick: the presets until their own are loaded. Past members are looked up here, by name, once the huddle is over. */
export const hatList = signal<Hat[]>(PRESET_HATS);
let hatsAsked = false;

export function loadHats() {
  if (hatsAsked) {
    return;
  }

  hatsAsked = true;
  // This list has no chat's hatched experts: keep the ones already loaded, or their colours would fall back to the default.
  void huddleClient.listHats().then(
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

/** What each chat's huddle features hold, kept per chat so that every split pane shows its own. */
export const huddlesByThread = signal<Record<string, HuddleInfo | null>>({});
export const memberNamesByThread = signal<Record<string, Record<string, string>>>({});
export const hatsByThread = signal<Record<string, Hat[]>>({});

type Focus = { hatId: string; name: string };

export const focusByThread = signal<Record<string, Focus | null>>({});
export const replyingByThread = signal<Record<string, string[]>>({});

const NOBODY: string[] = [];
const NO_NAMES: Record<string, string> = {};

/** The running huddle of a chat, or null. Kept up to date from `huddle_state` events and loaded when the chat opens. */
export const huddleOf = (threadId: string | null) => (threadId ? (huddlesByThread.value[threadId] ?? null) : null);
/** The expert the user is talking to in a chat: a message with no @ goes to it. Null when none. */
export const focusOf = (threadId: string | null) => (threadId ? (focusByThread.value[threadId] ?? null) : null);
/** The experts the user asked in a chat who have not replied yet, in the order asked. */
export const replyingOf = (threadId: string | null) => (threadId ? (replyingByThread.value[threadId] ?? NOBODY) : NOBODY);
/** Member thread id to name, for every member a chat has had, so old messages keep their names. */
export const memberNamesOf = (threadId: string | null) => (threadId ? (memberNamesByThread.value[threadId] ?? NO_NAMES) : NO_NAMES);

export const setHuddle = (threadId: string, huddle: HuddleInfo | null) => void (huddlesByThread.value = { ...huddlesByThread.peek(), [threadId]: huddle });
export const setFocus = (threadId: string, focus: Focus | null) => void (focusByThread.value = { ...focusByThread.peek(), [threadId]: focus });
export const setReplying = (threadId: string, names: string[]) => void (replyingByThread.value = { ...replyingByThread.peek(), [threadId]: names });
export const setMemberNames = (threadId: string, names: Record<string, string>) =>
  void (memberNamesByThread.value = { ...memberNamesByThread.peek(), [threadId]: names });

/** The same for the focused chat, for what is not drawn inside a split pane. */
export const huddle = computed(() => huddleOf(activeId.value));
export const memberNames = computed(() => memberNamesOf(activeId.value));
export const replying = computed(() => replyingOf(activeId.value));
