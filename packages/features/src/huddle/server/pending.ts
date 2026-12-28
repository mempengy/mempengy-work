/** Work started without anything waiting for it, so that the user's container is not closed under it. */
export class PendingWork {
  private readonly running = new Set<Promise<unknown>>();

  track<Result>(work: Promise<Result>): Promise<Result> {
    this.running.add(work);
    const forget = () => void this.running.delete(work);
    void work.then(forget, forget);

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
