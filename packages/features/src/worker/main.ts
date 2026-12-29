import type { MainFeature } from '@mempengy/feature-api/main';
import type { WorkerDatabase } from './server/store';
import { createWorker } from './server/feature';
import { migrations } from './server/migrations';
import { worker } from '@mempengy/shared/features/worker/shared';

export const workerMain: MainFeature = {
  manifest: worker,
  async setup(context) {
    const { threads, settings, workspacesDir, notifyWhenAway } = context.core!;
    const database = await context.database<WorkerDatabase>(migrations);

    return createWorker({ context, database, threads, settings, worktreesDir: workspacesDir, notifyWhenAway, isRunningElsewhere: context.isRunningElsewhere });
  }
};
