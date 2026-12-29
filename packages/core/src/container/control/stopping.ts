// A container that was told to stop: what waits for it, and what happens once it has hung up or its time is over.

export interface Stopping {
  /** Settles when the container is done with, so that another may be started. */
  ended: Promise<void>;
  finish(): Promise<void>;
}

/** Runs `release` once: when `finish` is called, or after `graceMs`. */
export function waitForStop(graceMs: number, release: () => Promise<void>): Stopping {
  let settle: () => void = () => undefined;
  const ended = new Promise<void>((resolve) => {
    settle = resolve;
  });
  let isFinishing = false;
  const finish = async () => {
    if (isFinishing) {
      return;
    }

    isFinishing = true;
    clearTimeout(timer);
    try {
      await release();
    } finally {
      settle();
    }
  };

  const timer = setTimeout(() => void finish(), graceMs);
  timer.unref();

  return { ended, finish };
}
