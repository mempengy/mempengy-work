/** What the user chose about huddles, as the main process last said. They live in the huddle's own file, not in the app's settings. */
import { signal } from '@preact/signals';
import { DEFAULT_HUDDLE_SETTINGS, type HuddleSettings } from '../../../../contrib/huddle/common/settings';
import { guarded } from '../state/notice';
import { huddleClient } from './client';

/** Null until the first answer; read as the defaults, so huddles are off. */
export const huddleSettings = signal<HuddleSettings | null>(null);

export const huddleSettingsNow = (): HuddleSettings => huddleSettings.value ?? DEFAULT_HUDDLE_SETTINGS;

export const isHuddleEnabled = (): boolean => huddleSettingsNow().isEnabled;

export async function loadHuddleSettings() {
  huddleSettings.value = (await huddleClient.settings().catch(() => null)) ?? huddleSettings.value;
}

export async function updateHuddleSettings(patch: Partial<HuddleSettings>) {
  huddleSettings.value = (await guarded(huddleClient.updateSettings(patch))) ?? huddleSettings.value;
}
