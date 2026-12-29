/** Work started without anything waiting for it, so that the user's container is not closed under it. */
export class PendingWork {
  private readonly running = new Set<Promise<unknown>>();

  track<Result>(work: Promise<Result>): Promise<Result> {
    this.running.add(work);
    void work.catch((error) => console.warn('[huddle] Background work failed:', error)).finally(() => this.running.delete(work));

    return work;
  }

  isBusy(): boolean {
    return this.running.size > 0;
  }

  /** Waits for all of it, and for what it starts in turn. */
  async settle(): Promise<void> {
    while (this.running.size) {
      await Promise.allSettled([...this.running]);
    }
  }
}
