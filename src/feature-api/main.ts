/**
 * What the main half of a feature may use from the core. This file only re-exports, so the core can move any of it as long as it keeps
 * these names. A feature imports from here and from nowhere else in `src/`, unless its manifest declares capabilities (see
 * `CAPABILITIES` in `src/shared/contrib.ts`). Add to it deliberately, one name at a time.
 */

// Describing and running a feature.
export { implement } from '../main/contrib-host/types';
export type { FeatureContext, FeatureHooks, FeatureIpc, FeatureRuntime, MainFeature, SandboxHandle } from '../main/contrib-host/types';
export type { FeatureDb } from '../main/contrib-host/feature-database';
export { autoIdColumn, binaryColumnType, createSqliteCompilerDb } from '../main/persistence/migrator';
export {
  col,
  compileMigrationModulesToSqlite,
  defineSchema,
  type ColumnDef,
  type IndexDef,
  type MigrationModule,
  type SchemaDef,
  type TableDef
} from '../main/persistence/schema-dsl';
export type { AppDb, SqlDialect } from '../main/persistence';

// Writing the agent's tools.
export { safe, threadOf, workspaceOf } from '../main/agent/tools/tool-helpers';
export type { ToolConfig } from '../main/agent/tools/tool-helpers';
export { authorArg, baseVersionArg, idArg, replaceArg, titleArg } from '../main/agent/tools/artifact-args';
export { assertWritable, foldersOf, rootFor, writableFoldersOf } from '../main/agent/roots';
export { inWorkspace, relativeTo } from '../main/agent/workspace-path';

// Serving files to pages.
export { FILE_SCHEME } from '../main/file-scheme';
export { printHtmlToPdf } from '../main/export/print-html';

// Keeping files, and running git.
export { readJson, readText, writeAtomic, writeJson } from '../main/json-file';
export { gitExec, gitRaw, runGit, SAFE as SAFE_GIT_COMMANDS } from '../main/git';
export type { GitExecOptions, GitExecResult } from '../main/git';

// Models.
export { CustomOpenAIProvider } from '../main/agent/providers';
export type { ModelProvider, ProviderModelEntry, ProviderRequestContext } from '../main/agent/providers';
export type { ModelInfo, ModelProfile, ProfileSettings } from '../main/agent/profiles';

// What the browser uses.
export { CURSOR_PAINTER } from '../main/agent-cursor';
export { CONTENT_TYPES, frameCsp } from '../main/frame-policy';
export { thumbnail } from '../main/thumbnail';

// What the office uses.
export { refuseAmbiguous } from '../main/agent/tools/artifact-session';
export { ClaimGuard } from '../main/agent/tools/claim-guard';
export type { ClaimAccess } from '../main/agent/tools/claim-guard';
export { PAGE_ONLY, placeless } from '../main/agent/tools/claim-rules';
export type { Part, PartRules } from '../main/agent/tools/claim-rules';
export { inFolders } from '../main/agent/tools/doc-tools';
export type { ArtifactStore } from '../main/artifacts';
export type { AnchoredComment, FileEngine, FollowedAnchor } from '../main/file-engine';
export { extractText } from '../main/agent/documents/documents';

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
} from '../main/agent/providers/auth/device-code';
export { buildPkceAuthorizeUrl, exchangePkceCode, generatePkcePair, listenForPkceCallback, type PkceFlowConfig } from '../main/agent/providers/auth/pkce';
// What the a2ui uses.
export { ArtifactSession } from '../main/agent/tools/artifact-session';

// What the computer uses.
export { AGENT_CURSOR_COLOR, CURSOR_DRAG_MS, CURSOR_MOVE_MS } from '../main/agent-cursor';
export { KEEP_SCREENSHOTS } from '../main/agent/screenshots';
export type { FirstPartyStartDeps } from '../main/first-party';
export { markOverlay } from '../main/overlay-windows';

// What the flow uses.

// What the html uses.

// What the huddle uses.
export type { AgentExtension } from '../main/agent/extension';
export { SILENT_MARKER } from '../main/agent/silent';
export { Changed } from '../main/changes';
export type { Wait } from '../main/claim-line';
export { ClaimStore, locksOf } from '../main/claims';
export type { CommentStore } from '../main/comments';
export type { ThreadStore } from '../main/db';
export { lineOfAnchor } from '../main/file-engine';
export type { FirstPartyFeature } from '../main/first-party';
export type { RunHooks, TurnOutcome, UserMessage } from '../main/run-hooks';
export type { Settings } from '../main/settings';
export type { SettingsFile } from '../main/settings-file';
export type { Fork, ThreadHooks } from '../main/thread-hooks';
export type { TranscriptStore } from '../main/transcript-store';
export type { ImportShift } from '../main/transfer/shift';

// What the worker uses.
