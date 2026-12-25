import { signal } from '@preact/signals';
import { contribClient } from '../../src/feature-api/renderer';
import { scratchpadContract } from './shared';

export const api = contribClient(scratchpadContract);

export const enabled = signal(false);
export const loadEnabled = async () => void (enabled.value = !!(await api.isEnabled()));
export const setEnabled = async (on: boolean) => {
  await api.setEnabled(on);
  enabled.value = on;
};
