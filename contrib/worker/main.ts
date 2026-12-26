import type { MainFeature } from '../../src/feature-api/main';
import { createWorker } from './server/feature';
import { migrationModules } from './server/migrations';
import { worker } from './shared';

export const workerMain: MainFeature = {
  manifest: worker,
  async setup(context) {
    const { threads, settings, workspacesDir, notifyWhenAway } = context.core!;
    const database = await context.database(migrationModules);

    return createWorker({ context, database, threads, settings, worktreesDir: workspacesDir, notifyWhenAway });
  }
};
