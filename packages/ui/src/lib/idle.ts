/** A short pause after input avoids doing background work between keystrokes.
 * A deadline still lets one small batch through during continuous activity. */
export function whenQuiet(run: (budgetMs: number) => void, timeout = 3000) {
  const end = performance.now() + timeout;
  const target = globalThis.document;
  const events = ['keydown', 'pointerdown', 'wheel'];
  let quietAt = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let idle: number | undefined;

  function activity() {
    quietAt = performance.now() + 300;
  }

  function cancel() {
    for (const event of events) {
      target?.removeEventListener(event, activity, true);
    }

    clearTimeout(timer);
    if (idle !== undefined) {
      globalThis.cancelIdleCallback?.(idle);
    }
  }

  function schedule() {
    idle = requestIdleCallback(
      (deadline) => {
        idle = undefined;
        const now = performance.now();
        const budget = deadline.timeRemaining();
        if (!deadline.didTimeout && now < end && (now < quietAt || budget < 4)) {
          timer = setTimeout(schedule, Math.min(end - now, Math.max(16, quietAt - now)));

          return;
        }

        cancel();
        run(deadline.didTimeout || now >= end ? 0 : budget);
      },
      { timeout: Math.max(1, Math.ceil(end - performance.now())) }
    );
  }

  for (const event of events) {
    target?.addEventListener(event, activity, { capture: true, passive: true });
  }

  schedule();

  return cancel;
}
