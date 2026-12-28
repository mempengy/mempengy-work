/** What quitting has to shut down. Each part is added where it is made, so startup that got only halfway shuts down only what it made. */
/** The longest one step may take. */
const STEP_TIMEOUT_MS = 5000;

export class Shutdown {
  private steps: { name: string; run: () => unknown }[] = [];

  add(name: string, run: () => unknown) {
    this.steps.push({ name, run });
  }

  /** Runs the steps once, the last one added first: a part goes before what it was built on. One that fails does not keep the others from running. */
  async run() {
    for (const { name, run } of this.steps.splice(0).reverse()) {
      const report = (e: unknown) => console.warn(`[shutdown] ${name}:`, e);
      const startedAt = Date.now();
      try {
        await this.withinTime(name, run);
        console.log(`[shutdown] ${name} took ${Date.now() - startedAt} ms`);
      } catch (e) {
        report(e);
      }
    }
  }

  /** A step that hangs must not keep the app from quitting: it is named in the log and the next step runs. */
  private async withinTime(name: string, run: () => unknown) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<void>((resolve) => {
      timer = setTimeout(() => {
        console.warn(`[shutdown] ${name} took longer than ${STEP_TIMEOUT_MS} ms; carrying on without it.`);
        resolve();
      }, STEP_TIMEOUT_MS);
    });

    try {
      await Promise.race([Promise.resolve().then(run), timeout]);
    } finally {
      clearTimeout(timer);
    }
  }
}
