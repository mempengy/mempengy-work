import type { MainFeature } from '../../src/feature-api/main';
import { kindHas } from '../../src/feature-api/shared';
import type { ComputerDatabase } from './server/chat-access';
import { createComputer } from './server/feature';
import { migrationModules } from './server/migrations';
import { computer } from './shared';

/** Computer use as a feature: its tools, its approval cards' answers, what each chat was allowed, and its setting. */
export const computerMain: MainFeature = {
  manifest: computer,
  async setup(context) {
    const { threads, settings } = context.core!;
    const database = await context.database<ComputerDatabase>(migrationModules);

    return createComputer({
      context,
      database,
      worksAlone: (threadId) => kindHas(threads.cached(threadId)?.kind, 'worksAlone'),
      personaName: () => settings.profile.personaName
    });
  }
};
