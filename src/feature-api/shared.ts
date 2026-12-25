/**
 * What both halves of a feature may use from the core: the manifest and the channels' types, the events of a run, and the theme's
 * words. This file only re-exports. Add to it deliberately, one name at a time.
 */
export { defineContract } from './contract';
export type { Contract, ContribTool, FeatureManifest, ToolGroup } from './contract';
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

// What the a2ui uses.
export { isRecord } from '../shared/guards';
export type { ArtifactVersion } from '../shared/ipc';

// What the computer uses.
export type { Decision } from '../shared/events';
export { kindHas } from '../shared/thread-kinds';

// What the flow uses.

// What the html uses.

// What the huddle uses.
export { agentActor, agentIdOf } from '../shared/actor';
export { askMessage, withAlsoAsked } from '../shared/comment-asks';
export type { FeatureEvent, PermissionMode, RunRole, ThreadMode } from '../shared/events';
export { splitArtifactMarkers } from '../shared/inline-artifact-links';
export type { HatInput, ThreadItem, ThreadRow } from '../shared/ipc';
export { applyMention, mentionQuery, mentionedMembers } from '../shared/mentions';
export { modelLabel } from '../shared/model-ref';
export { DEFAULT_PARALLEL_AGENTS, PARALLEL_AGENTS_RANGE } from '../shared/parallel-agents';
export { categoryOf } from '../shared/policy';
export { isPlanApproval, shouldShowInitialThinking, thinkingStartedAt } from '../shared/transcript';
export type { Status, TState } from '../shared/transcript';
export { Avatar, Queue, Waiting } from '../themes/active-visuals';
export { EYEWEAR_IDS, HEADWEAR_IDS, OUTFIT_IDS, PROP_IDS, normalizeLook } from '../themes/avatar-ids';
export type { AvatarLook } from '../themes/avatar-ids';
export { FIELD_IDS, guessField, pickLook } from '../themes/avatar-looks';
export type { FieldId } from '../themes/avatar-looks';

// What the worker uses.
export type { FinishedWork } from '../shared/events';
export type { ContentHit } from '../shared/ipc/chats';
export type { Orchestrator } from '../shared/ipc/settings';
export { HIT_END, HIT_START } from '../shared/search';
