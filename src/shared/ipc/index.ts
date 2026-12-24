import type { Actor } from '../actor';
/** The channels between the window and the main process. The types they carry are in the files beside this one, and can be imported from here. */
import type { BlockWrite } from '../block-write';
import type { CursorBlock } from '../cursor-block';
import type { QuoteAnchor } from '../quote-anchor';
import type { AskAnswer, Decision, PermissionMode, ThreadMode } from '../events';
import type { Hat } from '../huddle/hats';
import type { HuddleAnswer, HuddleInfo, HuddleTeam } from '../huddle/types';
import type { Attachment } from '../attachments';
import type { CaptureSource } from '../capture';
import type { ComputerSessionState } from '../computer';
import type { ChatSnapshot, LiveChat } from '../session';
import type { ProviderAuthState, ProviderUsage } from '../provider';
import type {
  ProviderId,
  SearchProviderId,
  ComputerPermission,
  ComputerStatus,
  UsageReport,
  PublicSettings,
  MemoryNote,
  ProjectInstructions,
  InstructionScope,
  Profile,
  SettingsPatch
} from './settings';
import type {
  FolderDetails,
  HatInput,
  ThreadEnvironment,
  ThreadRow,
  SideChatSource,
  ContentHit,
  SideChatInfo,
  ThreadItem,
  WorkerInfo,
  RewindPreview,
  JobInfo
} from './chats';
import type { FileNode, FileHit, GitState, FileChange, WorkspaceTree, ProjectPatch } from './projects';
import type { SlideSpotPick } from '../slide-pin';
import type { NewArtifact, OfficeFormat, Artifact, ArtifactHit, ArtifactSummary, ArtifactVersion, Comment } from './artifacts';
import type { BrowserTabInfo } from './browser';
import type { McpServerInfo, McpServerInput } from './connectors';
import type { SkillInfo, GithubSkillPreview, PluginsState, PluginPreview } from './plugins';
import type { DataProgress, ImportPreview, DataUsage } from './data';

/**
 * What became of a message: it went to the agent, waits for it, or went to experts alone. `queueFull` and `notSent` (no model, or the
 * chat's folder is gone: the chat shows why) were not taken, so the composer keeps the message.
 */
export type SubmitResult = 'sent' | 'queued' | 'experts' | 'queueFull' | 'notSent';

export type { HuddleAnswer, HuddleInfo, HuddleMemberInfo, HuddleQuestion, HuddleTeam } from '../huddle/types';
export type {
  Modality,
  ModelModalities,
  ProviderAuth,
  ProviderAuthMethod,
  ProviderAuthState,
  ProviderAuthStatus,
  ProviderMeta,
  ProviderUsage,
  UsagePeriod,
  UsageUnit,
  UsageWindow
} from '../provider';
export * from './settings';
export * from './chats';
export * from './projects';
export * from './artifacts';
export * from './browser';
export * from './connectors';
export * from './plugins';
export * from './data';
export * from './events';

/** A folder to open in Code mode, and the code projects already on it. */
export interface OpenRequest {
  folder: string;
  projectIds: string[];
}

/** The `mempengy` shell command: whether it is installed, and why it cannot be. */
export interface CliStatus {
  /** `elsewhere`: a link to something else holds its place. `blocked`: a file does, which is never overwritten. */
  state: 'installed' | 'missing' | 'elsewhere' | 'blocked' | 'unavailable' | 'unsupported';
  /** Where the command goes. */
  path: string;
}

/** A provider that was connected. `warning` says what did not work although it was saved. */
export interface Connected {
  settings: PublicSettings;
  warning?: string;
}

/** The single source of truth for request/response IPC. Main implements it; preload and renderer call it. */
export interface IpcInvoke {
  /** The folder waiting to be opened, once; null when there is none. */
  'app:takeOpenRequest': () => OpenRequest | null;
  /** The Electron window ID of the caller window. */
  'windows:id': () => number;
  /** Closes the calling window. */
  'windows:close': () => void;
  /** Broadcasts whether a conversation drag is currently active across all app windows. */
  'windows:setDragActive': (isActive: boolean, title?: string) => void;
  /** Notifies a source window that one of its panes was docked into another window. */
  'windows:paneMovedOut': (sourceWindowId: number, sourcePaneId: string) => void;
  /** Spawns a new full-shell window (sidebar collapsed) if the cursor was released outside all app windows. */
  'windows:tearOut': (payload: { threadId: string | null; sourcePaneId: string | null; isCopy: boolean; paneState?: unknown }) => boolean;
  'cli:status': () => CliStatus;
  'cli:install': () => CliStatus;
  'cli:uninstall': () => CliStatus;
  'settings:get': () => PublicSettings;
  /** Throws only when the key was not saved. */
  'settings:setKey': (provider: ProviderId, key: string) => Connected;
  'settings:clearKey': (provider: ProviderId) => PublicSettings;
  'settings:setSearchKey': (provider: SearchProviderId, key: string) => PublicSettings;
  'settings:clearSearchKey': (provider: SearchProviderId) => PublicSettings;
  'settings:setSearch': (patch: { provider?: SearchProviderId; searxngUrl?: string }) => PublicSettings;
  'settings:connectOllama': (url: string) => PublicSettings;
  'settings:update': (patch: SettingsPatch) => PublicSettings;
  'computer:status': () => ComputerStatus;
  /** Who holds the computer now; changes arrive as the `computer:session` event. */
  'computer:session': () => ComputerSessionState | null;
  'computer:showApp': () => void;
  'computer:openPermission': (which: ComputerPermission) => ComputerStatus;
  'workspace:pick': () => PublicSettings;
  'workspace:set': (path: string) => PublicSettings;
  'mcp:list': () => McpServerInfo[];
  'mcp:configured': () => McpServerInfo[];
  'mcp:add': (name: string, input: McpServerInput) => McpServerInfo[];
  'mcp:remove': (name: string) => McpServerInfo[];
  'mcp:reload': () => McpServerInfo[];
  'mcp:signin': (name: string) => McpServerInfo[];
  'mcp:cancelsignin': (name: string) => void;
  'mcp:signout': (name: string) => McpServerInfo[];
  'plugins:state': () => PluginsState;
  'plugins:addMarketplace': (input: string) => PluginsState;
  'plugins:refreshMarketplace': (name: string) => PluginsState;
  'plugins:removeMarketplace': (name: string) => PluginsState;
  'plugins:inspect': (key: string) => PluginPreview;
  'plugins:install': (key: string, fingerprint: string) => PluginsState;
  'plugins:discard': (key: string) => void;
  'plugins:staged': (key: string) => PluginPreview | null;
  'plugins:toggle': (key: string, enabled: boolean) => PluginsState;
  'plugins:uninstall': (key: string) => PluginsState;
  /** The skills a chat can use, its folder's own included; without a chat, the open project's. */
  'skills:list': (threadId?: string) => SkillInfo[];
  'skills:toggle': (id: string, enabled: boolean) => SkillInfo[];
  'skills:read': (id: string) => string;
  'skills:import': () => SkillInfo[] | null;
  'skills:previewGithub': (repo: string, ref?: string, path?: string) => GithubSkillPreview;
  'skills:installGithub': (key: string, fingerprint: string) => SkillInfo[];
  'skills:discardGithub': (key: string) => void;
  'skills:stagedGithub': (key: string) => { preview: GithubSkillPreview; text: string } | null;
  'skills:create': (name: string, description: string, body: string, where: 'user' | 'project') => SkillInfo[];
  'skills:remove': (id: string) => SkillInfo[];
  'skills:reveal': () => void;
  'memory:list': () => MemoryNote[];
  'memory:remove': (id: number) => MemoryNote[];
  'memory:clear': () => MemoryNote[];
  'profile:set': (patch: Partial<Profile>) => PublicSettings;
  'settings:finishOnboarding': () => PublicSettings;
  'settings:restartOnboarding': () => PublicSettings;
  'instructions:setGlobal': (text: string) => PublicSettings;
  /** The instructions file of a chat's folder, or of the open folder when no chat is given. */
  'instructions:project': (threadId?: string) => ProjectInstructions | null;
  'instructions:saveProject': (content: string, threadId?: string) => ProjectInstructions | null;
  /** A suggestion written by the model from the chat's folder; nothing is saved. */
  'instructions:draft': (threadId: string, scope: InstructionScope) => string;
  'files:tree': (threadId?: string) => FileNode[];
  /** A file in the workspace, for previewing. Refuses anything outside it or over 30 MB. */
  'files:read': (path: string, threadId?: string) => { name: string; size: number; mtime: number; bytes: Uint8Array };
  'files:open': (path: string, threadId?: string) => void;
  /** These act on the folder the chat works in, which the main process looks up itself. */
  'folder:details': (threadId: string) => FolderDetails;
  'folder:reveal': (threadId: string) => void;
  'folder:openRepository': (threadId: string) => void;
  'folder:openIn': (threadId: string, appId: string) => void;
  'files:reveal': (path: string, threadId?: string) => void;
  /** Permanently delete a file or folder inside the workspace. Refuses workspace roots and paths outside them. */
  'files:delete': (path: string, threadId?: string) => void;
  'files:changes': (threadId: string) => FileChange[];
  /** The branch and uncommitted counts of the chat's project folder, or null when it is not a git repository. */
  /** The background workers started from this chat, newest first. */
  'workers:list': (threadId: string) => WorkerInfo[];
  /** The expert roles a huddle can use (custom ones join in Phase 4). */
  'hats:list': (threadId?: string) => Hat[];
  /** Makes an expert hatched in this chat a permanent one. Its members in the chat's huddles keep it. */
  'hats:promote': (threadId: string, hatId: string) => Hat;
  /** Makes or changes one of the user's own experts. */
  'hats:save': (hat: HatInput) => Hat;
  'hats:remove': (id: string) => void;
  'teams:list': () => HuddleTeam[];
  'teams:save': (team: { id?: string; name: string; hatIds: string[] }) => HuddleTeam;
  'teams:remove': (id: string) => void;
  /** The chat's running huddle, or null. */
  'huddle:get': (threadId: string) => HuddleInfo | null;
  /** Member thread id to name, for every member the chat has had. */
  'huddle:names': (threadId: string) => Record<string, string>;
  'huddle:start': (threadId: string, goal: string, hatIds: string[]) => HuddleInfo;
  'huddle:add': (threadId: string, hatId: string) => HuddleInfo;
  'huddle:remove': (threadId: string, name: string) => HuddleInfo | null;
  /** The expert the user is talking to: a message with no @ goes to it. Null when none. */
  'huddle:focus': (threadId: string) => { hatId: string; name: string } | null;
  'huddle:clearFocus': (threadId: string) => void;
  /** The experts the user asked who have not replied yet, in the order asked. */
  'huddle:replying': (threadId: string) => string[];
  /** Stops the experts answering a follow-up: the one given, or every one the chat waits for. */
  'huddle:stopFollowUp': (threadId: string, memberThreadId?: string) => void;
  /** Answers questions the experts asked the user. */
  'huddle:answer': (threadId: string, answers: HuddleAnswer[]) => void;
  'huddle:end': (threadId: string) => void;
  'huddle:stop': (threadId: string) => void;
  'huddle:resume': (threadId: string) => void;
  'huddle:keepGoing': (threadId: string) => void;
  'huddle:release': (threadId: string, claim: { artifactId: number; part: string; actor: Actor; blockId?: string }) => void;
  'huddle:removeLimit': (threadId: string) => void;
  /** Stops every run of the huddle at once and ends it with no summary, so no more tokens are spent. */
  'huddle:forceStop': (threadId: string) => void;
  'git:state': (threadId: string) => GitState | null;
  /** Every uncommitted change in the chat's project folder against HEAD, as text diffs (binary and very large files are left out). */
  'git:changes': (threadId: string) => FileChange[];
  /** One file of a turn's changes, from its two snapshots. */
  'files:turnChange': (threadId: string, start: string, end: string, path: string) => FileChange | null;
  'artifacts:list': (threadId: string) => ArtifactSummary[];
  'artifacts:get': (threadId: string, docId?: number) => Artifact | null;
  /** The user's "new" in the pane: an empty document or Office file, named so it never replaces one that exists. The agent sees it like any other. */
  'artifacts:new': (threadId: string, what: NewArtifact) => ArtifactSummary;
  /** An empty file of that kind (a deck has one blank slide), for starting over in the editor. */
  'office:blank': (format: OfficeFormat) => Promise<Uint8Array>;
  'artifacts:rename': (threadId: string, docId: number, title: string) => ArtifactSummary;
  'artifacts:holdCursor': (threadId: string, docId: number, cursor: CursorBlock | null) => void;
  'artifacts:delete': (threadId: string, docId: number) => void;
  /** The user's edit. With `base` (the editor's text when last in step) it is merged into the stored document, or, for the kinds that cannot be merged, saved only if nothing changed since. Returns what is stored. */
  'artifacts:save': (threadId: string, docId: number, markdown: string, base?: string) => Artifact | null;
  /** The user's edit as operations on blocks, by the IDs the editor and the store share. Never refused. Returns what is stored. */
  'artifacts:saveBlocks': (threadId: string, docId: number, operations: BlockWrite[]) => Artifact | null;
  /** The file of an `office` artifact, or of one of its versions; null for other kinds or an unknown id. */
  'artifacts:getBytes': (threadId: string, docId: number, versionId?: number) => Uint8Array | null;
  /** The user's edit of an `office` artifact: the saved file. The main process makes the text rendering from it. */
  'artifacts:saveBytes': (threadId: string, docId: number, bytes: Uint8Array, byUser?: boolean) => Promise<void>;
  /** The open Office editor's answer to an `office:live` request. */
  'office:liveReply': (rid: number, value: unknown) => void;
  'artifacts:versions': (threadId: string, docId: number) => ArtifactVersion[];
  'artifacts:restore': (threadId: string, docId: number, versionId: number) => Artifact | null;
  'comments:list': (threadId: string, docId: number) => Comment[];
  'comments:add': (threadId: string, docId: number, passage: { quote: string; anchor?: QuoteAnchor; spot?: SlideSpotPick }, body: string) => Comment;
  /** Moves a slide comment's pin to another place, or to the whole slide. */
  'comments:pin': (threadId: string, id: number, spot: SlideSpotPick) => void;
  'comments:anchor': (threadId: string, id: number, anchor: QuoteAnchor, quote: string) => void;
  'comments:reply': (threadId: string, parentId: number, body: string) => Comment;
  'comments:resolve': (threadId: string, id: number, resolved: boolean) => void;
  'comments:delete': (threadId: string, id: number) => void;
  /** Asks the chat's agent about a thread again. */
  'comments:ask': (threadId: string, id: number) => void;
  'threads:list': () => ThreadRow[];
  'threads:search': (query: string) => ContentHit[];
  /** Artifacts of any chat of the mode, by title and text. */
  'artifacts:search': (query: string, mode: ThreadMode) => ArtifactHit[];
  /** Files of any folder of the mode, by name; those of the open chat come first. */
  'files:search': (query: string, mode: ThreadMode, currentThreadId: string | null) => FileHit[];
  // oxlint-disable-next-line max-params -- IPC contract shared with the main process
  'threads:create': (
    title?: string,
    projectId?: string | null,
    workspaceId?: string | null,
    mode?: ThreadMode,
    deferCodeProject?: boolean,
    permission?: PermissionMode
  ) => ThreadRow;
  'threads:setPlan': (id: string, on: boolean) => void;
  'threads:setHuddleMode': (id: string, on: boolean) => void;
  'threads:setPermission': (id: string, permission: PermissionMode) => void;
  /** Refused while the chat, or one that follows its choice, is running. */
  'threads:setSandbox': (id: string, isEnabled: boolean) => void;
  'threads:environment': (id: string) => ThreadEnvironment;
  'threads:move': (id: string, projectId: string | null) => void;
  'threads:moveWorkspace': (id: string, workspaceId: string | null) => void;
  'workspaces:list': () => WorkspaceTree;
  'workspaces:create': (name: string) => WorkspaceTree;
  'workspaces:rename': (id: string, name: string) => WorkspaceTree;
  'workspaces:delete': (id: string) => WorkspaceTree;
  /** The project's folders that cannot be found on disk right now. */
  'projects:missingFolders': (id: string) => string[];
  // oxlint-disable-next-line max-params -- IPC contract shared with the main process
  'projects:create': (
    workspaceId: string,
    name: string,
    instructions?: string,
    folderPath?: string | null,
    mode?: ThreadMode,
    extraFolders?: string[]
  ) => WorkspaceTree;
  'projects:update': (id: string, patch: ProjectPatch) => WorkspaceTree;
  'projects:delete': (id: string) => WorkspaceTree;
  /** Ask for a folder to link to a project. Null if the user cancels. */
  'projects:pickFolder': () => string | null;
  /** The project on screen. Its folder (if any) is what Skills and project instructions in Settings refer to. */
  'projects:activate': (id: string | null) => PublicSettings;
  'threads:rename': (id: string, title: string) => void;
  'threads:delete': (id: string) => void;
  'threads:load': (id: string) => ThreadItem[];
  /** Asks where to save, then writes the chat there as Markdown. Returns the path, or null if the user cancelled. */
  'threads:export': (id: string, options?: { reasoning?: boolean; toolCalls?: boolean }) => string | null;
  /** A window starts receiving `chat:delta`s. Returns the chats working right now. Safe to call again after a reload. */
  'chat:attach': () => LiveChat[];
  /** A chat's current state and where it is in its sequence. Apply deltas with a higher `seq` on top of it. */
  'chat:snapshot': (id: string) => ChatSnapshot;
  /**
   * What the user wrote in the composer. The main process decides who it is for (the names in it, the expert the user is talking to) and
   * whether it goes out now or waits for the agent.
   */
  'chat:submit': (threadId: string, text: string, attachments: Attachment[]) => SubmitResult;
  'threads:rewindPreview': (id: string, userIndex: number) => RewindPreview;
  'threads:rewind': (id: string, userIndex: number, restoreFiles?: boolean) => { text: string; attachments?: Attachment[] };
  'threads:fork': (id: string, userIndex?: number) => ThreadRow;
  'threads:createSideChat': (id: string, userIndex: number | undefined, source: SideChatSource) => ThreadRow;
  'sideChats:list': (id: string) => SideChatInfo[];
  'agent:send': (threadId: string, text: string, attachments?: Attachment[]) => void;
  'attachments:add': (name: string, mime: string, bytes: Uint8Array) => Attachment;
  'attachments:data': (id: string) => string | null;
  'attachments:remove': (id: string) => void;
  'agent:resume': (threadId: string, decisions: Decision[]) => void;
  'agent:answer': (threadId: string, callId: string, answers: AskAnswer[] | null) => void;
  /** Stops the run. If it is waiting on an approval or a question, that is rejected or skipped first. */
  'agent:stop': (threadId: string) => void;
  'queue:remove': (threadId: string, id: string) => void;
  /** Stops the run under way, if any, and sends this waiting message. */
  'queue:sendNow': (threadId: string, id: string) => void;
  'queue:clear': (threadId: string) => void;
  /** A message a sub-agent never got becomes one for the chat: it is sent now if the agent is free, and waits if not. */
  'queue:release': (threadId: string, id: string) => void;
  /** A message for the sub-agent of a `task` call. False when it is no longer working, or the queue is full. */
  'subagent:steer': (threadId: string, task: string, text: string) => boolean;
  /** Lifts the pause a stop or error put on the queue, and sends the next message if the agent is free. */
  'queue:resume': (threadId: string) => void;
  'settings:setContextLimit': (model: string, tokens: number) => PublicSettings;
  'settings:setVariant': (model: string, variant: string) => PublicSettings;
  /** Selects the chat model, with its variant. */
  'settings:selectModelVariant': (model: string, variant: string) => PublicSettings;
  /** Adds a user provider (name + OpenAI-compatible base URL + key). Its model list comes from the provider. */
  'providers:addCustom': (name: string, baseUrl: string, key: string) => Connected;
  /** Removes a user provider, its key and its models. */
  'providers:removeCustom': (id: string) => PublicSettings;
  /** Bytes of chat history and of workspace files on this Mac, and how many chats there are. */
  'data:usage': () => DataUsage;
  /** Deletes every chat, project and workspace file, then restarts the app. Settings, keys, memory and linked folders stay. */
  'data:clear': () => void;
  /** Deletes everything the app keeps, then restarts it as a first launch. */
  'data:reset': () => void;
  /** Asks where to save, then writes every chat, document and workspace file to one zip. Resolves when finished; null if the person chose no place. */
  'data:export': () => DataProgress | null;
  /** The export or import now running, or the last one that ended. */
  'data:status': () => DataProgress | null;
  /** Stops a running export or import. Nothing half-written is kept. */
  'data:cancel': () => void;
  /** Asks for an export file and says what importing it would do. Changes nothing. */
  'data:importPick': () => ImportPreview | null;
  /** Imports the file chosen with `data:importPick`, then restarts the app. */
  'data:import': () => DataProgress;
  /** Tokens this app's model calls used on each of the last `days` days. */
  'usage:daily': (days: number) => UsageReport;
  /** One chat's tokens by model, its helpers' included. */
  'usage:chat': (threadId: string) => UsageReport['models'];
  /** Fetches usage / rate-limit windows for one or all connected providers that support it. */
  'providers:usage': (providerId?: string, force?: boolean) => Record<string, ProviderUsage>;
  /** Starts an OAuth device-code sign-in flow for a provider. Progress arrives via `providers:authState`. */
  'providers:startDeviceAuth': (providerId: ProviderId) => ProviderAuthState;
  /** Cancels an in-progress device-code sign-in flow for a provider. */
  'providers:cancelDeviceAuth': (providerId: ProviderId) => void;
  /** Opens the pending device-code verification URL in the user's browser (https only). */
  'providers:openAuthUrl': (providerId: ProviderId) => void;
  'agent:compact': (threadId: string) => void;
  'browser:open': (threadId: string, tabId: string, url?: string) => BrowserTabInfo;
  'browser:close': (tabId: string) => void;
  'jobs:list': (threadId: string) => JobInfo[];
  'jobs:output': (id: string, from: number) => { text: string; next: number; skipped: number };
  'jobs:kill': (id: string) => void;
  'jobs:clear': (threadId: string) => void;
  'browser:bounds': (tabId: string, rect: { x: number; y: number; width: number; height: number } | null) => void;
  'browser:screenshot': (tabId: string) => string;
  /** The page as a data URL, to stand in for the native view during a resize; with `size`, resized out of sight first. */
  'browser:still': (tabId: string, size?: { width: number; height: number }) => string;
  'browser:navigate': (tabId: string, url: string) => string | undefined;
  'browser:control': (tabId: string, on: boolean) => void;
  /** The tabs agents are working in now; changes arrive as `browser:event`. */
  'browser:working': () => BrowserTabInfo[];
  /** Says what the page is about to stream with `getDisplayMedia`. */
  'capture:choose': (source: CaptureSource) => void;
  'browser:nav': (tabId: string, action: 'back' | 'forward' | 'reload' | 'stop') => void;
}

export type Channel = keyof IpcInvoke;
