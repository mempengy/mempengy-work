import type { MainFeature } from '../../src/main/contrib-host/types';
import { kindHas } from '../../src/shared/thread-kinds';
import { createComputer } from './server/feature';
import { COMPUTER_STEPS } from './server/database-steps';
import { computer } from './shared';

/** Computer use as a feature: its tools, its approval cards' answers, what each chat was allowed, and its setting. */
export const computerMain: MainFeature = {
  manifest: computer,
  setup(context) {
    const { threads, settings } = context.core!;
    const database = context.database(COMPUTER_STEPS);

    return createComputer({
      context,
      database,
      worksAlone: (threadId) => kindHas(threads.summary(threadId)?.kind, 'worksAlone'),
      personaName: () => settings.profile.personaName
    });
  }
};
