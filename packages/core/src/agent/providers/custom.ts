import type { BaseLanguageModel } from '@langchain/core/language_models/base';
import { initChatModel } from 'langchain/chat_models/universal';
import type { CustomProvider, Modality, ModelEntry, ProviderMeta, ProviderUsage } from '@mempengy/shared/ipc';
import { createHeaderCapturingFetch, dedupeModels, defaultContextWindow, defaultSupportsModality, fetchJson, parseOpenAIModels } from './helpers';
import { parseOpenAIRateHeaders } from './openai';
import type { ModelProvider, ProviderModelEntry, ProviderRequestContext } from './types';
import { copy } from '@mempengy/themes/active';

export class CustomOpenAIProvider implements ModelProvider {
  readonly meta: ProviderMeta;
  private readonly baseUrl: string;
  private lastUsage: ProviderUsage | null = null;

  constructor(custom: CustomProvider) {
    this.baseUrl = custom.baseUrl.replace(/\/+$/, '');
    this.meta = {
      id: custom.id,
      label: custom.name,
      mark: custom.name.slice(0, 2).toUpperCase(),
      auth: [{ kind: 'apiKey', hint: copy.system.providers.apiKey }],
      isShareable: false,
      supportsToolResultImages: false,
      supportsUsageLimits: false
    };
  }

  private captureHeaders(headers: Headers, onUsage?: (usage: ProviderUsage) => void) {
    const windows = parseOpenAIRateHeaders(headers);
    if (!windows.length) {
      return;
    }

    this.lastUsage = { providerId: this.meta.id, windows, source: 'headers', updatedAt: Date.now() };
    onUsage?.(this.lastUsage);
  }

  async listModels(ctx: ProviderRequestContext): Promise<ProviderModelEntry[]> {
    const tracked = createHeaderCapturingFetch(ctx.fetch ?? fetch, (headers) => this.captureHeaders(headers, ctx.onUsage));
    const json = await fetchJson(`${this.baseUrl}/models`, { authorization: `Bearer ${ctx.apiKey}` }, tracked);

    return dedupeModels(parseOpenAIModels(json));
  }

  async createChatModel(modelId: string, variant: string, ctx: ProviderRequestContext): Promise<BaseLanguageModel> {
    if (!ctx.apiKey) {
      throw new Error(copy.system.providers.noKey(this.meta.label));
    }

    const tracked = createHeaderCapturingFetch(ctx.fetch ?? fetch, (headers) => this.captureHeaders(headers, ctx.onUsage));

    return (await initChatModel(modelId, {
      modelProvider: 'openai',
      callbacks: ctx.callbacks,
      apiKey: ctx.apiKey,
      configuration: { baseURL: this.baseUrl, fetch: tracked },
      ...(variant ? { reasoningEffort: variant } : {})
    })) as unknown as BaseLanguageModel;
  }

  supportsModality(model: ModelEntry | undefined, modelId: string, modality: Modality): boolean {
    return defaultSupportsModality(model, modelId, modality, this.meta.id);
  }

  getContextWindow(model: ModelEntry | undefined, modelId: string): number {
    return defaultContextWindow(model, modelId, this.meta.id);
  }

  async getUsageLimits(): Promise<ProviderUsage | null> {
    return this.lastUsage;
  }

  clearCache() {
    this.lastUsage = null;
  }
}
