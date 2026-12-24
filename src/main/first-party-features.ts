/** The first-party features, in the order their parts are asked. The only file outside a feature's folder that imports one. */
import { join } from 'node:path';
import type { FirstPartyFeature } from './first-party';
import { createHuddle } from './huddle/feature';
import type { Models } from './boot/models';
import { HuddleSettingsStore } from './huddle/settings';
import type { AppPaths } from './paths';
import { createSettingsFile } from './settings-file';

export function createFirstPartyFeatures(paths: AppPaths, { db, threads, transcripts, settings }: Models): FirstPartyFeature[] {
  // The same folder as the settings of the features in `contrib/`.
  const huddleSettings = new HuddleSettingsStore(createSettingsFile(join(paths.config, 'contrib'), 'huddle'));

  return [createHuddle({ db, threads, transcripts, settings, huddleSettings })];
}
