import type { MainFeature } from '../../src/main/contrib-host/types';
import { createHuddle } from '../../src/main/huddle/feature';
import { HuddleSettingsStore } from '../../src/main/huddle/settings';
import { huddle } from './shared';

/** The huddle joins like any feature, with the capabilities its manifest declares. */
export const huddleMain: MainFeature = {
  manifest: huddle,
  setup(context) {
    const { db, threads, transcripts, settings } = context.core!;
    const { id: _id, ...privileged } = createHuddle({ db, threads, transcripts, settings, huddleSettings: new HuddleSettingsStore(context.settings) });

    return { privileged };
  }
};
