import { defineContract, type FeatureManifest } from '../../src/shared/contrib';

export const codegraph: FeatureManifest = {
  id: 'codegraph',
  tools: {
    codegraph_explore: {
      effect: 'read',
      chats: ['code'],
      subagentRead: true,
      limits: { repeat: 'guard', rereadable: true }
    }
  }
};

export interface CodeGraphApi {
  isEnabled: () => boolean;
  setEnabled: (on: boolean) => void;
}

export const codegraphContract = defineContract<CodeGraphApi>(codegraph.id);
