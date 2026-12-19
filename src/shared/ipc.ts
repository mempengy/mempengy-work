import type { AgentEvent, Decision } from './events'

export type ProviderId = 'anthropic' | 'openai' | 'google' | 'openrouter' | 'ollama' | 'opencode' | 'opencode-go'

export const PROVIDERS: { id: ProviderId; label: string; needsKey: boolean; hint: string }[] = [
  { id: 'anthropic', label: 'Anthropic', needsKey: true, hint: 'sk-ant-…' },
  { id: 'openai', label: 'OpenAI', needsKey: true, hint: 'sk-…' },
  { id: 'google', label: 'Google Gemini', needsKey: true, hint: 'AIza…' },
  { id: 'openrouter', label: 'OpenRouter', needsKey: true, hint: 'sk-or-…' },
  { id: 'ollama', label: 'Ollama (local)', needsKey: false, hint: '' },
  { id: 'opencode-go', label: 'OpenCode Go', needsKey: true, hint: 'OpenCode Go API key' },
  { id: 'opencode', label: 'OpenCode Zen', needsKey: true, hint: 'OpenCode Zen API key' }
]

export interface ModelEntry {
  provider: ProviderId
  id: string
}

/** Everything the UI may know about settings. API keys are never included. */
export interface PublicSettings {
  keys: Record<ProviderId, boolean>
  ollamaUrl: string
  models: ModelEntry[]
  activeModel: string // "provider:model"
  workspace: string | null
  recents: string[]
  encryptionAvailable: boolean
}

export interface ThreadRow {
  id: string
  title: string
  workspace: string | null
  model: string
  updatedAt: number
}

export type ThreadItem = { kind: 'user'; text: string; at: number } | { kind: 'event'; event: AgentEvent }

export interface FileNode { path: string; name: string; dir: boolean; depth: number }
export interface FileChange { path: string; status: 'A' | 'M'; before: string; after: string }

export type SettingsPatch = Partial<Pick<PublicSettings, 'models' | 'activeModel'>>

/** The single source of truth for request/response IPC. Main implements it; preload and renderer call it. */
export interface IpcInvoke {
  'settings:get': () => PublicSettings
  'settings:setKey': (provider: ProviderId, key: string) => PublicSettings
  'settings:clearKey': (provider: ProviderId) => PublicSettings
  'settings:connectOllama': (url: string) => PublicSettings
  'settings:update': (patch: SettingsPatch) => PublicSettings
  'workspace:pick': () => PublicSettings
  'workspace:set': (path: string) => PublicSettings
  'files:tree': () => FileNode[]
  'files:changes': (threadId: string) => FileChange[]
  'threads:list': () => ThreadRow[]
  'threads:create': (title?: string) => ThreadRow
  'threads:rename': (id: string, title: string) => void
  'threads:delete': (id: string) => void
  'threads:load': (id: string) => ThreadItem[]
  'agent:send': (threadId: string, text: string) => void
  'agent:resume': (threadId: string, decisions: Decision[]) => void
  'agent:stop': (threadId: string) => void
  'browser:bounds': (rect: { x: number; y: number; width: number; height: number } | null) => void
  'browser:navigate': (url: string) => string | undefined
}

export type Channel = keyof IpcInvoke
