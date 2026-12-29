// What the container changed that the control plane does not have yet. Sent at once, and again with the next save until it arrives.

type Send = () => Promise<void>;

export class Outbox {
  private readonly pending = new Map<string, Send>();
  private queue: Promise<unknown> = Promise.resolve();

  get isEmpty(): boolean {
    return !this.pending.size;
  }

  has(key: string): boolean {
    return this.pending.has(key);
  }

  /** A newer change of the same thing takes the place of one not sent yet. */
  put(key: string, send: Send): void {
    this.pending.set(key, send);
    void this.send();
  }

  /** Sends everything that waits. Returns what could not be sent, in words for the person. */
  send(): Promise<string[]> {
    const next = this.queue.then(async () => {
      const failures: string[] = [];
      for (const [key, send] of this.pending) {
        try {
          await send();
          if (this.pending.get(key) === send) {
            this.pending.delete(key);
          }
        } catch (error) {
          failures.push(`Could not keep ${key}: ${(error as Error).message}`);
        }
      }

      return failures;
    });
    this.queue = next.catch(() => undefined);

    return next;
  }
}
