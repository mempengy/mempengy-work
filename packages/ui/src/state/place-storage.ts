/** Where the window last was is saved as a host id; `null` is this computer, never an empty string. */
import { store } from '@/lib/store';

export function readStoredPlace(key: string): string | null {
  // Older versions saved this computer as an empty string.
  return store.get(key) || null;
}

export function writeStoredPlace(key: string, placeId: string | null) {
  store.set(key, placeId);
}
