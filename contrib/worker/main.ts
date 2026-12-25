import type { MainFeature } from '../../src/main/contrib-host/types';
import { createWorker } from './server/feature';
import { moveLegacyWorkers } from './server/legacy';
import { WORKER_STEPS } from './server/steps';
import { worker } from './shared';

export const workerMain: MainFeature = {
  manifest: worker,
  setup(context) {
    const { db, threads, settings, workspacesDir, notifyWhenAway } = context.core!;
    const database = context.database(WORKER_STEPS);
    moveLegacyWorkers(db, database);

    return createWorker({ context, database, threads, settings, worktreesDir: workspacesDir, notifyWhenAway });
  }
};
