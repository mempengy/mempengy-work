import type { Json } from '@mempengy/hub-sdk/json';

export interface LoginAttempt {
  authenticatorId: string;
  /** What the module's `begin` returned. Handed back to `complete` once. */
  state: Json;
  /** Epoch milliseconds. */
  expiresAt: number;
  /** Where to send the browser after sign-in. A path on this server only. */
  returnTo: string;
}

/**
 * Where a redirect sign-in waits between `begin` and `complete`. Keyed by a hash of the secret held in the browser's cookie, so only
 * that browser can finish it. `take` is atomic and single use, so a replayed callback finds nothing. A shared implementation lets any replica finish it.
 */
export interface LoginStateStore {
  put(key: string, attempt: LoginAttempt): Promise<void>;
  take(key: string): Promise<LoginAttempt | undefined>;
}

export class InMemoryLoginStateStore implements LoginStateStore {
  private readonly attempts = new Map<string, LoginAttempt>();

  async put(key: string, attempt: LoginAttempt): Promise<void> {
    const now = Date.now();
    for (const [existing, { expiresAt }] of this.attempts) {
      if (expiresAt <= now) {
        this.attempts.delete(existing);
      }
    }

    this.attempts.set(key, attempt);
  }

  async take(key: string): Promise<LoginAttempt | undefined> {
    const attempt = this.attempts.get(key);
    this.attempts.delete(key);

    return attempt;
  }
}
