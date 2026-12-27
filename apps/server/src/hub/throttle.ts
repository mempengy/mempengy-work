export interface ThrottleOptions {
  maxFailures: number;
  windowMs: number;
  now?: () => number;
}

/**
 * Counts failed sign-ins per key and locks the key out once it reaches the limit, until the oldest failure leaves the window.
 * A module cannot see other attempts, so this belongs to the Hub. Keys combine the authenticator, the client address and the account name.
 */
export class LoginThrottle {
  private readonly failures = new Map<string, number[]>();

  constructor(private readonly options: ThrottleOptions = { maxFailures: 5, windowMs: 15 * 60_000 }) {}

  private now(): number {
    return (this.options.now ?? Date.now)();
  }

  private recent(key: string): number[] {
    const cutoff = this.now() - this.options.windowMs;
    const recent = (this.failures.get(key) ?? []).filter((at) => at > cutoff);
    if (recent.length) {
      this.failures.set(key, recent);
    } else {
      this.failures.delete(key);
    }

    return recent;
  }

  /** Seconds until another attempt is allowed, or 0 when one is. */
  retryAfterSeconds(key: string): number {
    const recent = this.recent(key);
    if (recent.length < this.options.maxFailures) {
      return 0;
    }

    return Math.max(1, Math.ceil((recent[0] + this.options.windowMs - this.now()) / 1000));
  }

  recordFailure(key: string): void {
    this.recent(key);
    this.failures.set(key, [...(this.failures.get(key) ?? []), this.now()]);
    // Bound memory: one client cannot grow the table without limit.
    if (this.failures.size > 10_000) {
      const oldest = this.failures.keys().next().value;
      if (oldest !== undefined) {
        this.failures.delete(oldest);
      }
    }
  }

  recordSuccess(key: string): void {
    this.failures.delete(key);
  }
}
