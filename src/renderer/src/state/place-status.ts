/** What is known about each connected cloud: how it is doing, whether its library has arrived, and who wants to hear it was removed. */
import { signal } from '@preact/signals';
import type { PlaceLibrary } from '../../../shared/places';

export const placeStatus = signal<Record<string, string>>({});

const knownPlaces = new Set<string>();

export const loadedPlaces = new Set<string>();
const removedPlaceListeners = new Set<(placeIds: string[]) => void>();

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
    } else if (status[result.placeId] === 'stale') {
      status[result.placeId] = 'connected';
    }
  }

  placeStatus.value = status;
}
