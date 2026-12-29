/** How long closing waits for work that was told to stop, or that is finishing. */
const CLOSE_WAIT_MS = 10_000;

/** Waits for the work to end, however it ends, but not for ever. */
export async function settleWithin(work: Iterable<Promise<unknown>>, waitMs = CLOSE_WAIT_MS): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeUp = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, waitMs);
  });
  await Promise.race([Promise.allSettled(work), timeUp]);
  clearTimeout(timer);
}
