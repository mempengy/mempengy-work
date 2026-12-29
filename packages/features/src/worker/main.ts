import { implementPart, type MainFeature } from '@mempengy/feature-api/main';
import { workerContract } from '@mempengy/shared/features/worker/common/ipc';
import { workerData } from './data';
import { createWorker } from './server/feature';
import { worker } from '@mempengy/shared/features/worker/shared';

export const workerMain: MainFeature = {
  manifest: worker,
  dataHalf: workerData,
  // Workers are shown only while they work, which is where the agent is.
  controlSetup: () => ({ ipc: implementPart(workerContract, { list: () => [] }) }),
  async setup(context) {
    const { threads, settings, workspacesDir, notifyWhenAway } = context.core!;
    const kept = context.dataClient(workerData.operations);

    return createWorker({ context, kept, threads, settings, worktreesDir: workspacesDir, notifyWhenAway, isRunningElsewhere: context.isRunningElsewhere });
  }
};
