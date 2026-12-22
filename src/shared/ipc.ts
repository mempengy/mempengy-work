import { copy, theme } from '../themes/active'
import type { AgentEvent, AskAnswer, Decision, PermissionMode, SandboxConfig, ThreadMode } from './events'
import type { Actor } from './actor'
import type { Hat } from './huddle/hats'
import type { HuddleInfo, HuddleTeam } from './huddle/types'

export type { HuddleInfo, HuddleMemberInfo, HuddleTeam } from './huddle/types'

/** What the settings page sends for an expert. */
export type HatInput = { id?: string; name: string; initials?: string; color: number; short: string; prompt: string; avatar?: { headwear: string; outfit: string } | null; model?: string | null }
import type { Attachment } from './attachments'
import type { ChatSnapshot, LiveChat } from './session'
import type { ModelModalities, ProviderAuthState, ProviderAuthStatus, ProviderMeta, ProviderUsage, UsageWindow } from './provider'

export type { Modality, ModelModalities, ProviderAuth, ProviderAuthMethod, ProviderAuthState, ProviderAuthStatus, ProviderMeta, ProviderUsage, UsagePeriod, UsageUnit, UsageWindow } from './provider'

export type ProviderId = string

/** A user-added OpenAI-compatible provider. Its id is "custom-<uid>" (no colon, so "provider:model" keeps splitting); models come from GET {baseUrl}/models. */
export interface CustomProvider {
  id: string
  name: string
  baseUrl: string
}

export type SearchProviderId = 'duckduckgo' | 'brave' | 'tavily' | 'exa' | 'searxng'

export const SEARCH_PROVIDERS: { id: SearchProviderId; label: string; needsKey: boolean; needsUrl?: boolean; hint: string; docs: string }[] = [
  { id: 'duckduckgo', label: copy.common.search.duckduckgo.label, needsKey: false, hint: '', docs: copy.common.search.duckduckgo.docs },
  { id: 'brave', label: copy.common.search.brave.label, needsKey: true, hint: 'BSA…', docs: copy.common.search.brave.docs },
  { id: 'tavily', label: copy.common.search.tavily.label, needsKey: true, hint: 'tvly-…', docs: copy.common.search.tavily.docs },
  { id: 'exa', label: copy.common.search.exa.label, needsKey: true, hint: copy.common.search.exa.hint, docs: copy.common.search.exa.docs },
  { id: 'searxng', label: copy.common.search.searxng.label, needsKey: false, needsUrl: true, hint: 'https://searx.example.com', docs: copy.common.search.searxng.docs }
]

export interface SearchSettings {
  provider: SearchProviderId
  searxngUrl: string
  keys: Record<SearchProviderId, boolean>
}

export interface ModelEntry {
  provider: ProviderId // built-in id or "custom-<uid>" for user-added providers
  id: string
  /** Selectable variants (reasoning effort etc.), provider-defined; absent when the provider reports none. */
  variants?: string[]
  /** Supported input/output modalities when the provider reports them. */
  modalities?: ModelModalities
  /** Whether the model takes pictures, when the provider says; absent means unknown. */
  vision?: boolean
  /** Context window in tokens when reported by the provider. */
  contextWindow?: number
}

/** Canonical order for effort-style variants; variants outside it sort last, alphabetically. */
export const EFFORT_ORDER = ['minimal', 'none', 'low', 'medium', 'high', 'xhigh', 'max']
export const effortRank = (v: string) => {
  const i = EFFORT_ORDER.indexOf(v)
  return i === -1 ? EFFORT_ORDER.length : i
}

/** Everything the UI may know about settings. API keys are never included. */
/** The kinds of helper work that can run on a model of their own: reading code and reviewing changes, reading the web, and quick jobs (titles, summaries). */
export const HELPER_ROLES = ['explore', 'research', 'quick'] as const
export type HelperRole = (typeof HELPER_ROLES)[number]
export type HelperModels = Record<HelperRole, string>

export type ComputerPermission = 'accessibility' | 'screen'

/** Whether this computer can be controlled, and which of the macOS permissions Mempengy has. */
export type ComputerStatus = { supported: boolean } & Record<ComputerPermission, boolean>

/** Token counts, summed. `input` excludes what was read from the cache, which is `cached`. */
export interface TokenTotals {
  input: number
  cached: number
  output: number
  /** Model calls, and how many of them came back without token counts. */
  calls: number
  unreported: number
}

/** Token usage over the last days, by the computer's local date. */
export interface UsageReport {
  /** Oldest first, one for every day in the range, including days with nothing. `day` is YYYY-MM-DD. */
  days: (TokenTotals & { day: string })[]
  /** Most tokens first. */
  models: (TokenTotals & { provider: string; model: string })[]
}

export interface PublicSettings {
  /** Metadata for all built-in providers, supplied by their ModelProvider implementations. */
  providers: ProviderMeta[]
  /** Built-ins always present; custom providers as added. True when an API key or OAuth credential is stored. */
  keys: Record<string, boolean>
  /** Secret-free connection metadata per provider (method used, optional account label, reauth flag). */
  authStatus: Record<string, ProviderAuthStatus>
  ollamaUrl: string
  customProviders: CustomProvider[]
  models: ModelEntry[]
  activeModel: string // "provider:model"
  /** The model for each kind of helper work ("provider:model"); empty means the chat's own model. */
  helperModels: HelperModels
  workspace: string | null
  recents: string[]
  contextLimits: Record<string, number>
  /** The chosen variant (reasoning effort etc.) per "provider:model"; "" or absent = provider default. */
  activeVariants: Record<string, string>
  permissionMode: PermissionMode
  sandbox: SandboxConfig
  sandboxAvailable: boolean
  sandboxLabel: string | null
  /** Whether chats may see and control other apps (macOS). */
  computerUse: boolean
  /** Tokens a new huddle may spend before it pauses and asks. */
  huddleBudget: number
  /** Agents that may run at the same time; more wait their turn. */
  maxParallelAgents: number
  /** Whether the facilitator may hatch experts of its own for a chat (huddle_hatch). */
  huddleHatch: boolean
  /** The most experts the facilitator may hatch in one chat. */
  huddleHatchLimit: number
  /** Experimental feature switch: huddles are off until the user turns them on. */
  huddleEnabled: boolean
  /** Experimental feature switch: the CodeGraph tool is off until the user turns it on. */
  codegraphEnabled: boolean
  search: SearchSettings
  /** Standing instructions that apply to every chat. */
  instructions: string
  /** Who the agent is called, how it talks, and what to call the user. */
  profile: Profile
  /** False until the first-launch dialog has been finished or dismissed. */
  onboarded: boolean
  encryptionAvailable: boolean
}

export interface ThreadRow {
  id: string
  title: string
  workspace: string | null
  /** The workspace this chat lives in (for chats outside any project). */
  workspaceId: string | null
  /** The project this chat belongs to, if any. */
  projectId: string | null
  /** The thread this conversation was forked from, if any. */
  parentId?: string | null
  model: string
  /** What the chat is for; chats made before modes existed are `work`. */
  mode: ThreadMode
  /** Plan mode is on: nothing can be changed until the user approves the agent's plan. */
  plan: boolean
  /** Huddle mode is on: the agent starts a huddle for the request. */
  huddle: boolean
  /** What the agent may do without asking in this chat; null follows the default in settings. */
  permission: PermissionMode | null
  updatedAt: number
}

export interface SideChatSource {
  type: 'chat' | 'doc' | 'general'
  label: string
  quote: string
}
/** A chat whose messages match a search. The snippet wraps matched words in HIT_START / HIT_END. */
export interface ContentHit { threadId: string; snippet: string }

export interface SideChatInfo { thread: ThreadRow; source: SideChatSource }

/** `quiet`: a message the user sent to experts of a huddle. It is in the chat, but no run of this chat follows it. */
export type ThreadItem = { kind: 'user'; text: string; attachments?: Attachment[]; quiet?: boolean; replyTo?: string; at: number } | { kind: 'event'; event: AgentEvent; at: number }

export interface FileNode { path: string; name: string; dir: boolean; depth: number; /** A project folder heading a group, when the project has more than one. */ folder?: 'main' | 'added' | 'missing' }
/** Where a project's git repository stands: the branch and how much is uncommitted. `null` for a folder that is not a repository. */
export interface GitState { /** The folder is a linked worktree (a worker's), not the main checkout. */ worktree: boolean; branch: string | null; detached: boolean; upstream: string | null; ahead: number; behind: number; staged: number; unstaged: number; untracked: number }
export type WorkerStatus = 'running' | 'done' | 'failed' | 'stopped' | 'interrupted' | 'merged' | 'discarded'
/** A background worker started from a code chat: its own chat, in its own git worktree and branch. */
export interface WorkerInfo {
  threadId: string
  name: string
  branch: string
  status: WorkerStatus
  summary: string
  createdAt: number
  /** The worker has stopped to ask for an approval or an answer, and waits for the user to open its chat. */
  waiting: boolean
}
export interface FileChange { path: string; status: 'A' | 'M' | 'D'; before: string; after: string }
/** What rewinding with files would do: each file as it would end up (A comes back, D is deleted, M is overwritten). `recorded` is false for a message sent before file changes were kept. */
export interface RewindPreview { recorded: boolean; files: { path: string; status: 'A' | 'M' | 'D' }[]; /** Added folders that are gone, so their files stay as they are. */ skipped?: string[] }

export interface BrowserTabInfo { id: string; threadId: string; url: string; title: string; loading: boolean; canBack: boolean; canForward: boolean; busy: boolean; controlled: boolean }
/** Pushed from main: a tab appeared (the agent may have opened it), changed, or was closed by the agent. */
export type BrowserEvent = ({ type: 'opened'; byAgent: boolean } | { type: 'state' } | { type: 'closed' } | { type: 'show' } | { type: 'hide' }) & BrowserTabInfo
export type ArtifactKind = 'doc' | 'flow' | 'a2ui' | 'html' | 'office'
/** The file types an `office` artifact can hold. */
/** What the user can start from the pane: a Markdown document, or a Word, Excel or PowerPoint file. */
export type NewArtifact = 'doc' | OfficeFormat
export type OfficeFormat = 'xlsx' | 'pptx'
/** `markdown` is the document's text; for an `office` artifact it is a plain-text rendering of the file (the file itself comes from `artifacts:getBytes`). */
/** Who an artifact is by and when it was made and last changed. The names are those saved for huddle members. */
export interface Authorship { createdAt: number | null; author: Actor | null; authorName?: string; editor: Actor; editorName?: string }
export interface Artifact extends Authorship { id: number; kind: ArtifactKind; title: string; markdown: string; version: number; updatedAt: number; /** Who made the current text. */ actor: Actor; /** Set on `office` artifacts. */ format?: OfficeFormat }
export type ArtifactSummary = Pick<Artifact, 'id' | 'kind' | 'title' | 'version' | 'updatedAt' | 'format'> & Partial<Pick<Artifact, 'actor'> & Authorship> & { /** Sections still marked pending (outline-first writing). */ pending: number }
export interface ArtifactVersion { id: number; version: number; title: string; at: number; /** Who made the text this version holds. */ actor: Actor }

export interface Comment { id: number; docId: number; parentId: number | null; quote: string; body: string; author: Actor; resolved: boolean; createdAt: number }

/** A connected tool server as the interface sees it. Secret values (env, headers) never leave the main process. */
export type McpAuthKind = 'none' | 'header' | 'oauth' | 'client_credentials'
export interface McpServerInfo { name: string; /** Set when a plugin brought this connector; it is managed from Plugins. */ plugin?: string; kind: 'command' | 'url'; target: string; secretNames: string[]; auth: McpAuthKind; /** OAuth only: tokens are stored. */ signedIn?: boolean; /** The server wants the user to sign in. */ needsSignIn?: boolean; ok?: boolean; tools: string[]; error?: string }
/** How to authenticate a remote server. A bearer token is sent as an Authorization header; the rest use OAuth. */
export type McpAuthInput =
  | { type: 'none' }
  | { type: 'bearer'; token: string }
  | { type: 'oauth'; clientId?: string; clientSecret?: string; scope?: string }
  | { type: 'client_credentials'; clientId: string; clientSecret: string; scope?: string; issuer?: string }
export interface McpServerInput { target: string; secrets: { name: string; value: string }[]; auth?: McpAuthInput }

/** A skill: a folder with a SKILL.md the agent reads when a task matches its description. */
/** An export or import under way, finished or failed. Progress is pushed on `data:progress` a few times a second. */
export interface DataProgress {
  op: 'export' | 'import'
  stage: 'running' | 'finishing' | 'done' | 'error' | 'cancelled'
  /** What is being worked on: "Chats", "Documents", "Attachments", "Workspace files". */
  phase?: string
  done?: number
  total?: number
  bytes: number
  totalBytes: number
  /** An error, or the summary of an import. */
  message?: string
  /** Where a finished export was saved. */
  path?: string
}
export interface ImportPreview { fileName: string; exportedAt: number; appVersion: string; counts: { chats: number; projects: number; artifacts: number; attachments: number; workspaceFiles: number; memoryNotes: number }; existingChats: number; bytes: number }
export interface DataUsage { history: number; workspaces: number; chats: number }
export interface MemoryNote { id: number; text: string; at: number }
type SkillCommon = { id: string; dir: string; name: string; description: string; enabled: boolean; error?: string }
export type SkillInfo = SkillCommon &
  (
    | { source: 'user' | 'project' }
    | { source: 'plugin'; /** The plugin that brought it. */ plugin: string }
    | { source: 'github'; /** The repository and optional folder path it came from, when that is known. */ origin?: string }
  )
export interface GithubSkillPreview { key: string; repo: string; ref?: string; path?: string; name: string; description: string; files: number; fingerprint: string }
/** A catalog of plugins, kept on GitHub or at a web address. */
export interface MarketplaceInfo { name: string; source: string; description?: string; owner?: string; pluginCount: number; updatedAt: number }
export interface CatalogPlugin { key: string; name: string; displayName?: string; marketplace: string; description: string; category?: string; author?: string; version?: string; homepage?: string; tags?: string[]; installed: boolean; updateAvailable: boolean; /** Why Mempengy cannot install it, if it cannot. */ unsupported?: string }
export interface InstalledPlugin { key: string; name: string; displayName?: string; marketplace: string; version?: string; enabled: boolean; description?: string; author?: string; installedAt: number; skills: number; connectors: number }
export interface PluginsState { marketplaces: MarketplaceInfo[]; catalog: CatalogPlugin[]; installed: InstalledPlugin[] }
/** What a plugin contains, shown before anything is installed. `fingerprint` ties the install to exactly this. */
export interface PluginPreview { key: string; name: string; displayName?: string; description: string; version?: string; author?: string; homepage?: string; installedVersion?: string; skills: { name: string; description: string }[]; connectors: { name: string; kind: 'command' | 'url'; target: string }[]; unsupported: string[]; warnings: string[]; fingerprint: string }

export interface ProjectInstructions { path: string; exists: boolean; content: string }

export interface Profile { personaName: string; tone: string; userName: string }
export const DEFAULT_PERSONA = theme.brand.persona
export const PROFILE_LIMITS = { name: 40, tone: 500 } as const

/** The renderer may change the active model and modes; model lists come from the providers and are never edited here. */
export type SettingsPatch = Partial<Pick<PublicSettings, 'activeModel' | 'permissionMode' | 'sandbox' | 'computerUse' | 'huddleBudget' | 'huddleEnabled' | 'codegraphEnabled' | 'maxParallelAgents' | 'huddleHatch' | 'huddleHatchLimit'>> & { helperModels?: Partial<HelperModels> }

/** The single source of truth for request/response IPC. Main implements it; preload and renderer call it. */
export interface IpcInvoke {
  'settings:get': () => PublicSettings
  'settings:setKey': (provider: ProviderId, key: string) => PublicSettings
  'settings:clearKey': (provider: ProviderId) => PublicSettings
  'settings:setSearchKey': (provider: SearchProviderId, key: string) => PublicSettings
  'settings:clearSearchKey': (provider: SearchProviderId) => PublicSettings
  'settings:setSearch': (patch: { provider?: SearchProviderId; searxngUrl?: string }) => PublicSettings
  'settings:connectOllama': (url: string) => PublicSettings
  'settings:update': (patch: SettingsPatch) => PublicSettings
  'computer:status': () => ComputerStatus
  'computer:openPermission': (which: ComputerPermission) => ComputerStatus
  'workspace:pick': () => PublicSettings
  'workspace:set': (path: string) => PublicSettings
  'mcp:list': () => McpServerInfo[]
  'mcp:add': (name: string, input: McpServerInput) => McpServerInfo[]
  'mcp:remove': (name: string) => McpServerInfo[]
  'mcp:reload': () => McpServerInfo[]
  'mcp:signin': (name: string) => McpServerInfo[]
  'mcp:cancelsignin': (name: string) => void
  'mcp:signout': (name: string) => McpServerInfo[]
  'plugins:state': () => PluginsState
  'plugins:addMarketplace': (input: string) => PluginsState
  'plugins:refreshMarketplace': (name: string) => PluginsState
  'plugins:removeMarketplace': (name: string) => PluginsState
  'plugins:inspect': (key: string) => PluginPreview
  'plugins:install': (key: string, fingerprint: string) => PluginsState
  'plugins:discard': (key: string) => void
  'plugins:toggle': (key: string, enabled: boolean) => PluginsState
  'plugins:uninstall': (key: string) => PluginsState
  'skills:list': () => SkillInfo[]
  'skills:toggle': (id: string, enabled: boolean) => SkillInfo[]
  'skills:read': (id: string) => string
  'skills:import': () => SkillInfo[] | null
  'skills:previewGithub': (repo: string, ref?: string, path?: string) => GithubSkillPreview
  'skills:installGithub': (key: string, fingerprint: string) => SkillInfo[]
  'skills:discardGithub': (key: string) => void
  'skills:create': (name: string, description: string, body: string, where: 'user' | 'project') => SkillInfo[]
  'skills:remove': (id: string) => SkillInfo[]
  'skills:reveal': () => void
  'memory:list': () => MemoryNote[]
  'memory:remove': (id: number) => MemoryNote[]
  'memory:clear': () => MemoryNote[]
  'profile:set': (patch: Partial<Profile>) => PublicSettings
  'settings:finishOnboarding': () => PublicSettings
  'settings:restartOnboarding': () => PublicSettings
  'instructions:setGlobal': (text: string) => PublicSettings
  'instructions:project': () => ProjectInstructions | null
  'instructions:saveProject': (content: string) => ProjectInstructions | null
  'files:tree': (threadId?: string) => FileNode[]
  /** A file in the workspace, for previewing. Refuses anything outside it or over 30 MB. */
  'files:read': (path: string, threadId?: string) => { name: string; size: number; mtime: number; bytes: Uint8Array }
  'files:open': (path: string, threadId?: string) => void
  'files:reveal': (path: string, threadId?: string) => void
  /** Permanently delete a file or folder inside the workspace. Refuses workspace roots and paths outside them. */
  'files:delete': (path: string, threadId?: string) => void
  'files:changes': (threadId: string) => FileChange[]
  /** The branch and uncommitted counts of the chat's project folder, or null when it is not a git repository. */
  /** The background workers started from this chat, newest first. */
  'workers:list': (threadId: string) => WorkerInfo[]
  /** The expert roles a huddle can use (custom ones join in Phase 4). */
  'hats:list': (threadId?: string) => Hat[]
  /** Makes an expert hatched in this chat a permanent one. Its members in the chat's huddles keep it. */
  'hats:promote': (threadId: string, hatId: string) => Hat
  /** Makes or changes one of the user's own experts. */
  'hats:save': (hat: HatInput) => Hat
  'hats:remove': (id: string) => void
  'teams:list': () => HuddleTeam[]
  'teams:save': (team: { id?: string; name: string; hatIds: string[] }) => HuddleTeam
  'teams:remove': (id: string) => void
  /** The chat's running huddle, or null. */
  'huddle:get': (threadId: string) => HuddleInfo | null
  /** Member thread id to name, for every member the chat has had. */
  'huddle:names': (threadId: string) => Record<string, string>
  'huddle:start': (threadId: string, goal: string, hatIds: string[]) => HuddleInfo
  'huddle:add': (threadId: string, hatId: string) => HuddleInfo
  'huddle:remove': (threadId: string, name: string) => HuddleInfo | null
  /** The user's own words to one member, in its thread. */
  'huddle:tell': (threadId: string, name: string, text: string) => void
  /** The user's message to experts by name: shown in the chat and delivered to them alone, not to the facilitator. */
  'huddle:say': (threadId: string, names: string[], text: string) => void
  /**
   * The user asks one expert a question, with no Huddle session running: the expert answers on its own and no Huddle session starts,
   * also for an expert this chat never had. False when there is no such expert, or a Huddle session is running (the caller goes the usual way).
   */
  'huddle:consult': (threadId: string, hatId: string, text: string) => boolean
  /** The expert the user is talking to: a message with no @ goes to it. Null when none. */
  'huddle:focus': (threadId: string) => { hatId: string; name: string } | null
  'huddle:clearFocus': (threadId: string) => void
  /** The experts the user asked who have not replied yet, in the order asked. */
  'huddle:replying': (threadId: string) => string[]
  'huddle:end': (threadId: string) => void
  /** The user mentioned a member in a document comment. */
  'huddle:mentionInComment': (threadId: string, name: string, commentId: number) => void
  'huddle:stop': (threadId: string) => void
  'huddle:resume': (threadId: string) => void
  'huddle:keepGoing': (threadId: string) => void
  /** Stops every run of the huddle at once and ends it with no summary, so no more tokens are spent. */
  'huddle:forceStop': (threadId: string) => void
  'git:state': (threadId: string) => GitState | null
  /** Every uncommitted change in the chat's project folder against HEAD, as text diffs (binary and very large files are left out). */
  'git:changes': (threadId: string) => FileChange[]
  /** One file of a turn's changes, from its two snapshots. */
  'files:turnChange': (threadId: string, start: string, end: string, path: string) => FileChange | null
  'artifacts:list': (threadId: string) => ArtifactSummary[]
  'artifacts:get': (threadId: string, docId?: number) => Artifact | null
  /** The user's "new" in the pane: an empty document or Office file, named so it never replaces one that exists. The agent sees it like any other. */
  'artifacts:new': (threadId: string, what: NewArtifact) => ArtifactSummary
  /** An empty file of that kind (a deck has one blank slide), for starting over in the editor. */
  'office:blank': (format: OfficeFormat) => Promise<Uint8Array>
  'artifacts:rename': (threadId: string, docId: number, title: string) => ArtifactSummary
  'artifacts:delete': (threadId: string, docId: number) => void
  /** The user's edit. With `base` (the editor's text when last in step) it is merged into the stored document; returns what is stored. */
  'artifacts:save': (threadId: string, docId: number, markdown: string, base?: string) => Artifact | null
  /** The file of an `office` artifact, or of one of its versions; null for other kinds or an unknown id. */
  'artifacts:getBytes': (threadId: string, docId: number, versionId?: number) => Uint8Array | null
  /** The user's edit of an `office` artifact: the saved file. The main process makes the text rendering from it. */
  'artifacts:saveBytes': (threadId: string, docId: number, bytes: Uint8Array, byUser?: boolean) => Promise<void>
  /** The open Office editor's answer to an `office:live` request. */
  'office:liveReply': (rid: number, value: unknown) => void
  'artifacts:versions': (threadId: string, docId: number) => ArtifactVersion[]
  'artifacts:restore': (threadId: string, docId: number, versionId: number) => Artifact | null
  'comments:list': (threadId: string, docId: number) => Comment[]
  'comments:add': (threadId: string, docId: number, quote: string, body: string) => Comment
  'comments:reply': (threadId: string, parentId: number, body: string) => Comment
  'comments:resolve': (threadId: string, id: number, resolved: boolean) => void
  'comments:delete': (threadId: string, id: number) => void
  'threads:list': () => ThreadRow[]
  'threads:search': (query: string) => ContentHit[]
  'threads:create': (title?: string, projectId?: string | null, workspaceId?: string | null, mode?: ThreadMode, deferCodeProject?: boolean, permission?: PermissionMode) => ThreadRow
  'threads:setPlan': (id: string, on: boolean) => void
  'threads:setHuddleMode': (id: string, on: boolean) => void
  'threads:setPermission': (id: string, permission: PermissionMode) => void
  'threads:move': (id: string, projectId: string | null) => void
  'threads:moveWorkspace': (id: string, workspaceId: string | null) => void
  'workspaces:list': () => WorkspaceTree
  'workspaces:create': (name: string) => WorkspaceTree
  'workspaces:rename': (id: string, name: string) => WorkspaceTree
  'workspaces:delete': (id: string) => WorkspaceTree
  /** The project's folders that cannot be found on disk right now. */
  'projects:missingFolders': (id: string) => string[]
  'projects:create': (workspaceId: string, name: string, instructions?: string, folderPath?: string | null, mode?: ThreadMode, extraFolders?: string[]) => WorkspaceTree
  'projects:update': (id: string, patch: ProjectPatch) => WorkspaceTree
  'projects:delete': (id: string) => WorkspaceTree
  /** Ask for a folder to link to a project. Null if the user cancels. */
  'projects:pickFolder': () => string | null
  /** The project on screen. Its folder (if any) is what Skills and project instructions in Settings refer to. */
  'projects:activate': (id: string | null) => PublicSettings
  'threads:rename': (id: string, title: string) => void
  'threads:delete': (id: string) => void
  'threads:load': (id: string) => ThreadItem[]
  /** Asks where to save, then writes the chat there as Markdown. Returns the path, or null if the user cancelled. */
  'threads:export': (id: string, options?: { reasoning?: boolean; toolCalls?: boolean }) => string | null
  /** A window starts receiving `chat:delta`s. Returns the chats working right now. Safe to call again after a reload. */
  'chat:attach': () => LiveChat[]
  /** A chat's current state and where it is in its sequence. Apply deltas with a higher `seq` on top of it. */
  'chat:snapshot': (id: string) => ChatSnapshot
  'threads:rewindPreview': (id: string, userIndex: number) => RewindPreview
  'threads:rewind': (id: string, userIndex: number, restoreFiles?: boolean) => { text: string; attachments?: Attachment[] }
  'threads:fork': (id: string, userIndex?: number) => ThreadRow
  'threads:createSideChat': (id: string, userIndex: number | undefined, source: SideChatSource) => ThreadRow
  'sideChats:list': (id: string) => SideChatInfo[]
  'agent:send': (threadId: string, text: string, attachments?: Attachment[]) => void
  'attachments:add': (name: string, mime: string, bytes: Uint8Array) => Attachment
  'attachments:data': (id: string) => string | null
  'attachments:remove': (id: string) => void
  'agent:resume': (threadId: string, decisions: Decision[]) => void
  'agent:answer': (threadId: string, callId: string, answers: AskAnswer[] | null) => void
  /** Stops the run. If it is waiting on an approval or a question, that is rejected or skipped first. */
  'agent:stop': (threadId: string) => void
  /** Holds a message until the run's next step, or until the agent is free. False when the queue is full. */
  'queue:add': (threadId: string, text: string, attachments: Attachment[]) => boolean
  'queue:remove': (threadId: string, id: string) => void
  /** Stops the run under way, if any, and sends this waiting message. */
  'queue:sendNow': (threadId: string, id: string) => void
  'queue:clear': (threadId: string) => void
  /** Lifts the pause a stop or error put on the queue, and sends the next message if the agent is free. */
  'queue:resume': (threadId: string) => void
  'settings:setContextLimit': (model: string, tokens: number) => PublicSettings
  'settings:setVariant': (model: string, variant: string) => PublicSettings
  /** Selects the chat model, with its variant. */
  'settings:selectModelVariant': (model: string, variant: string) => PublicSettings
  /** Adds a user provider (name + OpenAI-compatible base URL + key). Its model list comes from the provider. */
  'providers:addCustom': (name: string, baseUrl: string, key: string) => PublicSettings
  /** Removes a user provider, its key and its models. */
  'providers:removeCustom': (id: string) => PublicSettings
  /** Bytes of chat history and of workspace files on this Mac, and how many chats there are. */
  'data:usage': () => DataUsage
  /** Deletes every chat, project and workspace file, then restarts the app. Settings, keys, memory and linked folders stay. */
  'data:clear': () => void
  /** Asks where to save, then writes every chat, document and workspace file to one zip. Resolves when finished; null if the person chose no place. */
  'data:export': () => DataProgress | null
  /** The export or import now running, or the last one that ended. */
  'data:status': () => DataProgress | null
  /** Stops a running export or import. Nothing half-written is kept. */
  'data:cancel': () => void
  /** Asks for an export file and says what importing it would do. Changes nothing. */
  'data:importPick': () => ImportPreview | null
  /** Imports the file chosen with `data:importPick`, then restarts the app. */
  'data:import': () => DataProgress
  /** Tokens this app's model calls used on each of the last `days` days. */
  'usage:daily': (days: number) => UsageReport
  /** Fetches usage / rate-limit windows for one or all connected providers that support it. */
  'providers:usage': (providerId?: string, force?: boolean) => Record<string, ProviderUsage>
  /** Starts an OAuth device-code sign-in flow for a provider. Progress arrives via `providers:authState`. */
  'providers:startDeviceAuth': (providerId: ProviderId) => ProviderAuthState
  /** Cancels an in-progress device-code sign-in flow for a provider. */
  'providers:cancelDeviceAuth': (providerId: ProviderId) => void
  /** Opens the pending device-code verification URL in the user's browser (https only). */
  'providers:openAuthUrl': (providerId: ProviderId) => void
  'agent:compact': (threadId: string) => void
  'browser:open': (threadId: string, tabId: string, url?: string) => BrowserTabInfo
  'browser:close': (tabId: string) => void
  'jobs:list': (threadId: string) => JobInfo[]
  'jobs:output': (id: string, from: number) => { text: string; next: number }
  'jobs:kill': (id: string) => void
  'browser:bounds': (tabId: string, rect: { x: number; y: number; width: number; height: number } | null) => void
  'browser:screenshot': (tabId: string) => string
  /** The page as a data URL, to stand in for the native view during a resize; with `size`, resized out of sight first. */
  'browser:still': (tabId: string, size?: { width: number; height: number }) => string
  'browser:navigate': (tabId: string, url: string) => string | undefined
  'browser:control': (tabId: string, on: boolean) => void
  'browser:nav': (tabId: string, action: 'back' | 'forward' | 'reload' | 'stop') => void
}

export type Channel = keyof IpcInvoke

/** A shell command the agent started in the background. Output stays in main; the interface fetches it by offset. */
export interface JobInfo { id: string; threadId: string; command: string; name: string; status: 'running' | 'exited' | 'killed' | 'failed'; exitCode: number | null; startedAt: number; endedAt: number | null; bytes: number; sandboxed?: boolean; /** A port the job printed that it is listening on (a dev server), once seen. */ port?: number }
export type JobEvent = { type: 'started' | 'changed'; job: JobInfo }

/** Workspaces group projects; a project groups chats and gives them shared instructions and a place for files. */
export interface WorkspaceInfo { id: string; name: string; createdAt: number }
export interface ProjectInfo { id: string; workspaceId: string; name: string; instructions: string; /** The main linked folder on disk. Without one, files live in app storage. */ folderPath: string | null; /** Further folders the chats may read and edit, addressed by absolute path. */ extraFolders: string[]; /** Which mode this project belongs to. */ mode: ThreadMode; /** Command prefixes that no longer ask for approval in this project. */ allowedCommands: string[]; createdAt: number }
export interface WorkspaceTree { workspaces: WorkspaceInfo[]; projects: ProjectInfo[] }
export interface ProjectPatch { allowedCommands?: string[]; name?: string; instructions?: string; folderPath?: string | null; extraFolders?: string[]; workspaceId?: string }
