import { signal } from '@preact/signals';
import { contribClient, currentPlace, guarded } from '../../src/feature-api/renderer';
import { codegraphContract, DEFAULT_DIR_NAME } from './shared';

const api = contribClient(codegraphContract);

export const enabled = signal(false);
export const dirName = signal(DEFAULT_DIR_NAME);
export const restartRequired = signal(false);

export const loadSettings = async (isCurrent: () => boolean) => {
  enabled.value = false;
  dirName.value = DEFAULT_DIR_NAME;
  restartRequired.value = false;
  const next = await guarded(api.getSettings());
  if (!isCurrent() || !next) {
    return;
  }

  enabled.value = next.enabled;
  dirName.value = next.dirName;
  restartRequired.value = next.restartRequired;
};

export const setEnabled = async (on: boolean) => {
  const place = currentPlace.peek();
  await api.setEnabled(on);
  if (currentPlace.peek() === place) {
    enabled.value = on;
  }
};

export const setDirName = async (nextDirName: string) => {
  const place = currentPlace.peek();
  const next = await api.setDirName(nextDirName);
  if (!next || currentPlace.peek() !== place) {
    return;
  }

  dirName.value = next.dirName;
  restartRequired.value = next.restartRequired;
};
