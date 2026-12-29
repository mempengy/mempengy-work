import type { BaseCallbackHandler } from '@langchain/core/callbacks/base';
import type { BaseLanguageModel } from '@langchain/core/language_models/base';
import type { Modality, ProviderMeta, ProviderUsage } from '@mempengy/shared/ipc';
import type { Settings } from '../../settings';
import { DEFAULT_LIMIT, MIN_LIMIT } from '../context';
import type { ProviderCredential } from '../../settings/secrets';
import { AnthropicProvider } from './anthropic';
import { DeviceAuthError, refreshAccessToken } from './auth/device-code';
import { CustomOpenAIProvider } from './custom';
import { GoogleProvider } from './google';
import { OllamaProvider } from './ollama';
import { OpenAIChatGptProvider } from './openai-chatgpt';
import { OpenAIProvider } from './openai';
import { OpenCodeProvider } from './opencode';
import { OpenRouterProvider } from './openrouter';
import { ProviderError, type ModelProvider, type ProviderModelEntry, type ProviderRequestContext } from './types';
import { copy } from '@mempengy/themes/active';
import { findModel, parseModelRef } from '@mempengy/shared/model-ref';

const DEFAULT_USAGE_TTL_MS = 60_000;
const TOKEN_REFRESH_BUFFER_MS = 60_000;

/**
 * Default list of built-in providers.
 * Adding a new built-in provider only requires creating its ModelProvider class and adding it here.
 */
export function createBuiltinProviders(): ModelProvider[] {
  return [
    new AnthropicProvider(),
    new OpenAIProvider(),
    new OpenAIChatGptProvider(),
    new GoogleProvider(),
    new OpenRouterProvider(),
    new OpenCodeProvider('opencode-go'),
    new OpenCodeProvider('opencode'),
    new OllamaProvider()
  ];
}

export interface ProviderRegistryOptions {
  providers?: ModelProvider[];
  fetch?: typeof fetch;
  usageTtlMs?: number;
  /** How one provider's requests are sent, where not straight to it (see `ProviderRequestContext`). */
  transport?: (providerId: string) => Pick<ProviderRequestContext, 'fetch' | 'through'>;
  /** Callbacks for every chat model this creates, such as the token usage recorder. */
  callbacksFor?: (providerId: string, modelId: string) => BaseCallbackHandler[];
}

/**
 * Single entry point for all provider operations in the main process:
 * model discovery, chat model creation, modality/metadata queries, and usage limit retrieval.
 */
type OAuthCredential = Extract<ProviderCredential, { kind: 'oauth' }>;

/** Whether a sign-in can be traded for a new one. */
export const canRenewSignIn = (provider: ModelProvider | undefined, credential: OAuthCredential): boolean =>
  !!credential.refreshToken && !!(provider?.refreshCredential || provider?.deviceCodeFlow);

/**
 * Trades a sign-in's refresh token for new tokens, with the provider's own code. What comes back is the sign-in to save: what the
 * provider did not repeat is kept. For a sign-in that `canRenewSignIn`.
 */
export async function requestNewSignIn(provider: ModelProvider, credential: OAuthCredential, fetchFn: typeof fetch): Promise<OAuthCredential> {
  const next = provider.refreshCredential
    ? await provider.refreshCredential(credential, fetchFn)
    : await refreshAccessToken(provider.deviceCodeFlow!, credential.refreshToken!, fetchFn);
  const scope = next.scope || credential.scope;
  const account = next.account || credential.account;
  const clientId = next.clientId || credential.clientId;

  return {
    kind: 'oauth',
    accessToken: next.accessToken,
    ...(next.refreshToken ? { refreshToken: next.refreshToken } : {}),
    ...(next.expiresAt !== undefined ? { expiresAt: next.expiresAt } : {}),
    ...(scope ? { scope } : {}),
    ...(account ? { account } : {}),
    ...(clientId ? { clientId } : {}),
    needsReauth: false
  };
}

export class ProviderRegistry {
  private readonly builtins: ModelProvider[];
  private readonly byId = new Map<string, ModelProvider>();
  private readonly customs = new Map<string, { url: string; name: string; provider: CustomOpenAIProvider }>();
  private readonly usageCache = new Map<string, { usage: ProviderUsage; fetchedAt: number }>();
  private readonly usageListeners = new Set<(usage: ProviderUsage) => void>();
  private readonly refreshInflight = new Map<string, Promise<string | undefined>>();
  private readonly defaultFetch: typeof fetch;
  private readonly usageTtlMs: number;
  private readonly callbacksFor?: ProviderRegistryOptions['callbacksFor'];
  private readonly transport: NonNullable<ProviderRegistryOptions['transport']>;

  constructor(
    private readonly settings: Settings,
    opts: ProviderRegistryOptions = {}
  ) {
    this.builtins = opts.providers ?? createBuiltinProviders();
    for (const provider of this.builtins) {
      // A `contrib/` provider with a built-in's id would otherwise take its place and be sent its key.
      if (this.byId.has(provider.meta.id)) {
        throw new Error(`Provider "${provider.meta.id}" is defined twice.`);
      }

      this.byId.set(provider.meta.id, provider);
    }

    this.defaultFetch = opts.fetch ?? fetch;
    this.usageTtlMs = opts.usageTtlMs ?? DEFAULT_USAGE_TTL_MS;
    this.callbacksFor = opts.callbacksFor;
    this.transport = opts.transport ?? (() => ({}));
  }

  /** Ordered metadata for all built-in providers, supplied by their implementations. */
  builtinMeta(): ProviderMeta[] {
    return this.builtins.map((provider) => provider.meta);
  }

  /** Resolves a built-in or user-added custom provider by id. */
  get(providerId: string): ModelProvider | undefined {
    const builtin = this.byId.get(providerId);
    if (builtin) {
      return builtin;
    }

    const custom = this.settings.customProvider(providerId);
    if (!custom) {
      this.customs.delete(providerId);

      return undefined;
    }

    const existing = this.customs.get(providerId);
    if (existing && existing.url === custom.baseUrl && existing.name === custom.name) {
      return existing.provider;
    }

    const provider = new CustomOpenAIProvider(custom);
    this.customs.set(providerId, { url: custom.baseUrl, name: custom.name, provider });

    return provider;
  }

  /** Subscribe to live usage updates (e.g. captured from response headers or API refreshes). */
  onUsage(listener: (usage: ProviderUsage) => void): () => void {
    this.usageListeners.add(listener);

    return () => this.usageListeners.delete(listener);
  }

  private isDisposed = false;

  /** Whether a sign-in is being refreshed. Closing now would let a second registry present the same refresh token. */
  isBusy(): boolean {
    return this.refreshInflight.size > 0;
  }

  /**
   * The user's registry is being closed: nobody hears of usage any more, what was cached is forgotten and no refresh starts. One already
   * sent is left to finish and save its tokens: the provider has replaced the refresh token by then, so dropping the answer would sign
   * the user out. The provider objects are not touched, since some are shared by every user.
   */
  dispose(): void {
    this.isDisposed = true;
    this.usageListeners.clear();
    this.usageCache.clear();
    this.customs.clear();
  }

  private emitUsage(usage: ProviderUsage) {
    if (this.isDisposed) {
      return;
    }

    this.usageCache.set(usage.providerId, { usage, fetchedAt: usage.updatedAt });
    for (const fn of this.usageListeners) {
      fn(usage);
    }
  }

  private async resolveApiKey(providerId: string, provider: ModelProvider | undefined, overrideKey?: string): Promise<string | undefined> {
    if (overrideKey !== undefined) {
      return overrideKey;
    }

    const cred = this.settings.getCredential(providerId);
    if (!cred) {
      return undefined;
    }

    if (cred.kind === 'apiKey') {
      return cred.apiKey;
    }

    const canRefresh = !!provider && (!!provider.refreshCredential || !!provider.deviceCodeFlow);
    const needsRefresh =
      !this.isDisposed && cred.refreshToken && canRefresh && cred.expiresAt !== undefined && Date.now() >= cred.expiresAt - TOKEN_REFRESH_BUFFER_MS;
    if (!needsRefresh) {
      return cred.accessToken;
    }

    const existing = this.refreshInflight.get(providerId);
    if (existing) {
      return existing;
    }

    const task = requestNewSignIn(provider, cred, this.defaultFetch)
      .then((next) => {
        this.settings.setCredential(providerId, next);

        return next.accessToken;
      })
      .catch((err) => {
        if (err instanceof DeviceAuthError && err.invalidGrant) {
          this.settings.setNeedsReauth(providerId, true);
        }

        return cred.accessToken;
      })
      .finally(() => {
        if (this.refreshInflight.get(providerId) === task) {
          this.refreshInflight.delete(providerId);
        }
      });

    this.refreshInflight.set(providerId, task);

    return task;
  }

  /** Ends a sign-in at the provider before its tokens are dropped. Resolves `true` when there was nothing to end or the provider confirmed it. */
  async signOut(providerId: string): Promise<boolean> {
    const credential = this.settings.getCredential(providerId);
    const provider = this.get(providerId);
    if (credential?.kind !== 'oauth' || !provider?.signOut) {
      return true;
    }

    return provider.signOut(credential, this.defaultFetch);
  }

  private async contextFor(providerId: string, override?: Partial<ProviderRequestContext>): Promise<ProviderRequestContext> {
    const provider = this.get(providerId);
    const isUrlOnly = !!provider && provider.meta.auth.length === 1 && provider.meta.auth[0].kind === 'url';
    const baseUrl = override?.baseUrl ?? (isUrlOnly ? this.settings.ollamaUrl : this.settings.customProvider(providerId)?.baseUrl);

    return {
      apiKey: await this.resolveApiKey(providerId, provider, override?.apiKey),
      baseUrl,
      fetch: this.defaultFetch,
      ...this.transport(providerId),
      ...(override?.fetch ? { fetch: override.fetch } : {}),
      onUsage: (usage) => {
        this.emitUsage(usage);
        override?.onUsage?.(usage);
      }
    };
  }

  /** Discovers models for one provider through its ModelProvider implementation, filling in provider-resolved context windows. */
  async listModels(providerId: string, override?: Partial<ProviderRequestContext>): Promise<ProviderModelEntry[]> {
    const provider = this.get(providerId);
    if (!provider) {
      throw new ProviderError(copy.system.providers.unknown(providerId));
    }

    const entries = await provider.listModels(await this.contextFor(providerId, override));

    return entries.map((e) => {
      if (e.contextWindow && e.contextWindow > 0) {
        return e;
      }

      const cw = provider.getContextWindow({ ...e, provider: providerId }, e.id);

      return cw > 0 ? { ...e, contextWindow: cw } : e;
    });
  }

  /** Creates a LangChain chat model for "provider:model" through its ModelProvider implementation. */
  async resolveModel(fullModelId: string, variant: string = this.settings.variantOf(fullModelId)): Promise<BaseLanguageModel> {
    const { provider: providerId, id: modelId } = parseModelRef(fullModelId);
    const provider = this.get(providerId);
    if (!provider) {
      throw new Error(copy.system.providers.unknownInModel(fullModelId));
    }

    return provider.createChatModel(modelId, variant, { ...(await this.contextFor(providerId)), callbacks: this.callbacksFor?.(providerId, modelId) });
  }

  /** Whether "provider:model" supports a given input modality (e.g. 'image'). */
  supportsModality(fullModelId: string, modality: Modality): boolean {
    const { provider, id } = parseModelRef(fullModelId);

    return this.get(provider)?.supportsModality(findModel(this.settings.public().models, fullModelId), id, modality) ?? false;
  }

  seesImages(fullModelId: string): boolean {
    return this.supportsModality(fullModelId, 'image');
  }

  takesImagesInToolResults(fullModelId: string): boolean {
    return this.get(parseModelRef(fullModelId).provider)?.meta.supportsToolResultImages ?? false;
  }

  /** Context window in tokens: user override -> provider.getContextWindow() -> DEFAULT_LIMIT. */
  contextLimit(fullModelId: string): number {
    const overrides = this.settings.contextLimits;
    if (overrides[fullModelId] > 0) {
      return Math.max(overrides[fullModelId], MIN_LIMIT);
    }

    const { provider: providerId, id } = parseModelRef(fullModelId);
    const provider = this.get(providerId);

    return provider ? Math.max(provider.getContextWindow(findModel(this.settings.public().models, fullModelId), id), MIN_LIMIT) : DEFAULT_LIMIT;
  }

  /** Fetches (or returns cached) usage limits for one provider. Returns null if unsupported or disconnected. */
  async getUsageLimits(providerId: string, opts: { force?: boolean } = {}): Promise<ProviderUsage | null> {
    const provider = this.get(providerId);
    if (!provider || !provider.meta.supportsUsageLimits) {
      return null;
    }

    const isUrlOnly = provider.meta.auth.length === 1 && provider.meta.auth[0].kind === 'url';
    if (!isUrlOnly && !this.settings.getCredential(providerId)) {
      return null;
    }

    const cached = this.usageCache.get(providerId);
    if (!opts.force && cached && Date.now() - cached.fetchedAt < this.usageTtlMs) {
      return cached.usage;
    }

    const usage = await provider.getUsageLimits(await this.contextFor(providerId));
    if (usage) {
      this.emitUsage(usage);
    }

    return usage;
  }

  /** Fetches usage limits for all connected providers that support usage reporting. */
  async getAllUsageLimits(opts: { force?: boolean } = {}): Promise<Record<string, ProviderUsage>> {
    const connected = this.settings.connectedProviders();
    const results = await Promise.all(
      connected.map(async (id) => {
        const usage = await this.getUsageLimits(id, opts);

        return usage ? ([id, usage] as const) : null;
      })
    );
    const out: Record<string, ProviderUsage> = {};
    for (const pair of results) {
      if (pair) {
        out[pair[0]] = pair[1];
      }
    }

    return out;
  }

  /** Clears cached usage for one provider (or all providers when omitted). */
  clearUsageCache(providerId?: string) {
    if (providerId) {
      this.usageCache.delete(providerId);
      this.get(providerId)?.clearCache?.();
    } else {
      this.usageCache.clear();
      for (const provider of this.builtins) {
        provider.clearCache?.();
      }

      for (const custom of this.customs.values()) {
        custom.provider.clearCache?.();
      }
    }
  }

  /**
   * Re-fetches every connected provider's model list (app load). A provider that cannot be reached,
   * or that answers with nothing, keeps its stored list. Returns true when at least one list changed.
   */
  async refreshStoredModels(): Promise<boolean> {
    let changed = false;
    for (const provider of this.settings.connectedProviders()) {
      try {
        const entries = await this.listModels(provider);
        if (entries.length) {
          this.settings.setProviderModels(provider, entries);
          changed = true;
        }
      } catch {
        /* unreachable or rejected: keep the stored list */
      }
    }

    return changed;
  }
}
