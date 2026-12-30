import { defineContract, type FeatureManifest } from '../../feature-api/contract';

export const DEFAULT_DIR_NAME = '.codegraph';

/** Plain folder name inside each project root: no path separators, no "..", not ".". */
export function isValidDirName(raw: string): boolean {
  const name = raw.trim();

  return name.length > 0 && name !== '.' && !name.includes('..') && !name.includes('/') && !name.includes('\\');
}

export interface CodeGraphSettingsState {
  enabled: boolean;
  dirName: string;
  restartRequired: boolean;
}

export interface CodeGraphApi {
  getSettings: () => CodeGraphSettingsState;
  setEnabled: (on: boolean) => void;
  setDirName: (dirName: string) => CodeGraphSettingsState;
}

export const codegraphContract = defineContract<CodeGraphApi>('codegraph', {
  placement: {
    getSettings: 'control',
    setEnabled: 'control',
    setDirName: 'control'
  }
});

export const codegraph: FeatureManifest = {
  id: 'codegraph',
  ipc: codegraphContract,
  needsFilesHere: true,
  tools: {
    codegraph_explore: {
      effect: 'read',
      chats: ['code'],
      subagentRead: true,
      limits: { repeat: 'guard', rereadable: true }
    }
  }
};
