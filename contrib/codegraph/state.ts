import { signal } from '@preact/signals';
import { contribClient } from '../../src/feature-api/renderer';
import { codegraphContract, DEFAULT_DIR_NAME } from './shared';

const api = contribClient(codegraphContract);

export const enabled = signal(false);
export const dirName = signal(DEFAULT_DIR_NAME);
export const restartRequired = signal(false);

export const loadSettings = async () => {
  const next = await api.getSettings();
  if (!next) {
    return;
  }

  enabled.value = next.enabled;
  dirName.value = next.dirName;
  restartRequired.value = next.restartRequired;
};

export const setEnabled = async (on: boolean) => {
  await api.setEnabled(on);
  enabled.value = on;
};

export const setDirName = async (nextDirName: string) => {
  const next = await api.setDirName(nextDirName);
  if (!next) {
    return;
  }

  dirName.value = next.dirName;
  restartRequired.value = next.restartRequired;
};
