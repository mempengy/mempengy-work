import type { MainFeature } from '../../src/main/contrib-host/types';
import { git } from './shared';
import { gitTools, gitWriteTools } from './tools';

export const gitMain: MainFeature = {
  manifest: git,
  setup: () => ({ tools: () => [...gitTools(), ...gitWriteTools()] })
};
