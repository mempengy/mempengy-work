import type { ContentHit } from '@mempengy/shared/ipc/chats';
import type { IpcMainInvokeEvent, WebContents } from 'electron';
import type { Channel, IpcInvoke } from '@mempengy/shared/ipc';
import type { AgentService } from '../agent/service';
import type { ProviderAuthManager, ProviderRegistry } from '../agent/providers';
import type { McpManager } from '../agent/mcp';
import type { ArtifactStore } from '../artifacts';
import type { AttachmentStore } from '../attachments';
import type { CommentData, UsageData } from '../data/types';
import type { ThreadStore } from '../threads';
import type { WorkspaceGit, WorkspaceTracker } from '../workspace';
import type { JobManager } from '../jobs';
import type { PluginManager } from '../plugins';
import type { ProjectStore } from '../projects';
import type { CommentAsks } from '../comment-asks';
import type { MessageSubmission } from '../message-submission';
import type { RunCoordinator } from '../runs';
import type { Cluster } from '../cluster';
import type { RunLeases } from '../run-leases';
import type { SessionStore, Sink } from '../sessions';
import type { Settings } from '../settings';
import type { ProviderConnections } from '../provider-connections';
import type { DataTransfer } from '../transfer/service';
import type { WorkspaceFiles } from '../workspace-files';
import type { FileSearch } from '../file-search';
import type { SkillStore } from '../skills';
import type { TranscriptStore } from '../transcript-store';
import type { ThreadService } from '../thread-service';
import type { CaptureSource } from '@mempengy/shared/capture';
import type { GitServices } from '../git-egress/services';
import type { RuntimeRegistry } from '../workspace/remote';
import type { RemoteManager } from '../remote/manager';
import type { ComputerProjects } from '../computer-projects';
import type { RemoteAnswer } from './remote-calls';

/** What the handlers work with. Each domain's file takes what it needs from here. */
export interface Deps {
  remote?: RemoteManager;
  settings: Settings;
  connections: ProviderConnections;
  files: WorkspaceFiles;
  fileSearch: FileSearch;
  transfer: DataTransfer;
  providers: ProviderRegistry;
  providerAuth: ProviderAuthManager;
  threads: ThreadStore;
  transcripts: TranscriptStore;
  usage: UsageData;
  runtimes: RuntimeRegistry;
  /** Browsing and cloning on the person's computer, for a server whose projects are on computers. */
  computerProjects: ComputerProjects;
  /** The signed-in person's git credentials and how they are used. */
  gitCredentials: GitServices;
  artifacts: ArtifactStore;
  comments: CommentData;
  attachments: AttachmentStore;
  agent: AgentService;
  mcp: McpManager;
  skills: SkillStore;
  plugins: PluginManager;
  jobs: JobManager;
  projects: ProjectStore;
  sessions: SessionStore;
  /** Who runs each chat, and how to reach the other servers when one of them does. Absent on a single server. */
  leases?: RunLeases;
  cluster?: Cluster;
  /** Where to put what this user answers to other servers, when the app serves the cluster itself. */
  remoteAnswers?: RemoteAnswer[];
  runs: RunCoordinator;
  submission: MessageSubmission;
  commentAsks: CommentAsks;
  threadService: ThreadService;
  isNameTaken: (name: string) => boolean | Promise<boolean>;
  /** What the features found for a search, to join the hits in the transcripts. */
  searchFeatures: (query: string, limit: number) => ContentHit[] | Promise<ContentHit[]>;
  tracker: WorkspaceTracker;
  git: WorkspaceGit;
  capture: { choose: (source: CaptureSource) => void };
  /** The folder a chat works in, or the open folder when no chat is given. Null when it cannot be found. */
  rootIfAny: (threadId?: string) => Promise<string | null> | string | null;
  /** Whether a chat is running, as far as this process knows. */
  isBusy: (threadId: string) => boolean | Promise<boolean>;
  /** The window that asked, as somewhere to send chat changes. */
  sinkFor: (wc: WebContents) => Sink;
}

/** One handler per channel in the contract. */
export type Handlers = {
  [Name in Channel]: (e: IpcMainInvokeEvent, ...args: Parameters<IpcInvoke[Name]>) => ReturnType<IpcInvoke[Name]> | Promise<ReturnType<IpcInvoke[Name]>>;
};
