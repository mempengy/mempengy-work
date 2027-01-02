/**
 * What both halves of a feature may use from the core: the manifest and the channels' types, the events of a run, and the theme's
 * words. This file only re-exports. Add to it deliberately, one name at a time.
 */
export { defineContract } from './contract';
export type { Contract, ContribTool, FeatureManifest, ToolGroup } from './contract';
export type { AgentEvent } from '../events';
export { copy, theme } from '@mempengy/themes/active';
export { featureCopy } from '@mempengy/themes/feature-copy';

// What the browser uses.
export { isConsequential } from '../consequential';
export { errorMessage } from '../errors';
export { DEFAULT_PERSONA } from '../ipc';
export { chatModelOf } from '../ipc/settings';
export { isEnter } from '../keys';
export { findModel } from '../model-ref';
export { sensitivePath } from '../sensitive-paths';
export type { Block } from '../transcript';
export { seesImages } from '../vision';
export { roundedBounds, sameBounds } from '../bounds';
export type { Bounds } from '../bounds';

// What the office uses.
export type { Actor } from '../actor';
export { NO_BLOCK } from '../block-ids';
export type { Artifact, Comment, FileAnchor } from '../ipc';

// What the visuals uses.
export { FRAME_SCHEME } from '../frame-scheme';

// Skills types.
export type { SkillInfo } from '../ipc';

// What the a2ui uses.
export { isRecord } from '../guards';
export type { ArtifactVersion } from '../ipc';

// What the computer uses.
export type { Decision } from '../events';
export { kindHas } from '../thread-kinds';
export { decodePlaceId, placeOf } from '../place-id';

// What the flow uses.

// What the html uses.

// What the huddle uses.
export { agentActor, agentIdOf } from '../actor';
export { askMessage, withAlsoAsked } from '../comment-asks';
export type { FeatureEvent, PermissionMode, RunRole, ThreadMode } from '../events';
export { splitArtifactMarkers } from '../inline-artifact-links';
export type { HatInput, ThreadItem, ThreadRow } from '../ipc';
export { applyMention, mentionQuery, mentionedMembers } from '../mentions';
export { modelLabel } from '../model-ref';
export { DEFAULT_PARALLEL_AGENTS, PARALLEL_AGENTS_RANGE } from '../parallel-agents';
export { categoryOf } from '../policy';
export { isPlanApproval, shouldShowInitialThinking, thinkingStartedAt } from '../transcript';
export type { Status, TState } from '../transcript';
export { Avatar, Queue, Waiting } from '@mempengy/themes/active-visuals';
export { EYEWEAR_IDS, HEADWEAR_IDS, OUTFIT_IDS, PROP_IDS, normalizeLook } from '@mempengy/themes/avatar-ids';
export type { AvatarLook } from '@mempengy/themes/avatar-ids';
export { FIELD_IDS, guessField, pickLook } from '@mempengy/themes/avatar-looks';
export type { FieldId } from '@mempengy/themes/avatar-looks';

// What the worker uses.
export type { FinishedWork } from '../events';
export type { ContentHit } from '../ipc/chats';
export type { Orchestrator } from '../ipc/settings';
export { HIT_END, HIT_START } from '../search';

// Git hosting and code review.
export { estimateDiffTokens, parseSingleFilePatch, parseUnifiedDiff } from '../git-hosting/diff-parser';
export type {
  ChangeRequest,
  ChangeRequestMatch,
  ChangeRequestQuery,
  ChangeRequestRef,
  ChangeRequestState,
  ChangeRequestSummary,
  CommentRef,
  CommentThread,
  CommitContext,
  DiffFile,
  DiffFileStatus,
  DiffHunk,
  DiffLine,
  DiffRefs,
  DiffSide,
  LineRange,
  NewThread,
  RepoRef,
  ReviewFilter,
  ReviewRepo,
  ThreadComment,
  ThreadRef,
  ThreadReply
} from '../git-hosting/review';
export type { GitAccountInfo, GitAuthMethod, GitRemoteRepo, GitServerInfo, GitServerOrigin } from '../git-hosting/types';
