/** What quitting has to shut down. Each part is added where it is made, so startup that got only halfway shuts down only what it made. */
export class Shutdown {
  private steps: { name: string; run: () => unknown; timeoutMs: number }[] = [];

  constructor(private readonly stepTimeoutMs = 3000) {}

  add(name: string, run: () => unknown, timeoutMs = this.stepTimeoutMs) {
    this.steps.push({ name, run, timeoutMs });
  }

  /** Runs the steps once, the last one added first: a part goes before what it was built on. One that fails does not keep the others from running. */
  async run() {
    for (const { name, run, timeoutMs } of this.steps.splice(0).reverse()) {
      const report = (e: unknown) => console.warn(`[shutdown] ${name}:`, e);
      const startedAt = Date.now();
      try {
        await this.withinTime(name, run, timeoutMs);
        console.log(`[shutdown] ${name} took ${Date.now() - startedAt} ms`);
      } catch (e) {
        report(e);
      }
    }
  }

  /** A step that hangs must not keep the app from quitting: it is named in the log and the next step runs. */
  private async withinTime(name: string, run: () => unknown, timeoutMs: number) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<void>((resolve) => {
      timer = setTimeout(() => {
        console.warn(`[shutdown] ${name} took longer than ${timeoutMs} ms; carrying on without it.`);
        resolve();
      }, timeoutMs);
    });

    try {
      await Promise.race([Promise.resolve().then(run), timeout]);
    } finally {
      clearTimeout(timer);
    }
  }
}
