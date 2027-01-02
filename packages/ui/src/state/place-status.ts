/** What is known about each connected cloud: how it is doing, whether its library has arrived, and who wants to hear it was removed. */
import { signal } from '@preact/signals-react';
import type { PlaceLibrary } from '@mempengy/shared/places';

/** Keyed by cloud id only: this computer has no status. */
export const placeStatus = signal<Record<string, string>>({});

/** Whether the chats shown for a host are from before it stopped answering. This computer's never are. */
export function isPlaceStale(placeId: string | null) {
  return placeId !== null && placeStatus.value[placeId] === 'stale';
}

/**
 * What a person should be told about a cloud. `online` only once the connection or a library read has shown it answers; before that
 * it is `checking`, so a cloud that is down is never shown as connected.
 */
export type CloudCondition = 'online' | 'offline' | 'sign-in-required' | 'checking';

export function cloudCondition(placeId: string): CloudCondition {
  const status = placeStatus.value[placeId];
  if (status === 'sign-in-required') {
    return 'sign-in-required';
  }

  if (status === 'disconnected' || status === 'stale') {
    return 'offline';
  }

  return status === 'connected' ? 'online' : 'checking';
}

const knownPlaces = new Set<string>();

export const loadedPlaces = new Set<string>();
const removedPlaceListeners = new Set<(placeIds: string[]) => void>();
const loadedPlaceListeners = new Set<(placeId: string) => void>();

/** Lets state that waited on a cloud (panes kept open while it was away) act once its library has arrived. */
export function onPlaceLoaded(listener: (placeId: string) => void) {
  loadedPlaceListeners.add(listener);

  return () => loadedPlaceListeners.delete(listener);
}

/** Records that a cloud's library arrived, and tells the listeners once the update that brought it is over. */
export function markLoaded(placeId: string) {
  loadedPlaces.add(placeId);
  queueMicrotask(() => {
    for (const listener of loadedPlaceListeners) {
      listener(placeId);
    }
  });
}

/** Lets state that remembers a host (drafts) repoint itself when that host is removed. */
export function onPlacesRemoved(listener: (placeIds: string[]) => void) {
  removedPlaceListeners.add(listener);

  return () => removedPlaceListeners.delete(listener);
}

/** Takes in the hosts that are connected now and tells the listeners which ones went away since last time. */
export function trackPlaces(connected: ReadonlySet<string>) {
  const removed = [...knownPlaces].filter((placeId) => !connected.has(placeId));
  for (const placeId of removed) {
    knownPlaces.delete(placeId);
    loadedPlaces.delete(placeId);
  }

  for (const placeId of connected) {
    knownPlaces.add(placeId);
  }

  if (removed.length) {
    for (const listener of removedPlaceListeners) {
      listener(removed);
    }
  }
}

/** A cloud that did not answer keeps the rows it had, marked so the sidebar does not pass them off as current. */
export function markStale(results: PlaceLibrary[]) {
  const status = { ...placeStatus.peek() };
  for (const result of results) {
    if ('error' in result) {
      // Signing in again is what the user must do then, which a stale marker would hide.
      status[result.placeId] = status[result.placeId] === 'sign-in-required' ? 'sign-in-required' : 'stale';
    } else if (status[result.placeId] !== 'sign-in-required') {
      // A library that arrived shows the cloud answers, whatever the event socket last said.
      status[result.placeId] = 'connected';
    }
  }

  placeStatus.value = status;
}
