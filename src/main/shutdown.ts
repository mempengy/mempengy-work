/** What quitting has to shut down. Each part is added where it is made, so startup that got only halfway shuts down only what it made. */
export class Shutdown {
  private steps: { name: string; run: () => unknown }[] = [];

  add(name: string, run: () => unknown) {
    this.steps.push({ name, run });
  }

  /** Runs the steps once, the last one added first: a part goes before what it was built on. One that fails does not keep the others from running. */
  run() {
    for (const { name, run } of this.steps.splice(0).reverse()) {
      const report = (e: unknown) => console.warn(`[shutdown] ${name}:`, e);
      try {
        // The app does not wait for one that takes a while.
        void Promise.resolve(run()).catch(report);
      } catch (e) {
        report(e);
      }
    }
  }
}
