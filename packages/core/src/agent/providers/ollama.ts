import type { BaseLanguageModel } from '@langchain/core/language_models/base';
import { initChatModel } from 'langchain/chat_models/universal';
import type { Modality, ModelEntry, ProviderMeta, ProviderUsage } from '@mempengy/shared/ipc';
import { OLLAMA_LIMIT } from '../context';
import { dedupeModels, defaultSupportsModality, fetchJson } from './helpers';
import type { ModelProvider, ProviderModelEntry, ProviderRequestContext } from './types';
import { copy } from '@mempengy/themes/active';

const DEFAULT_OLLAMA_URL = 'http://127.0.0.1:11434';

export class OllamaProvider implements ModelProvider {
  readonly meta: ProviderMeta = {
    id: 'ollama',
    label: 'Ollama (local)',
    mark: 'Ol',
    auth: [{ kind: 'url', defaultUrl: DEFAULT_OLLAMA_URL, label: copy.system.providers.ollamaAddress }],
    isShareable: false,
    supportsToolResultImages: false,
    supportsUsageLimits: false
  };

  async listModels(ctx: ProviderRequestContext): Promise<ProviderModelEntry[]> {
    const fetchFn = ctx.fetch ?? fetch;
    const base = (ctx.baseUrl || DEFAULT_OLLAMA_URL).replace(/\/+$/, '');
    const tags = (await fetchJson(`${base}/api/tags`, {}, fetchFn)) as { models?: { name: string }[] };
    const entries = await Promise.all(
      (tags.models ?? []).map(async (model): Promise<ProviderModelEntry> => {
        try {
          const response = await fetchFn(`${base}/api/show`, {
            method: 'POST',
            body: JSON.stringify({ model: model.name }),
            signal: AbortSignal.timeout(5_000)
          });
          if (!response.ok) {
            return { id: model.name };
          }

          const details = (await response.json()) as { capabilities?: unknown; model_info?: Record<string, unknown> };
          const caps = Array.isArray(details.capabilities) ? details.capabilities.map(String) : undefined;
          const vision = caps ? caps.includes('vision') : undefined;
          const ctxKey = details.model_info ? Object.keys(details.model_info).find((key) => key.endsWith('.context_length')) : undefined;
          const ctxLen = ctxKey ? details.model_info?.[ctxKey] : undefined;

          return {
            id: model.name,
            ...(vision !== undefined ? { modalities: { input: vision ? ['text', 'image'] : ['text'] }, vision } : {}),
            ...(typeof ctxLen === 'number' && ctxLen > 0 ? { contextWindow: Math.round(ctxLen) } : {})
          };
        } catch {
          return { id: model.name };
        }
      })
    );

    return dedupeModels(entries);
  }

  async createChatModel(modelId: string, _variant: string, ctx: ProviderRequestContext): Promise<BaseLanguageModel> {
    const address = ctx.baseUrl || DEFAULT_OLLAMA_URL;
    const through = ctx.through?.(address);

    return (await initChatModel(modelId, {
      modelProvider: 'ollama',
      callbacks: ctx.callbacks,
      ...(through ? { baseUrl: through.baseUrl, headers: through.headers } : { baseUrl: address })
    })) as unknown as BaseLanguageModel;
  }

  supportsModality(model: ModelEntry | undefined, modelId: string, modality: Modality): boolean {
    return defaultSupportsModality(model, modelId, modality, this.meta.id);
  }

  getContextWindow(model: ModelEntry | undefined): number {
    if (model?.contextWindow && model.contextWindow > 0) {
      return model.contextWindow;
    }

    return OLLAMA_LIMIT;
  }

  async getUsageLimits(): Promise<ProviderUsage | null> {
    return null;
  }
}
