export const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Reads until the text shows, ignoring case, or time runs out. */
export async function waitForText(read: () => Promise<string>, text: string, { seconds, signal }: { seconds: number; signal?: AbortSignal }): Promise<boolean> {
  const end = Date.now() + seconds * 1000;
  const wanted = text.toLowerCase();
  for (;;) {
    const shown = await read().catch(() => '');
    if (shown.toLowerCase().includes(wanted)) {
      return true;
    }

    if (Date.now() >= end || signal?.aborted) {
      return false;
    }

    await wait(250);
  }
}
