import { computed, signal, type ReadonlySignal } from '@preact/signals-react';
import type { AgentEvent } from '@mempengy/shared/events';
import { emptyState, type TState } from '@mempengy/shared/transcript';

/**
 * Per-thread transcript state. The main process owns it: this is a copy, made from a snapshot and kept current by the
 * deltas that follow. It can be thrown away at any time (a reload does) and fetched again.
 */
export const states = signal<Record<string, TState>>({});

/**
 * Chats folded further than `states` shows yet. Streamed text comes many times a frame; each piece is folded at once but
 * the screen is told once a frame, so a long reply costs one redraw per frame, not one per token.
 */
const unpublished = new Map<string, TState>();
let publishScheduled = false;

function publish() {
  publishScheduled = false;
  if (unpublished.size === 0) {
    return;
  }

  states.value = { ...states.value, ...Object.fromEntries(unpublished) };
  unpublished.clear();
}

/** A hidden window draws no frames, so it is told less often instead of not at all. */
const HIDDEN_PUBLISH_MS = 250;

function schedulePublish() {
  if (publishScheduled) {
    return;
  }

  publishScheduled = true;
  if (typeof requestAnimationFrame === 'function' && !document.hidden) {
    requestAnimationFrame(publish);
  } else {
    setTimeout(publish, HIDDEN_PUBLISH_MS);
  }
}

/** Events that only add text to the block being written, and so can wait for the next frame. */
export const STREAMED_EVENTS = new Set<AgentEvent['type']>(['token', 'thought', 'summary_token']);

/** Records a chat's new state. Streamed text waits for the next frame; anything else is shown at once, with what waited. */
export function putState(id: string, next: TState, canWait = false) {
  unpublished.set(id, next);
  if (canWait) {
    schedulePublish();
  } else {
    publish();
  }
}

/**
 * One chat's published state. A component that reads it redraws when that chat changes, not when any chat does: `states`
 * changes with every chat's every frame of streamed text.
 */
const chatSignals = new Map<string, ReadonlySignal<TState | undefined>>();
const statusSignals = new Map<string, ReadonlySignal<TState['status']>>();

function chatSignal(id: string): ReadonlySignal<TState | undefined> {
  let chat = chatSignals.get(id);
  if (!chat) {
    chat = computed(() => states.value[id]);
    chatSignals.set(id, chat);
  }

  return chat;
}

/** The chat's state as fetched, or undefined while it has not been fetched yet. */
export const loadedStateOf = (id: string | null): TState | undefined => (id ? chatSignal(id).value : undefined);

export const stateOf = (id: string | null) => {
  // Read the signal even when a newer state is waiting, so that a component calling this still redraws when it is published.
  const published = loadedStateOf(id);

  return (id && unpublished.get(id)) || published || emptyState();
};

/** The chat's status. A component that needs only this redraws when it changes, not with every token. */
export function statusOf(id: string | null): TState['status'] {
  if (!id) {
    return emptyState().status;
  }

  let status = statusSignals.get(id);
  if (!status) {
    status = computed(() => chatSignal(id).value?.status ?? emptyState().status);
    statusSignals.set(id, status);
  }

  const published = status.value; // read first, so the caller redraws when it changes

  return unpublished.get(id)?.status ?? published;
}
