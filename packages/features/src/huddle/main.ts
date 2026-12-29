import type { MainFeature } from '@mempengy/feature-api/main';
import { huddleData } from './data';
import { huddleControl } from './server/control';
import { HuddleRecords } from './server/records';
import { createHuddle } from './server/feature';
import { huddlesRunningElsewhere } from './server/elsewhere';
import { shiftExported } from './server/import-shift';
import { HuddleSettingsStore } from './server/settings';
import { huddle } from '@mempengy/shared/features/huddle/shared';

/** The huddle joins like any feature, with the capabilities its manifest declares and data of its own. */
export const huddleMain: MainFeature = {
  manifest: huddle,
  dataHalf: huddleData,
  controlSetup: huddleControl,
  async setup(context) {
    const { appData, threads, transcripts, settings } = context.core!;
    const kept = context.dataClient(huddleData.operations);
    const records = await HuddleRecords.open(kept);
    const elsewhere = await huddlesRunningElsewhere(records, context.isRunningElsewhere);
    const {
      id: _id,
      hooks,
      ...parts
    } = createHuddle({
      appData,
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

        return kept.rows.load();
      },
      importData: async (exported, importedChatIds, shift) => {
        await records.flush();
        await kept.rows.import(shiftExported(exported, shift), [...importedChatIds]);
        await records.reload();
      },
      sweepOrphans: async (liveChatIds) => {
        await records.flush();
        await kept.rows.sweep([...liveChatIds]);
        await records.reload();
      }
    };
  }
};
