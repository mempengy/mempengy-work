/** What the user chose about huddles, as the main process last said. They live in the huddle's own file, not in the app's settings. */
import { signal } from '@preact/signals';
import { DEFAULT_HUDDLE_SETTINGS, type HuddleSettings } from '../../../shared/huddle/settings';
import { api } from '../api';
import { guarded } from '../state/notice';

/** Null until the first answer; read as the defaults, so huddles are off. */
export const huddleSettings = signal<HuddleSettings | null>(null);

export const huddleSettingsNow = (): HuddleSettings => huddleSettings.value ?? DEFAULT_HUDDLE_SETTINGS;

export const isHuddleEnabled = (): boolean => huddleSettingsNow().isEnabled;

export async function loadHuddleSettings() {
  huddleSettings.value = (await api.huddle.settings().catch(() => null)) ?? huddleSettings.value;
}

export async function updateHuddleSettings(patch: Partial<HuddleSettings>) {
  huddleSettings.value = (await guarded(api.huddle.updateSettings(patch))) ?? huddleSettings.value;
}
