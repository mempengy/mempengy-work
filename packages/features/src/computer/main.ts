import type { MainFeature } from '@mempengy/feature-api/main';
import { kindHas } from '@mempengy/shared/feature-api/shared';
import { computerData } from './data';
import { createRemoteComputer } from './server/remote-feature';
import { computer } from '@mempengy/shared/features/computer/shared';

/** Computer use as a feature: Desktop runs Cua Driver + overlay locally; containers proxy through ClientBridge when Desktop opts in. */
export const computerMain: MainFeature = {
  manifest: computer,
  dataHalf: computerData,
  async setup(context) {
    const kept = context.dataClient(computerData.operations);
    const worksAlone = (threadId: string) => kindHas(context.chatKind(threadId), 'worksAlone');

    if (!context.runtime.isDesktop) {
      return createRemoteComputer({ context, kept, worksAlone });
    }

    const { createComputer } = await import('./server/feature');

    return createComputer({
      context,
      kept,
      worksAlone,
      personaName: () => context.personaName()
    });
  }
};
