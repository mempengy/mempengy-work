/** What a chat's browser tabs may reach on this machine. The app answers; without it, nothing local is reachable. */
export interface BrowserAccess {
  /** The ports only this chat's running jobs listen on. */
  listeningPorts(threadId: string): Promise<ReadonlySet<number>>;
  /** The chat's commands have no network, so neither do the pages made from what they produce. */
  isOffline(threadId: string): boolean;
  /** The folders whose files the chat may open, its main one first. Empty when it has none. */
  rootsOf(threadId: string): Promise<string[]> | string[];
  /** Never served, whichever folder they are in. */
  deniedPaths: readonly string[];
}

export const NO_ACCESS: BrowserAccess = {
  listeningPorts: async () => new Set(),
  isOffline: () => false,
  rootsOf: () => [],
  deniedPaths: []
};
