import type { MainFeature } from '@mempengy/feature-api/main';
import type { WorkerDatabase } from './server/store';
import { createWorker } from './server/feature';
import { migrations } from './server/migrations';
import { worker } from '@mempengy/shared/features/worker/shared';
import type { FeatureContext } from '@mempengy/feature-api/main';

/**
 * MERGE: the feature context has no way to ask this yet. Core is to give `isRunningElsewhere`, backed by `RunLeases.isHeldElsewhere`.
 * Without it nothing is taken to run elsewhere, as with one server.
 */
type LeaseAwareContext = FeatureContext & { isRunningElsewhere?: (threadId: string) => Promise<boolean> };

export const workerMain: MainFeature = {
  manifest: worker,
  async setup(context) {
    const { threads, settings, workspacesDir, notifyWhenAway } = context.core!;
    const database = await context.database<WorkerDatabase>(migrations);

    const { isRunningElsewhere } = context as LeaseAwareContext;

    return createWorker({ context, database, threads, settings, worktreesDir: workspacesDir, notifyWhenAway, isRunningElsewhere });
  }
};
