import type { ContentHit } from '../../shared/ipc/chats';
import type { IpcMainInvokeEvent, WebContents } from 'electron';
import type { Channel, IpcInvoke } from '../../shared/ipc';
import type { AgentService } from '../agent/service';
import type { ProviderAuthManager, ProviderRegistry } from '../agent/providers';
import type { McpManager } from '../agent/mcp';
import type { ArtifactStore } from '../artifacts';
import type { AttachmentStore } from '../attachments';
import type { BrowserManager } from '../browser/manager';
import type { CommentStore } from '../comments';
import type { ThreadStore } from '../db';
import type { ChangeTracker } from '../change-tracker';
import type { JobManager } from '../jobs';
import type { MemoryStore } from '../memory';
import type { PluginManager } from '../plugins';
import type { ProjectStore } from '../projects';
import type { OfficeLive } from '../office-live';
import type { CommentAsks } from '../comment-asks';
import type { MessageSubmission } from '../message-submission';
import type { RunCoordinator } from '../runs';
import type { SessionStore, Sink } from '../sessions';
import type { Settings } from '../settings';
import type { ProviderConnections } from '../provider-connections';
import type { DataTransfer } from '../transfer/service';
import type { WorkspaceFiles } from '../workspace-files';
import type { FileSearch } from '../file-search';
import type { SkillStore } from '../skills';
import type { UsageStore } from '../usage';
import type { TranscriptStore } from '../transcript-store';
import type { ThreadService } from '../thread-service';
import type { ComputerView } from '../boot/computer';
import type { CaptureSource } from '../../shared/capture';

/** What the handlers work with. Each domain's file takes what it needs from here. */
export interface Deps {
  settings: Settings;
  connections: ProviderConnections;
  files: WorkspaceFiles;
  fileSearch: FileSearch;
  transfer: DataTransfer;
  providers: ProviderRegistry;
  providerAuth: ProviderAuthManager;
  threads: ThreadStore;
  transcripts: TranscriptStore;
  usage: UsageStore;
  artifacts: ArtifactStore;
  officeLive: OfficeLive;
  comments: CommentStore;
  attachments: AttachmentStore;
  agent: AgentService;
  mcp: McpManager;
  skills: SkillStore;
  plugins: PluginManager;
  memory: MemoryStore;
  jobs: JobManager;
  projects: ProjectStore;
  sessions: SessionStore;
  runs: RunCoordinator;
  submission: MessageSubmission;
  commentAsks: CommentAsks;
  threadService: ThreadService;
  isReservedName: (name: string) => boolean;
  /** What the features found for a search, to join the hits in the transcripts. */
  searchFeatures: (query: string, limit: number) => ContentHit[];
  tracker: ChangeTracker;
  getBrowser: () => BrowserManager | undefined;
  computerView: ComputerView;
  capture: { choose: (source: CaptureSource) => void };
  /** The folder a chat works in, or the open folder when no chat is given. Null when it cannot be found. */
  rootIfAny: (threadId?: string) => string | null;
  /** The window that asked, as somewhere to send chat changes. */
  sinkFor: (wc: WebContents) => Sink;
}

/** One handler per channel in the contract. */
export type Handlers = {
  [Name in Channel]: (e: IpcMainInvokeEvent, ...args: Parameters<IpcInvoke[Name]>) => ReturnType<IpcInvoke[Name]> | Promise<ReturnType<IpcInvoke[Name]>>;
};
