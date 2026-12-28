import type { Cluster } from './index';

/**
 * Keeps something every process holds a copy of (a store read from files, a cache of rows) in step across the servers on one database.
 * A process that changes it says so with `announce`; each other process hears it in the function given to `listen` and reads again.
 * What `listen`'s function does may itself announce a change (it emits the store's own `changed`); `announce` is silent meanwhile, so
 * a change is not sent back and forth.
 */
export class Synced {
  private applying = 0;

  constructor(
    private readonly cluster: Cluster,
    private readonly topic: string
  ) {}

  announce(body: unknown = null): void {
    if (this.applying === 0) {
      this.cluster.publishNotice(this.topic, body);
    }
  }

  /** Returns how to stop. A failure in `apply` is reported, and the next notice is handled as usual. */
  listen(apply: (body: unknown) => void | Promise<void>): () => void {
    return this.cluster.onNotice(this.topic, (body) => {
      this.applying++;
      void Promise.resolve()
        .then(() => apply(body))
        .catch((failure: unknown) => console.warn(`[cluster] ${this.topic}:`, failure))
        .finally(() => {
          this.applying--;
        });
    });
  }
}
