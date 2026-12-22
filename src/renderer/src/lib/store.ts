/**
 * Small wrapper over localStorage. Storage can be missing (tests, plain web page) or full, and nothing here is
 * worth failing over: a value that cannot be saved just will not survive a restart.
 */
export const store = {
  get(key: string): string | null {
    try {
      return globalThis.localStorage?.getItem(key) ?? null;
    } catch {
      return null;
    }
  },
  /** Saves the value; null removes the key. An empty string is kept, so "saved as empty" differs from "never saved". */
  set(key: string, value: string | null): void {
    try {
      if (value !== null) {
        globalThis.localStorage?.setItem(key, value);
      } else {
        globalThis.localStorage?.removeItem(key);
      }
    } catch {
      /* storage full or unavailable */
    }
  },
  /** A JSON value, or the fallback when it is missing or unreadable. */
  json<Value>(key: string, fallback: Value): Value {
    const raw = store.get(key);
    if (!raw) {
      return fallback;
    }

    try {
      return JSON.parse(raw) as Value;
    } catch {
      return fallback;
    }
  }
};
