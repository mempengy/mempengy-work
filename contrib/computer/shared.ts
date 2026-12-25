/** Computer use: seeing and controlling other apps on the Mac. This part carries what the agent is told and the guard that sends shell commands back to it. */
import type { FeatureManifest } from '../../src/shared/contrib';

export const computer: FeatureManifest = {
  id: 'computer',
  capabilities: ['agent-extension']
};
