import { contribClient, currentPlace, featureSettings, guarded } from '@mempengy/feature-api/renderer';
import { DEFAULT_HUDDLE_SETTINGS, type HuddleSettings } from '@mempengy/shared/features/huddle/common/settings';
import { huddleContract } from '@mempengy/shared/features/huddle/common/ipc';

const client = (placeId: string | null) => contribClient(huddleContract, placeId);

export const huddleSettings = featureSettings(DEFAULT_HUDDLE_SETTINGS, (placeId) => client(placeId).settings());
export const huddleSettingsNow = huddleSettings.read;
export const isHuddleEnabled = (placeId = currentPlace.value) => huddleSettings.read(placeId).isEnabled;

export async function updateHuddleSettings(patch: Partial<HuddleSettings>, placeId: string | null) {
  await guarded(huddleSettings.update(placeId, client(placeId).updateSettings(patch)));
}
