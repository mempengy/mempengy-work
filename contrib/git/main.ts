import type { MainFeature } from '../../src/feature-api/main';
import { git } from './shared';
import { gitTools, gitWriteTools } from './tools';

export const gitMain: MainFeature = {
  manifest: git,
  setup: () => ({ tools: () => [...gitTools(), ...gitWriteTools()] })
};
