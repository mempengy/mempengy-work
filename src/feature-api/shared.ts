/**
 * What both halves of a feature may use from the core: the manifest and the channels' types, the events of a run, and the theme's
 * words. This file only re-exports. Add to it deliberately, one name at a time.
 */
export { defineContract } from '../shared/contrib';
export type { Contract, ContribTool, FeatureManifest, ToolGroup } from '../shared/contrib';
export type { AgentEvent } from '../shared/events';
export { copy, theme } from '../themes/active';
