/** Flow diagrams: interactive node-and-edge artifacts the user can pan, zoom and rearrange, made and changed by the agent's tools. */
import type { ContribTool, FeatureManifest } from '../../src/feature-api/contract';

const changing: ContribTool = { effect: 'internal', category: 'artifact', limits: { repeat: 'guard', changes: true } };

export const flow: FeatureManifest = {
  id: 'flow',
  // It reads and writes the chats' documents, signed and guarded like the other agents' writes.
  capabilities: ['core-stores'],
  artifactKinds: ['flow'],
  tools: { flow_create: changing, flow_update: changing, flow_patch: changing },
  toolGroups: {
    flow: {
      summary: 'interactive node-and-edge diagrams the user can pan, zoom and rearrange',
      tools: ['flow_create', 'flow_update', 'flow_patch'],
      guide:
        'For an interactive node-and-edge flow diagram that the user can pan, zoom, and rearrange, create a flow artifact with flow_create (update with flow_update, or change a few nodes and edges with flow_patch) and link it on its own line in a doc with [[flow:<id>|<title>]].'
    }
  }
};

declare module '../../src/shared/artifact-kinds' {
  interface FeatureArtifactKinds {
    flow: true;
  }
}
