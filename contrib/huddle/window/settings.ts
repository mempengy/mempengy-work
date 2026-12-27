/** What the user chose about huddles, as the main process last said. They live in the huddle's own file, not in the app's settings. */
import { signal } from '@preact/signals';
import { DEFAULT_HUDDLE_SETTINGS, type HuddleSettings } from '../common/settings';
import { currentPlace, guarded } from '../../../src/feature-api/renderer';
import { huddleClient } from './client';

/** Null until the first answer; read as the defaults, so huddles are off. */
export const huddleSettings = signal<HuddleSettings | null>(null);

export const huddleSettingsNow = (): HuddleSettings => huddleSettings.value ?? DEFAULT_HUDDLE_SETTINGS;

export const isHuddleEnabled = (): boolean => huddleSettingsNow().isEnabled;

export async function loadHuddleSettings(isCurrent: () => boolean) {
  huddleSettings.value = null;
  const next = await guarded(huddleClient.settings());
  if (isCurrent()) {
    huddleSettings.value = next ?? null;
  }
}

export async function updateHuddleSettings(patch: Partial<HuddleSettings>) {
  const place = currentPlace.peek();
  const next = await guarded(huddleClient.updateSettings(patch));
  if (next && currentPlace.peek() === place) {
    huddleSettings.value = next;
  }
}
