import type { BaseLanguageModel } from '@langchain/core/language_models/base';
import { initChatModel } from 'langchain/chat_models/universal';
import type { Modality, ModelEntry, ProviderMeta, ProviderUsage } from '@mempengy/shared/ipc';
import { dedupeModels, defaultSupportsModality, fetchJson } from './helpers';
import type { ModelProvider, ProviderModelEntry, ProviderRequestContext } from './types';
import { copy } from '@mempengy/themes/active';

interface GeminiModel {
  name?: unknown;
  displayName?: unknown;
  supportedGenerationMethods?: string[];
  inputTokenLimit?: unknown;
}

export class GoogleProvider implements ModelProvider {
  readonly meta: ProviderMeta = {
    id: 'google',
    label: 'Google Gemini',
    mark: 'Gm',
    auth: [{ kind: 'apiKey', hint: 'AIza…' }],
    isShareable: true,
    supportsToolResultImages: true,
    supportsUsageLimits: false
  };

  async listModels(ctx: ProviderRequestContext): Promise<ProviderModelEntry[]> {
    const json = await fetchJson('https://generativelanguage.googleapis.com/v1beta/models?pageSize=100', { 'x-goog-api-key': ctx.apiKey! }, ctx.fetch ?? fetch);
    const entries: ProviderModelEntry[] = ((json as { models?: GeminiModel[] }).models ?? [])
      .filter((model) => (model.supportedGenerationMethods ?? []).includes('generateContent'))
      .map((model) => ({
        id: String(model.name ?? '').replace(/^models\//, ''),
        ...(typeof model.displayName === 'string' && model.displayName ? { name: model.displayName } : {}),
        modalities: { input: ['text', 'image', 'audio', 'video', 'pdf'], output: ['text'] },
        vision: true,
        ...(typeof model.inputTokenLimit === 'number' && model.inputTokenLimit > 0 ? { contextWindow: Math.round(model.inputTokenLimit) } : {})
      }));

    return dedupeModels(entries);
  }

  async createChatModel(modelId: string, _variant: string, ctx: ProviderRequestContext): Promise<BaseLanguageModel> {
    if (!ctx.apiKey) {
      throw new Error(copy.system.providers.noKey(this.meta.id));
    }

    const through = ctx.through?.('https://generativelanguage.googleapis.com');

    return (await initChatModel(modelId, {
      modelProvider: 'google-genai',
      callbacks: ctx.callbacks,
      apiKey: ctx.apiKey,
      ...(through ? { baseUrl: through.baseUrl, customHeaders: through.headers } : {})
    })) as unknown as BaseLanguageModel;
  }

  supportsModality(model: ModelEntry | undefined, modelId: string, modality: Modality): boolean {
    if (modality === 'image') {
      return model?.vision ?? true;
    }

    return defaultSupportsModality(model, modelId, modality, this.meta.id);
  }

  getContextWindow(model: ModelEntry | undefined, modelId: string): number {
    if (model?.contextWindow && model.contextWindow > 0) {
      return model.contextWindow;
    }

    return /gemini/i.test(modelId) ? 1_000_000 : 128_000;
  }

  async getUsageLimits(): Promise<ProviderUsage | null> {
    return null;
  }
}
