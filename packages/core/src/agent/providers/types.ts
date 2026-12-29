import type { BaseCallbackHandler } from '@langchain/core/callbacks/base';
import type { BaseLanguageModel } from '@langchain/core/language_models/base';
import type { Modality, ModelEntry, ProviderMeta, ProviderUsage } from '@mempengy/shared/ipc';
import type { DeviceCodeFlowConfig, OAuthTokenResult } from './auth/device-code';
import type { PkceFlowConfig } from './auth/pkce';
import type { ProviderCredential } from '../../settings/secrets';

export class ProviderError extends Error {
  constructor(
    message: string,
    readonly status?: number
  ) {
    super(message);
  }

  get rejected() {
    return this.status === 401 || this.status === 403;
  }
}

export type ProviderModelEntry = Omit<ModelEntry, 'provider'>;

/** Per-request credentials, endpoint overrides, and hooks passed into a ModelProvider. */
export interface ProviderRequestContext {
  apiKey?: string;
  baseUrl?: string;
  fetch?: typeof fetch;
  /**
   * In a user's container, where a request for `target` goes and what it must carry, for a client that takes no `fetch`. `requestHeaders` are
   * read anew for each request, as they depend on the chat that makes it. The
   * provider's own address is used where this is left out.
   */
  through?: (target: string) => { baseUrl: string; headers: Record<string, string>; requestHeaders: () => Record<string, string> };
  /** Called by header-based providers when a request response yields updated rate-limit / usage data. */
  onUsage?: (usage: ProviderUsage) => void;
  /** Given to the chat model's constructor, so they survive `bindTools` and `withConfig`, which rebuild the model. */
  callbacks?: BaseCallbackHandler[];
}

/**
 * Contract implemented by every model provider.
 * All provider requests (model discovery, chat/inference creation, and usage limit queries)
 * as well as provider/model metadata flow through this interface.
 */
export interface ModelProvider {
  readonly meta: ProviderMeta;

  /** For a contributed provider: the origins its key may be sent to. Without it, a server cannot send the key for a container. */
  readonly origins?: readonly string[];

  /** Optional OAuth 2.0 Device Authorization Grant (RFC 8628) configuration for providers that support browser sign-in. */
  readonly deviceCodeFlow?: DeviceCodeFlowConfig;

  /** Optional OAuth Authorization Code + PKCE configuration for providers that redirect to a loopback callback. */
  readonly pkceFlow?: PkceFlowConfig;

  /** Trades a saved sign-in's refresh token for new tokens, for providers that need more than the standard device-code refresh. */
  refreshCredential?(credential: Extract<ProviderCredential, { kind: 'oauth' }>, fetchFn: typeof fetch): Promise<OAuthTokenResult>;

  /** Tells the provider a sign-in is over. Resolves `true` when the provider confirmed it. Never throws. */
  signOut?(credential: Extract<ProviderCredential, { kind: 'oauth' }>, fetchFn: typeof fetch): Promise<boolean>;

  /** Discovers available models and their metadata (variants, modalities, context window). */
  listModels(ctx: ProviderRequestContext): Promise<ProviderModelEntry[]>;

  /** Creates a LangChain chat model for a specific model id and optional variant. */
  createChatModel(modelId: string, variant: string, ctx: ProviderRequestContext): Promise<BaseLanguageModel>;

  /** Whether a model on this provider supports a given input modality (e.g. 'image'). */
  supportsModality(model: ModelEntry | undefined, modelId: string, modality: Modality): boolean;

  /** Returns the context window size (in tokens) for a model on this provider. */
  getContextWindow(model: ModelEntry | undefined, modelId: string): number;

  /** Returns the provider's current usage / rate-limit windows, or null when unsupported. */
  getUsageLimits(ctx: ProviderRequestContext): Promise<ProviderUsage | null>;

  /** Clears any in-memory cached usage or state (e.g. on key change or disconnect). */
  clearCache?(): void;
}
