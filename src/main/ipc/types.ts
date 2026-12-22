import type { IpcMainInvokeEvent } from 'electron'
import type { Channel, IpcInvoke } from '../../shared/ipc'
import type { AgentService } from '../agent/service'
import type { ProviderAuthManager, ProviderRegistry } from '../agent/providers'
import type { McpManager } from '../agent/mcp'
import type { ArtifactStore } from '../artifacts'
import type { AttachmentStore } from '../attachments'
import type { BrowserManager } from '../browser/manager'
import type { CommentStore } from '../comments'
import type { ThreadStore } from '../db'
import type { ChangeTracker } from '../files'
import type { JobManager } from '../jobs'
import type { MemoryStore } from '../memory'
import type { PluginManager } from '../plugins'
import type { ProjectStore } from '../projects'
import type { OfficeLive } from '../office-live'
import type { RunCoordinator } from '../runs'
import type { SessionStore, Sink } from '../sessions'
import type { Settings } from '../settings'
import type { SkillStore } from '../skills'
import type { SnapshotStore } from '../snapshots'
import type { UsageStore } from '../usage'
import type { ThreadService } from '../thread-service'
import type { WorkerStore } from '../workers/store'
import type { HuddleStore } from '../huddle/store'
import type { HuddleService } from '../huddle/service'
import type { ChatHatStore, HatStore, TeamStore } from '../huddle/hat-store'
import type { WebContents } from 'electron'
import type { AppPaths } from '../paths'

/** What the handlers work with. Each domain's file takes what it needs from here. */
export interface Deps {
  paths: AppPaths
  settings: Settings
  providers: ProviderRegistry
  providerAuth: ProviderAuthManager
  threads: ThreadStore
  usage: UsageStore
  artifacts: ArtifactStore
  officeLive: OfficeLive
  comments: CommentStore
  attachments: AttachmentStore
  agent: AgentService
  mcp: McpManager
  skills: SkillStore
  plugins: PluginManager
  memory: MemoryStore
  jobs: JobManager
  projects: ProjectStore
  sessions: SessionStore
  runs: RunCoordinator
  threadService: ThreadService
  workers: WorkerStore
  huddles: HuddleStore
  huddleService: HuddleService
  chatHats: ChatHatStore
  hats: HatStore
  teams: TeamStore
  tracker: ChangeTracker
  snapshots: SnapshotStore
  getBrowser: () => BrowserManager | undefined
  /** The folder a chat works in, or the open folder when no chat is given. Null when it cannot be found. */
  rootIfAny: (threadId?: string) => string | null
  /** The window that asked, as somewhere to send chat changes. */
  sinkFor: (wc: WebContents) => Sink
}

/** One handler per channel in the contract. */
export type Handlers = { [K in Channel]: (e: IpcMainInvokeEvent, ...a: Parameters<IpcInvoke[K]>) => ReturnType<IpcInvoke[K]> | Promise<ReturnType<IpcInvoke[K]>> }
