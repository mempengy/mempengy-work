import type { MainFeature } from '@mempengy/feature-api/main';
import { kindHas } from '@mempengy/shared/feature-api/shared';
import { computerData } from './data';
import { createComputer } from './server/feature';
import { computer } from '@mempengy/shared/features/computer/shared';

/** Computer use as a feature: its tools, its approval cards' answers, what each chat was allowed, and its setting. */
export const computerMain: MainFeature = {
  manifest: computer,
  dataHalf: computerData,
  async setup(context) {
    const { threads, settings } = context.core!;

    return createComputer({
      context,
      kept: context.dataClient(computerData.operations),
      worksAlone: (threadId) => kindHas(threads.cached(threadId)?.kind, 'worksAlone'),
      personaName: () => settings.profile.personaName
    });
  }
};
