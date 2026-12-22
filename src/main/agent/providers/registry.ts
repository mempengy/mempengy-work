import type { BaseCallbackHandler } from '@langchain/core/callbacks/base'
import type { BaseLanguageModel } from '@langchain/core/language_models/base'
import type { Modality, ProviderMeta, ProviderUsage } from '../../../shared/ipc'
import type { Settings } from '../../settings'
import { DEFAULT_LIMIT, MIN_LIMIT } from '../context'
import { AnthropicProvider } from './anthropic'
import { DeviceAuthError, refreshAccessToken } from './auth/device-code'
import { CustomOpenAIProvider } from './custom'
import { GoogleProvider } from './google'
import { OllamaProvider } from './ollama'
import { OpenAIProvider } from './openai'
import { OpenCodeProvider } from './opencode'
import { OpenRouterProvider } from './openrouter'
import { ProviderError, type ModelProvider, type ProviderModelEntry, type ProviderRequestContext } from './types'
import { copy } from '../../../themes/active'

const DEFAULT_USAGE_TTL_MS = 60_000
const TOKEN_REFRESH_BUFFER_MS = 60_000

/**
 * Default list of built-in providers.
 * Adding a new built-in provider only requires creating its ModelProvider class and adding it here.
 */
export function createBuiltinProviders(): ModelProvider[] {
  return [
    new AnthropicProvider(),
    new OpenAIProvider(),
    new GoogleProvider(),
    new OpenRouterProvider(),
    new OpenCodeProvider('opencode-go'),
    new OpenCodeProvider('opencode'),
    new OllamaProvider()
  ]
}

export interface ProviderRegistryOptions {
  providers?: ModelProvider[]
  fetch?: typeof fetch
  usageTtlMs?: number
  /** Callbacks for every chat model this creates, such as the token usage recorder. */
  callbacksFor?: (providerId: string, modelId: string) => BaseCallbackHandler[]
}

/**
 * Single entry point for all provider operations in the main process:
 * model discovery, chat model creation, modality/metadata queries, and usage limit retrieval.
 */
export class ProviderRegistry {
  private readonly builtins: ModelProvider[]
  private readonly byId = new Map<string, ModelProvider>()
  private readonly customs = new Map<string, { url: string; name: string; provider: CustomOpenAIProvider }>()
  private readonly usageCache = new Map<string, { usage: ProviderUsage; fetchedAt: number }>()
  private readonly usageListeners = new Set<(usage: ProviderUsage) => void>()
  private readonly refreshInflight = new Map<string, Promise<string | undefined>>()
  private readonly defaultFetch: typeof fetch
  private readonly usageTtlMs: number
  private readonly callbacksFor?: ProviderRegistryOptions['callbacksFor']

  constructor(
    private readonly settings: Settings,
    opts: ProviderRegistryOptions = {}
  ) {
    this.builtins = opts.providers ?? createBuiltinProviders()
    for (const p of this.builtins) {
      // A `contrib/` provider with a built-in's id would otherwise take its place and be sent its key.
      if (this.byId.has(p.meta.id)) throw new Error(`Provider "${p.meta.id}" is defined twice.`)
      this.byId.set(p.meta.id, p)
    }
    this.defaultFetch = opts.fetch ?? fetch
    this.usageTtlMs = opts.usageTtlMs ?? DEFAULT_USAGE_TTL_MS
    this.callbacksFor = opts.callbacksFor
  }

  /** Ordered metadata for all built-in providers, supplied by their implementations. */
  builtinMeta(): ProviderMeta[] {
    return this.builtins.map((p) => p.meta)
  }

  /** Resolves a built-in or user-added custom provider by id. */
  get(providerId: string): ModelProvider | undefined {
    const builtin = this.byId.get(providerId)
    if (builtin) return builtin
    const custom = this.settings.customProvider(providerId)
    if (!custom) {
      this.customs.delete(providerId)
      return undefined
    }
    const existing = this.customs.get(providerId)
    if (existing && existing.url === custom.baseUrl && existing.name === custom.name) return existing.provider
    const provider = new CustomOpenAIProvider(custom)
    this.customs.set(providerId, { url: custom.baseUrl, name: custom.name, provider })
    return provider
  }

  /** Subscribe to live usage updates (e.g. captured from response headers or API refreshes). */
  onUsage(listener: (usage: ProviderUsage) => void): () => void {
    this.usageListeners.add(listener)
    return () => this.usageListeners.delete(listener)
  }

  private emitUsage(usage: ProviderUsage) {
    this.usageCache.set(usage.providerId, { usage, fetchedAt: usage.updatedAt })
    for (const fn of this.usageListeners) fn(usage)
  }

  private async resolveApiKey(providerId: string, provider: ModelProvider | undefined, overrideKey?: string): Promise<string | undefined> {
    if (overrideKey !== undefined) return overrideKey
    const cred = this.settings.getCredential(providerId)
    if (!cred) return undefined
    if (cred.kind === 'apiKey') return cred.apiKey
    const needsRefresh =
      cred.refreshToken &&
      provider?.deviceCodeFlow &&
      cred.expiresAt !== undefined &&
      Date.now() >= cred.expiresAt - TOKEN_REFRESH_BUFFER_MS
    if (!needsRefresh) return cred.accessToken

    const existing = this.refreshInflight.get(providerId)
    if (existing) return existing

    const cfg = provider.deviceCodeFlow!
    const refreshToken = cred.refreshToken!
    const task = refreshAccessToken(cfg, refreshToken, this.defaultFetch)
      .then((next) => {
        this.settings.setCredential(providerId, {
          kind: 'oauth',
          accessToken: next.accessToken,
          ...(next.refreshToken ? { refreshToken: next.refreshToken } : {}),
          ...(next.expiresAt !== undefined ? { expiresAt: next.expiresAt } : {}),
          ...(next.scope ? { scope: next.scope } : cred.scope ? { scope: cred.scope } : {}),
          ...(next.account ? { account: next.account } : cred.account ? { account: cred.account } : {}),
          needsReauth: false
        })
        return next.accessToken
      })
      .catch((err) => {
        if (err instanceof DeviceAuthError && err.invalidGrant) {
          this.settings.setNeedsReauth(providerId, true)
        }
        return cred.accessToken
      })
      .finally(() => {
        if (this.refreshInflight.get(providerId) === task) this.refreshInflight.delete(providerId)
      })

    this.refreshInflight.set(providerId, task)
    return task
  }

  private async contextFor(providerId: string, override?: Partial<ProviderRequestContext>): Promise<ProviderRequestContext> {
    const provider = this.get(providerId)
    const isUrlOnly = !!provider && provider.meta.auth.length === 1 && provider.meta.auth[0].kind === 'url'
    const baseUrl =
      override?.baseUrl ??
      (isUrlOnly
        ? this.settings.ollamaUrl
        : this.settings.customProvider(providerId)?.baseUrl)
    return {
      apiKey: await this.resolveApiKey(providerId, provider, override?.apiKey),
      baseUrl,
      fetch: override?.fetch ?? this.defaultFetch,
      onUsage: (u) => {
        this.emitUsage(u)
        override?.onUsage?.(u)
      }
    }
  }

  /** Discovers models for one provider through its ModelProvider implementation, filling in provider-resolved context windows. */
  async listModels(providerId: string, override?: Partial<ProviderRequestContext>): Promise<ProviderModelEntry[]> {
    const provider = this.get(providerId)
    if (!provider) throw new ProviderError(copy.system.providers.unknown(providerId))
    const entries = await provider.listModels(await this.contextFor(providerId, override))
    return entries.map((e) => {
      if (e.contextWindow && e.contextWindow > 0) return e
      const cw = provider.getContextWindow({ ...e, provider: providerId }, e.id)
      return cw > 0 ? { ...e, contextWindow: cw } : e
    })
  }

  /** Creates a LangChain chat model for "provider:model" through its ModelProvider implementation. */
  async resolveModel(fullModelId: string, variant: string = this.settings.variantOf(fullModelId)): Promise<BaseLanguageModel> {
    const i = fullModelId.indexOf(':')
    if (i <= 0) throw new Error(copy.system.providers.unknownInModel(fullModelId))
    const providerId = fullModelId.slice(0, i)
    const modelId = fullModelId.slice(i + 1)
    const provider = this.get(providerId)
    if (!provider) throw new Error(copy.system.providers.unknownInModel(fullModelId))
    return provider.createChatModel(modelId, variant, { ...(await this.contextFor(providerId)), callbacks: this.callbacksFor?.(providerId, modelId) })
  }

  /** Whether "provider:model" supports a given input modality (e.g. 'image'). */
  supportsModality(fullModelId: string, modality: Modality): boolean {
    const i = fullModelId.indexOf(':')
    if (i <= 0) return false
    const providerId = fullModelId.slice(0, i)
    const modelId = fullModelId.slice(i + 1)
    const provider = this.get(providerId)
    const entry = this.settings.public().models.find((m) => m.provider === providerId && m.id === modelId)
    if (provider) return provider.supportsModality(entry, modelId, modality)
    return false
  }

  seesImages(fullModelId: string): boolean {
    return this.supportsModality(fullModelId, 'image')
  }

  takesImagesInToolResults(fullModelId: string): boolean {
    const i = fullModelId.indexOf(':')
    if (i <= 0) return false
    const provider = this.get(fullModelId.slice(0, i))
    return provider?.meta.supportsToolResultImages ?? false
  }

  /** Context window in tokens: user override -> provider.getContextWindow() -> DEFAULT_LIMIT. */
  contextLimit(fullModelId: string): number {
    const overrides = this.settings.contextLimits
    if (overrides[fullModelId] > 0) return Math.max(overrides[fullModelId], MIN_LIMIT)
    const i = fullModelId.indexOf(':')
    if (i > 0) {
      const providerId = fullModelId.slice(0, i)
      const modelId = fullModelId.slice(i + 1)
      const provider = this.get(providerId)
      if (provider) {
        const entry = this.settings.public().models.find((m) => m.provider === providerId && m.id === modelId)
        return Math.max(provider.getContextWindow(entry, modelId), MIN_LIMIT)
      }
    }
    return DEFAULT_LIMIT
  }

  /** Fetches (or returns cached) usage limits for one provider. Returns null if unsupported or disconnected. */
  async getUsageLimits(providerId: string, opts: { force?: boolean } = {}): Promise<ProviderUsage | null> {
    const provider = this.get(providerId)
    if (!provider || !provider.meta.supportsUsageLimits) return null
    const isUrlOnly = provider.meta.auth.length === 1 && provider.meta.auth[0].kind === 'url'
    if (!isUrlOnly && !this.settings.getCredential(providerId)) return null

    const cached = this.usageCache.get(providerId)
    if (!opts.force && cached && Date.now() - cached.fetchedAt < this.usageTtlMs) {
      return cached.usage
    }

    const usage = await provider.getUsageLimits(await this.contextFor(providerId))
    if (usage) {
      this.emitUsage(usage)
    }
    return usage
  }

  /** Fetches usage limits for all connected providers that support usage reporting. */
  async getAllUsageLimits(opts: { force?: boolean } = {}): Promise<Record<string, ProviderUsage>> {
    const connected = this.settings.connectedProviders()
    const results = await Promise.all(
      connected.map(async (id) => {
        const usage = await this.getUsageLimits(id, opts)
        return usage ? ([id, usage] as const) : null
      })
    )
    const out: Record<string, ProviderUsage> = {}
    for (const pair of results) {
      if (pair) out[pair[0]] = pair[1]
    }
    return out
  }

  /** Clears cached usage for one provider (or all providers when omitted). */
  clearUsageCache(providerId?: string) {
    if (providerId) {
      this.usageCache.delete(providerId)
      this.get(providerId)?.clearCache?.()
    } else {
      this.usageCache.clear()
      for (const p of this.builtins) p.clearCache?.()
      for (const c of this.customs.values()) c.provider.clearCache?.()
    }
  }

  /**
   * Re-fetches every connected provider's model list (app load). A provider that cannot be reached,
   * or that answers with nothing, keeps its stored list. Returns true when at least one list changed.
   */
  async refreshStoredModels(): Promise<boolean> {
    let changed = false
    for (const p of this.settings.connectedProviders()) {
      try {
        const entries = await this.listModels(p)
        if (entries.length) {
          this.settings.setProviderModels(p, entries)
          changed = true
        }
      } catch {
        /* unreachable or rejected: keep the stored list */
      }
    }
    return changed
  }
}
