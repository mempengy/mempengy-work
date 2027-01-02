/**
 * What the main half of a feature may use from the core. This file only re-exports, so the core can move any of it as long as it keeps
 * these names. A feature imports from here and from nowhere else in `src/`, unless its manifest declares capabilities (see
 * `CAPABILITIES` in `src/shared/contrib.ts`). Add to it deliberately, one name at a time.
 */

// Describing and running a feature.
export { implement, implementPart } from '@mempengy/core/contrib-host/types';
export type {
  ControlContext,
  ControlHalf,
  DesktopClientBridgeContext,
  DesktopClientBridgeHandler,
  DesktopClientBridgeHost,
  FeatureClientBridge,
  FeatureContext,
  FeatureHooks,
  FeatureIpc,
  FeatureRuntime,
  MainFeature,
  SandboxHandle
} from '@mempengy/core/contrib-host/types';

// Bringing a git provider, and using the person's git hosting.
export { defineGitProvider } from '@mempengy/core/git-hosting/contract';
export type {
  GitAuthSpec,
  GitHttp,
  GitIdentity,
  GitOAuthEndpoints,
  GitOAuthSpec,
  GitProvider,
  GitRemoteMatcher,
  GitReviewApi,
  GitServer,
  GitTransport,
  PublicServer
} from '@mempengy/core/git-hosting/contract';
export type { BoundReviewApi, FeatureGitHosting, GitCommandEnv } from '@mempengy/core/git-hosting/feature-port';
export {
  estimateDiffTokens,
  extractHunkContext,
  formatNumberedDiff,
  parseSingleFilePatch,
  parseUnifiedDiff,
  resolveDiffAnchor
} from '@mempengy/shared/git-hosting/diff-parser';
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
} from '@mempengy/shared/git-hosting/review';
export type { GitAccountInfo, GitAuthMethod, GitRemoteRepo, GitServerInfo, GitServerOrigin } from '@mempengy/shared/git-hosting/types';
// By the files that declare them, not the storage layer's index: a feature's working half must not bring a database with it.
export {
  col,
  defineSchema,
  type ColumnDef,
  type FullTextColumnDef,
  type FullTextIndexDef,
  type IndexDef,
  type SchemaDef,
  type TableDef
} from '@mempengy/core/storage/contracts/schema';
export type { BlobMeta, BlobRecord, BlobStore } from '@mempengy/core/storage/contracts/blob';
export type { MigrationBuilder, MigrationFile, NamedMigrations } from '@mempengy/core/storage/contracts/migration';
export type { CommentData, CoreData } from '@mempengy/core/data/types';

// Declaring a feature's data half.
export { read, write, type OperationTable } from '@mempengy/core/data/operation-table';
export type { FeatureData, FeatureDataSide } from '@mempengy/core/data/database/feature-data';

// Writing the agent's tools.
export { packToolResult, safe, threadOf, unpackToolResult, workspaceOf } from '@mempengy/core/agent/tools/tool-helpers';
export type { PackedToolResult, ToolConfig } from '@mempengy/core/agent/tools/tool-helpers';
export { authorArg, baseVersionArg, idArg, replaceArg, titleArg } from '@mempengy/core/agent/tools/artifact-args';
export { assertWritable, foldersOf, rootFor, writableFoldersOf } from '@mempengy/core/agent/roots';
export { inWorkspace, relativeTo } from '@mempengy/core/agent/workspace-path';

// Serving files to pages.
export { FILE_SCHEME } from '@mempengy/core/file-scheme';
export { printHtmlToPdf } from '@mempengy/core/export/print-html';

// Keeping files, and running git.
export { DISK_FILES, readJson, readText, writeAtomic, writeJson } from '@mempengy/core/json-file';
export type { TextFiles } from '@mempengy/core/json-file';

export type { GatewaySecretRule, KeptByFeature } from '@mempengy/core/contrib-host/types';
export { AS_CONFIGURED_ENV, gitExec, gitRaw, runGit, SAFE as SAFE_GIT_COMMANDS } from '@mempengy/core/git';
export type { GitExecOptions, GitExecResult } from '@mempengy/core/git';

// Models.
export { CustomOpenAIProvider } from '@mempengy/core/agent/providers/custom';
export type { ModelProvider, ProviderModelEntry, ProviderRequestContext } from '@mempengy/core/agent/providers/types';
export type { ModelInfo, ModelProfile, ProfileSettings } from '@mempengy/core/agent/profiles';

// What the browser uses.
export { CURSOR_PAINTER } from '@mempengy/core/agent-cursor';
export { CONTENT_TYPES, frameCsp } from '@mempengy/core/frame-policy';
export { thumbnail } from '@mempengy/core/thumbnail';

// What the office uses.
export { refuseAmbiguous } from '@mempengy/core/agent/tools/artifact-session';
export { ClaimGuard } from '@mempengy/core/agent/tools/claim-guard';
export type { ClaimAccess } from '@mempengy/core/agent/tools/claim-guard';
export { PAGE_ONLY, placeless } from '@mempengy/core/agent/tools/claim-rules';
export type { Part, PartRules } from '@mempengy/core/agent/tools/claim-rules';
export { inFolders } from '@mempengy/core/agent/folder-paths';
export type { ArtifactStore } from '@mempengy/core/artifacts';
export type { AnchoredComment, FileEngine, FollowedAnchor } from '@mempengy/core/file-engine';
export { extractText } from '@mempengy/core/agent/documents/documents';

// OAuth 2.0 flows (PKCE loopback & Device Authorization Grant).
export {
  DeviceAuthError,
  isSafeAuthUrl,
  pollDeviceToken,
  refreshAccessToken,
  startDeviceAuth,
  type DeviceAuthorization,
  type DeviceCodeFlowConfig,
  type OAuthTokenResult
} from '@mempengy/core/agent/providers/auth/device-code';
export {
  buildPkceAuthorizeUrl,
  exchangePkceCode,
  generatePkcePair,
  listenForPkceCallback,
  type PkceFlowConfig
} from '@mempengy/core/agent/providers/auth/pkce';
// What the a2ui uses.
export { ArtifactSession } from '@mempengy/core/agent/tools/artifact-session';

// What the computer uses.
export { AGENT_CURSOR_COLOR, CURSOR_DRAG_MS, CURSOR_MOVE_MS } from '@mempengy/core/agent-cursor';
export { KEEP_SCREENSHOTS } from '@mempengy/core/agent/screenshots';
export type { FirstPartyStartDeps } from '@mempengy/core/first-party';
export { markOverlay } from '@mempengy/core/overlay-windows';

// What the flow uses.

// What the html uses.

// What the huddle uses.
export type { AgentExtension } from '@mempengy/core/agent/extension';
export { SILENT_MARKER } from '@mempengy/core/agent/silent';
export { Changed } from '@mempengy/core/changes';
export type { Wait } from '@mempengy/core/claim-line';
export { ClaimStore, locksOf } from '@mempengy/core/claims';
export type { ThreadStore } from '@mempengy/core/threads';
export { lineOfAnchor } from '@mempengy/core/file-engine';
export type { FirstPartyFeature } from '@mempengy/core/first-party';
export type { RunHooks, TurnOutcome, UserMessage } from '@mempengy/core/run-hooks';
export type { Settings } from '@mempengy/core/settings';
export type { SettingsFile } from '@mempengy/core/settings-file';
export type { Fork, ThreadHooks } from '@mempengy/core/thread-hooks';
export type { TranscriptStore } from '@mempengy/core/transcript-store';
export type { ImportShift } from '@mempengy/core/transfer/shift';

// What the worker uses.
