/** A browser tool's result starts by naming the tab it came from. */
export const tag = (tabId: string, body: string) => `[tab ${tabId}]\n${body}`;

/** The tab a browser tool's result came from. */
export const tabOf = (output: string | undefined) => output?.match(/^\[tab ([^\]\n]+)\]/)?.[1];
