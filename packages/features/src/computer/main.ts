import type { MainFeature } from '@mempengy/feature-api/main';
import { kindHas } from '@mempengy/shared/feature-api/shared';
import type { ComputerDatabase } from './server/chat-access';
import { createComputer } from './server/feature';
import { migrations } from './server/migrations';
import { computer } from '@mempengy/shared/features/computer/shared';

/** Computer use as a feature: its tools, its approval cards' answers, what each chat was allowed, and its setting. */
export const computerMain: MainFeature = {
  manifest: computer,
  async setup(context) {
    const { threads, settings } = context.core!;
    const database = await context.database<ComputerDatabase>(migrations);

    return createComputer({
      context,
      database,
      worksAlone: (threadId) => kindHas(threads.cached(threadId)?.kind, 'worksAlone'),
      personaName: () => settings.profile.personaName
    });
  }
};
