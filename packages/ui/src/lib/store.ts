/**
 * Small wrapper over the page's storage. Storage can be missing (tests, plain web page) or full, and nothing here is
 * worth failing over: a value that cannot be saved just will not survive a restart.
 */
const createStore = (storage: () => Storage | undefined) => ({
  get(key: string): string | null {
    try {
      return storage()?.getItem(key) ?? null;
    } catch {
      return null;
    }
  },
  /** Saves the value; null removes the key. An empty string is kept, so "saved as empty" differs from "never saved". */
  set(key: string, value: string | null): void {
    try {
      if (value !== null) {
        storage()?.setItem(key, value);
      } else {
        storage()?.removeItem(key);
      }
    } catch {
      /* storage full or unavailable */
    }
  },
  /** A JSON value, or the fallback when it is missing or unreadable. */
  json<Value>(key: string, fallback: Value): Value {
    const raw = this.get(key);
    if (!raw) {
      return fallback;
    }

    try {
      return JSON.parse(raw) as Value;
    } catch {
      return fallback;
    }
  }
});

/** Shared by every window, and kept when the app closes. */
export const store = createStore(() => globalThis.localStorage);

/** This window's own. It survives a reload of the page, not the window closing. */
export const windowStore = createStore(() => globalThis.sessionStorage);
