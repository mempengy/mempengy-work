/**
 * What a feature's manifest and its channel files may use. The core's own tables are built from the manifests, so this file must not reach
 * back to any of them: it holds only the contract helpers. Everything else a feature needs is in `shared.ts`.
 */
export { agentActor, agentIdOf } from '../actor';
export { defineContract } from '../contrib';
export type { Contract, ContribTool, FeatureManifest, ToolGroup } from '../contrib';
