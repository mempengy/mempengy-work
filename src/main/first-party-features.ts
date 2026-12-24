/** The first-party features, in the order their parts are asked. The only file outside a feature's folder that imports one. */
import type { FirstPartyFeature } from './first-party';
import { createHuddle } from './huddle/feature';
import type { Models } from './boot/models';

export function createFirstPartyFeatures({ db, threads, transcripts, settings }: Models): FirstPartyFeature[] {
  return [createHuddle({ db, threads, transcripts, settings })];
}
