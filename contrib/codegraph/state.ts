import { signal } from '@preact/signals';
import { contribClient } from '@/contrib-host/client';
import { codegraphContract } from './shared';

const api = contribClient(codegraphContract);

export const enabled = signal(false);
export const loadEnabled = async () => void (enabled.value = !!(await api.isEnabled()));
export const setEnabled = async (on: boolean) => {
  await api.setEnabled(on);
  enabled.value = on;
};
