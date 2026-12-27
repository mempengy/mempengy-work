import { signal } from '@preact/signals';
import { contribClient, currentPlace, guarded } from '../../src/feature-api/renderer';
import { scratchpadContract } from './shared';

export const api = contribClient(scratchpadContract);

export const enabled = signal(false);
export const loadEnabled = async (isCurrent: () => boolean) => {
  enabled.value = false;
  const next = await guarded(api.isEnabled());
  if (isCurrent()) {
    enabled.value = !!next;
  }
};
export const setEnabled = async (on: boolean) => {
  const place = currentPlace.peek();
  await api.setEnabled(on);
  if (currentPlace.peek() === place) {
    enabled.value = on;
  }
};
