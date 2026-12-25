/**
 * What both halves of a feature may use from the core: the manifest and the channels' types, the events of a run, and the theme's
 * words. This file only re-exports. Add to it deliberately, one name at a time.
 */
export { defineContract } from '../shared/contrib';
export type { Contract, ContribTool, FeatureManifest, ToolGroup } from '../shared/contrib';
export type { AgentEvent } from '../shared/events';
export { copy, theme } from '../themes/active';
export { featureCopy } from '../themes/feature-copy';

// What the browser uses.
export { isConsequential } from '../shared/consequential';
export { errorMessage } from '../shared/errors';
export { DEFAULT_PERSONA } from '../shared/ipc';
export { chatModelOf } from '../shared/ipc/settings';
export { isEnter } from '../shared/keys';
export { findModel } from '../shared/model-ref';
export { sensitivePath } from '../shared/sensitive-paths';
export type { Block } from '../shared/transcript';
export { seesImages } from '../shared/vision';
export { roundedBounds, sameBounds } from '../renderer/src/lib/format';
export type { Bounds } from '../renderer/src/lib/format';

// What the office uses.
export type { Actor } from '../shared/actor';
export { NO_BLOCK } from '../shared/block-ids';
export type { Artifact, Comment, FileAnchor, SearchProviderId } from '../shared/ipc';
export { dropDanglingParts } from '../shared/ooxml';

// What the visuals uses.
export { FRAME_HEIGHT, clampHeight } from '../shared/shown';
export type { Shown } from '../shared/shown';

// What the memory uses.
