/** The tab each chat's agent is working in, for the live card. */

/** How long a tab is stayed on before the card moves to another, so work in several at once does not make it flicker. */
export const SWITCH_MS = 2000;

export class WorkingTabs {
  private tabs = new Map<string, { tabId: string; since: number }>();

  constructor(
    private onChange: (tabId: string, isWorking: boolean) => void,
    private now: () => number = Date.now
  ) {}

  use(threadId: string, tabId: string): void {
    const current = this.tabs.get(threadId);
    if (current?.tabId === tabId || (current && this.now() - current.since < SWITCH_MS)) {
      return;
    }

    if (current) {
      this.onChange(current.tabId, false);
    }

    this.tabs.set(threadId, { tabId, since: this.now() });
    this.onChange(tabId, true);
  }

  /** The chat's turn is over. */
  end(threadId: string): void {
    const current = this.tabs.get(threadId);
    if (current) {
      this.tabs.delete(threadId);
      this.onChange(current.tabId, false);
    }
  }

  /** The tab is about to close. */
  drop(tabId: string): void {
    for (const [threadId, current] of this.tabs) {
      if (current.tabId === tabId) {
        this.end(threadId);
      }
    }
  }

  has(tabId: string): boolean {
    return this.list().includes(tabId);
  }

  list(): string[] {
    return [...this.tabs.values()].map((current) => current.tabId);
  }
}
