import { mkdirSync, readFileSync, writeFileSync, existsSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import type { ModelEntry, ProviderId, PublicSettings, SearchProviderId, SettingsPatch } from '../shared/ipc'
import { PROVIDERS, SEARCH_PROVIDERS } from '../shared/ipc'
import type { PermissionMode, SandboxConfig } from '../shared/events'

/** Encrypts secrets at rest. Electron's safeStorage (macOS Keychain) in the app; swappable in tests. */
export interface Cipher {
  available(): boolean
  encrypt(plain: string): string // base64
  decrypt(b64: string): string
}

interface Stored {
  ollamaUrl: string
  models: ModelEntry[]
  activeModel: string
  workspace: string | null
  recents: string[]
  /** Context window overrides by "provider:model", in tokens. */
  contextLimits: Record<string, number>
  /** The chosen variant (reasoning effort etc.) per "provider:model". */
  activeVariants: Record<string, string>
  permissionMode: PermissionMode
  sandbox: SandboxConfig
  searchProvider: SearchProviderId
  searxngUrl: string
  instructions: string
  /** Skill ids ("user:name" / "project:name") the user switched off. */
  disabledSkills: string[]
}

const DEFAULTS: Stored = {
  ollamaUrl: 'http://127.0.0.1:11434',
  models: [], // nothing is available until a provider is connected
  activeModel: '',
  workspace: null,
  recents: [],
  contextLimits: {},
  activeVariants: {},
  permissionMode: 'ask',
  sandbox: { enabled: true, network: false },
  searchProvider: 'duckduckgo',
  searxngUrl: '',
  instructions: '',
  disabledSkills: []
}

function atomicWrite(file: string, data: string, mode?: number) {
  const tmp = file + '.tmp'
  writeFileSync(tmp, data, { mode })
  renameSync(tmp, file)
}

export class Settings {
  private data: Stored
  private secrets: Partial<Record<string, string>> = {} // provider (or "search:<id>") -> encrypted base64
  private sFile: string
  private kFile: string

  constructor(
    dir: string,
    private cipher: Cipher,
    private sandboxInfo: () => { available: boolean; label: string | null } = () => ({ available: false, label: null })
  ) {
    mkdirSync(dir, { recursive: true })
    this.sFile = join(dir, 'settings.json')
    this.kFile = join(dir, 'secrets.json')
    const raw = this.read<Partial<Stored>>(this.sFile, {})
    this.data = { ...DEFAULTS, ...raw, sandbox: { ...DEFAULTS.sandbox, ...(raw.sandbox ?? {}) } }
    this.secrets = this.read(this.kFile, {})
    this.normalize()
  }

  private read<T>(file: string, fallback: T): T {
    try {
      return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : fallback
    } catch {
      return fallback
    }
  }

  /** A model is offered only while its provider is connected (has a key; Ollama needs none). The active model must be one of them. */
  private normalize() {
    this.data.models = this.data.models.filter((m) => !PROVIDERS.find((p) => p.id === m.provider)?.needsKey || !!this.secrets[m.provider])
    const key = (m: ModelEntry) => `${m.provider}:${m.id}`
    if (!this.data.models.some((m) => key(m) === this.data.activeModel)) this.data.activeModel = this.data.models[0] ? key(this.data.models[0]) : ''
    // A chosen variant survives only while its model exists and the provider still offers that variant.
    const byKey = new Map(this.data.models.map((m) => [key(m), m]))
    this.data.activeVariants = Object.fromEntries(Object.entries(this.data.activeVariants ?? {}).filter(([k, v]) => v && byKey.get(k)?.variants?.includes(v)))
  }

  /** Replaces one provider's models (what the provider reported), keeping everyone else's. */
  setProviderModels(provider: ProviderId, entries: Omit<ModelEntry, 'provider'>[]) {
    this.data.models = [...this.data.models.filter((m) => m.provider !== provider), ...entries.map((e) => ({ provider, id: e.id, ...(e.variants?.length ? { variants: e.variants } : {}) }))]
    this.normalize()
    this.save()
    return this.public()
  }

  setOllamaUrl(url: string) {
    this.data.ollamaUrl = url.trim() || DEFAULTS.ollamaUrl
    this.save()
  }

  private save() {
    atomicWrite(this.sFile, JSON.stringify(this.data, null, 2))
  }

  /** Main-process only. Never forwarded to the renderer. */
  getKey(p: ProviderId): string | undefined {
    const enc = this.secrets[p]
    if (!enc) return undefined
    try {
      return this.cipher.decrypt(enc)
    } catch {
      return undefined
    }
  }

  get permissionMode() {
    return this.data.permissionMode
  }
  get sandbox(): SandboxConfig {
    return this.data.sandbox
  }
  get searchProvider(): SearchProviderId {
    return this.data.searchProvider
  }
  get searxngUrl(): string {
    return this.data.searxngUrl
  }
  /** Main-process only. Never forwarded to the renderer. */
  getSearchKey(p: SearchProviderId): string | undefined {
    const enc = this.secrets[`search:${p}`]
    if (!enc) return undefined
    try {
      return this.cipher.decrypt(enc)
    } catch {
      return undefined
    }
  }
  setSearchKey(p: SearchProviderId, key: string) {
    if (!this.cipher.available()) throw new Error('Secure storage is not available on this system; refusing to store the key in plain text.')
    const k = key.trim()
    if (!k) throw new Error('Empty key')
    this.secrets[`search:${p}`] = this.cipher.encrypt(k)
    atomicWrite(this.kFile, JSON.stringify(this.secrets), 0o600)
    return this.public()
  }
  clearSearchKey(p: SearchProviderId) {
    delete this.secrets[`search:${p}`]
    atomicWrite(this.kFile, JSON.stringify(this.secrets), 0o600)
    return this.public()
  }
  setSearch(patch: { provider?: SearchProviderId; searxngUrl?: string }) {
    if (patch.provider && SEARCH_PROVIDERS.some((p) => p.id === patch.provider)) this.data.searchProvider = patch.provider
    if (typeof patch.searxngUrl === 'string') this.data.searxngUrl = patch.searxngUrl.trim().replace(/\/+$/, '')
    this.save()
    return this.public()
  }
  get contextLimits() {
    return this.data.contextLimits
  }
  /** Set (or with 0, clear) the context window for one model. */
  setContextLimit(model: string, tokens: number) {
    const next = { ...this.data.contextLimits }
    if (tokens > 0) next[model] = Math.round(tokens)
    else delete next[model]
    this.data.contextLimits = next
    this.save()
    return this.public()
  }

  /** The model's chosen variant (reasoning effort etc.); "" when the provider default applies. */
  variantOf(model: string): string {
    return this.data.activeVariants[model] ?? ''
  }
  /** Set (or with "", clear) the variant of one model. Refuses a variant the model does not offer. */
  setVariant(model: string, variant: string) {
    const next = { ...this.data.activeVariants }
    if (variant && !this.data.models.find((m) => `${m.provider}:${m.id}` === model)?.variants?.includes(variant)) throw new Error(`"${model}" has no variant "${variant}".`)
    if (variant) next[model] = variant
    else delete next[model]
    this.data.activeVariants = next
    this.save()
    return this.public()
  }

  get instructions() {
    return this.data.instructions
  }
  setInstructions(text: string) {
    if (text.length > 20_000) throw new Error('Keep it under 20,000 characters.')
    this.data.instructions = text
    this.save()
    return this.public()
  }
  get disabledSkills() {
    return this.data.disabledSkills
  }
  setDisabledSkills(ids: string[]) {
    this.data.disabledSkills = ids
    this.save()
  }

  get ollamaUrl() {
    return this.data.ollamaUrl
  }
  get workspace() {
    return this.data.workspace
  }
  get activeModel() {
    return this.data.activeModel
  }

  setKey(p: ProviderId, key: string) {
    if (!this.cipher.available()) throw new Error('Secure storage is not available on this system; refusing to store the key in plain text.')
    const k = key.trim()
    if (!k) throw new Error('Empty key')
    this.secrets[p] = this.cipher.encrypt(k)
    atomicWrite(this.kFile, JSON.stringify(this.secrets), 0o600)
    return this.public()
  }

  clearKey(p: ProviderId) {
    delete this.secrets[p]
    atomicWrite(this.kFile, JSON.stringify(this.secrets), 0o600)
    this.normalize() // its models go with it
    this.save()
    return this.public()
  }

  update(patch: SettingsPatch) {
    if (patch.models) {
      const seen = new Set<string>()
      this.data.models = patch.models.filter((m) => {
        const k = `${m.provider}:${m.id.trim()}`
        if (!m.id.trim() || seen.has(k)) return false
        seen.add(k)
        return true
      })
    }
    if (patch.activeModel) this.data.activeModel = patch.activeModel
    if (patch.permissionMode && ['ask', 'edits', 'auto'].includes(patch.permissionMode)) this.data.permissionMode = patch.permissionMode
    if (patch.sandbox) {
      this.data.sandbox = {
        enabled: typeof patch.sandbox.enabled === 'boolean' ? patch.sandbox.enabled : this.data.sandbox.enabled,
        network: typeof patch.sandbox.network === 'boolean' ? patch.sandbox.network : this.data.sandbox.network
      }
    }
    this.normalize()
    this.save()
    return this.public()
  }

  setWorkspace(path: string | null) {
    this.data.workspace = path
    if (path) this.data.recents = [path, ...this.data.recents.filter((r) => r !== path)].slice(0, 8)
    this.save()
    return this.public()
  }

  public(): PublicSettings {
    const keys = Object.fromEntries(PROVIDERS.map((p) => [p.id, !!this.secrets[p.id]])) as Record<ProviderId, boolean>
    const searchKeys = Object.fromEntries(SEARCH_PROVIDERS.map((p) => [p.id, !!this.secrets[`search:${p.id}`]])) as Record<SearchProviderId, boolean>
    const { disabledSkills: _d, searchProvider, searxngUrl, ...visible } = this.data
    const sb = this.sandboxInfo()
    return {
      keys,
      ...visible,
      search: { provider: searchProvider, searxngUrl, keys: searchKeys },
      sandboxAvailable: sb.available,
      sandboxLabel: sb.label,
      encryptionAvailable: this.cipher.available()
    }
  }
}
