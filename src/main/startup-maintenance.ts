/** Conditions sampled only while startup chores remain. No keyboard or mouse events are recorded. */
export interface MaintenanceLoad {
  idleSeconds: number;
  constrained: boolean;
  busy: boolean;
}

export interface StartupTask {
  name: string;
  run: () => unknown;
}

const RETRY_MS = 2000;
const MAX_WAIT_MS = 45000;

/**
 * Give the foreground a head start. Check for a quiet interval before each job, including after
 * an asynchronous job finishes. A continuously active user still gets eventual maintenance.
 */
export function scheduleStartupTasks(tasks: StartupTask[], sample: () => MaintenanceLoad) {
  let next = 0;
  let stopped = false;
  let waited = 0;
  let timer = setTimeout(tick, 3000);

  async function tick() {
    if (stopped || next === tasks.length) {
      return;
    }

    let load: MaintenanceLoad;
    try {
      load = sample();
    } catch {
      // Power information is optional on some systems.
      load = { idleSeconds: 5, busy: false, constrained: true };
    }

    const quiet = load.constrained ? 5 : 2;
    if ((load.busy || load.idleSeconds < quiet) && waited < MAX_WAIT_MS) {
      const delay = Math.min(MAX_WAIT_MS - waited, load.constrained ? 5000 : RETRY_MS);
      waited += delay;
      timer = setTimeout(tick, delay);

      return;
    }

    const task = tasks[next++];
    try {
      await task.run();
    } catch (error) {
      console.warn(`[maintenance] ${task.name}`, error);
    }

    if (!stopped && next < tasks.length) {
      waited = 0;
      timer = setTimeout(tick, load.constrained ? 5000 : RETRY_MS);
    }
  }

  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}
