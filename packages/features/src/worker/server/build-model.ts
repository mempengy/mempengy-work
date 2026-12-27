// While Orchestrator is on, a worker is one more builder: its chat runs on the Build model.
import type { RunHooks } from '@mempengy/feature-api/main';
import type { Orchestrator } from '@mempengy/shared/feature-api/shared';
import type { WorkerStore } from './store';

/** The model a worker runs on, or undefined when Orchestrator is off and it runs on the app's single model. */
export const workerModelOf = (orchestrator: Orchestrator): string | undefined =>
  orchestrator.isOn ? orchestrator.build || orchestrator.design || undefined : undefined;

/**
 * Sets it as the model of every run of a worker's chat, its first and its later ones. A run whose model a feature chose is not
 * orchestrated, so a worker is not offered the builder and does not hand its edits on.
 */
export function workerModelHooks(workers: Pick<WorkerStore, 'get'>, orchestrator: () => Orchestrator): RunHooks {
  return {
    options: (threadId) => {
      const model = workers.get(threadId) ? workerModelOf(orchestrator()) : undefined;

      return model ? { model } : undefined;
    }
  };
}
