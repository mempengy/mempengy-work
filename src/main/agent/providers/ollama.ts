import type { BaseLanguageModel } from '@langchain/core/language_models/base';
import { initChatModel } from 'langchain/chat_models/universal';
import type { Modality, ModelEntry, ProviderMeta, ProviderUsage } from '../../../shared/ipc';
import { OLLAMA_LIMIT } from '../context';
import { dedupeModels, defaultSupportsModality, fetchJson } from './helpers';
import type { ModelProvider, ProviderModelEntry, ProviderRequestContext } from './types';
import { copy } from '../../../themes/active';

const DEFAULT_OLLAMA_URL = 'http://127.0.0.1:11434';

export class OllamaProvider implements ModelProvider {
  readonly meta: ProviderMeta = {
    id: 'ollama',
    label: 'Ollama (local)',
    mark: 'Ol',
    auth: [{ kind: 'url', defaultUrl: DEFAULT_OLLAMA_URL, label: copy.system.providers.ollamaAddress }],
    supportsToolResultImages: false,
    supportsUsageLimits: false
  };

  async listModels(ctx: ProviderRequestContext): Promise<ProviderModelEntry[]> {
    const f = ctx.fetch ?? fetch;
    const base = (ctx.baseUrl || DEFAULT_OLLAMA_URL).replace(/\/+$/, '');
    const tags = (await fetchJson(`${base}/api/tags`, {}, f)) as { models?: { name: string }[] };
    const entries = await Promise.all(
      (tags.models ?? []).map(async (m): Promise<ProviderModelEntry> => {
        try {
          const r = await f(`${base}/api/show`, { method: 'POST', body: JSON.stringify({ model: m.name }), signal: AbortSignal.timeout(5_000) });
          if (!r.ok) {
            return { id: m.name };
          }

          const info = (await r.json()) as { capabilities?: unknown; model_info?: Record<string, unknown> };
          const caps = Array.isArray(info.capabilities) ? info.capabilities.map(String) : undefined;
          const vision = caps ? caps.includes('vision') : undefined;
          const ctxKey = info.model_info ? Object.keys(info.model_info).find((k) => k.endsWith('.context_length')) : undefined;
          const ctxLen = ctxKey ? info.model_info?.[ctxKey] : undefined;

          return {
            id: m.name,
            ...(vision !== undefined ? { modalities: { input: vision ? ['text', 'image'] : ['text'] }, vision } : {}),
            ...(typeof ctxLen === 'number' && ctxLen > 0 ? { contextWindow: Math.round(ctxLen) } : {})
          };
        } catch {
          return { id: m.name };
        }
      })
    );

    return dedupeModels(entries);
  }

  async createChatModel(modelId: string, _variant: string, ctx: ProviderRequestContext): Promise<BaseLanguageModel> {
    return (await initChatModel(modelId, {
      modelProvider: 'ollama',
      callbacks: ctx.callbacks,
      baseUrl: ctx.baseUrl || DEFAULT_OLLAMA_URL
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
