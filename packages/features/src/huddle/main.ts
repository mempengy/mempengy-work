import type { MainFeature } from '@mempengy/feature-api/main';
import { countNumberedRows, exportHuddleData, importHuddleData, sweepHuddleData } from './server/data';
import type { HuddleDatabase } from './server/db-types';
import { HuddleRecords } from './server/records';
import { createHuddle } from './server/feature';
import { huddlesRunningElsewhere, type LeaseAwareContext } from './server/elsewhere';
import { HuddleSettingsStore } from './server/settings';
import { migrations } from './server/migrations';
import { huddle } from '@mempengy/shared/features/huddle/shared';

/** The huddle joins like any feature, with the capabilities its manifest declares and a database of its own. */
export const huddleMain: MainFeature = {
  manifest: huddle,
  async setup(context) {
    const { db, threads, transcripts, settings } = context.core!;
    const database = await context.database<HuddleDatabase>(migrations);
    const records = await HuddleRecords.open(database);
    const elsewhere = await huddlesRunningElsewhere(records, (context as LeaseAwareContext).isRunningElsewhere);
    const {
      id: _id,
      hooks,
      ...parts
    } = createHuddle({
      db,
      database: records,
      threads,
      transcripts,
      settings,
      huddleSettings: new HuddleSettingsStore(context.settings),
      elsewhere
    });

    return {
      ...parts,
      fullHooks: hooks,
      flush: () => records.flush(),
      exportData: async () => {
        await records.flush();
        return exportHuddleData(database);
      },
      importData: async (exported, importedChatIds, shift) => {
        await records.flush();
        await records.reserveIds(countNumberedRows(exported));
        await importHuddleData(database, exported, importedChatIds, { ...shift, nextId: () => records.nextId('messages') });
        await records.reload();
      },
      sweepOrphans: async (liveChatIds) => {
        await records.flush();
        await sweepHuddleData(database, liveChatIds);
        await records.reload();
      }
    };
  }
};
