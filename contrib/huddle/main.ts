import type { MainFeature } from '../../src/feature-api/main';
import { exportHuddleData, importHuddleData, sweepHuddleData } from './server/data';
import type { HuddleDatabase } from './server/db-types';
import { createHuddle } from './server/feature';
import { HuddleSettingsStore } from './server/settings';
import { HUDDLE_STEPS } from './server/steps';
import { huddle } from './shared';

/** The huddle joins like any feature, with the capabilities its manifest declares and a database of its own. */
export const huddleMain: MainFeature = {
  manifest: huddle,
  setup(context) {
    const { db, threads, transcripts, settings } = context.core!;
    const database = context.database<HuddleDatabase>(HUDDLE_STEPS);
    const {
      id: _id,
      hooks,
      ...parts
    } = createHuddle({
      db,
      database,
      threads,
      transcripts,
      settings,
      huddleSettings: new HuddleSettingsStore(context.settings)
    });

    return {
      ...parts,
      fullHooks: hooks,
      exportData: () => exportHuddleData(database),
      importData: (exported, importedChatIds, shift) => importHuddleData(database, exported, importedChatIds, shift),
      sweepOrphans: (liveChatIds) => sweepHuddleData(database, liveChatIds)
    };
  }
};
