import type { BaseLanguageModel } from '@langchain/core/language_models/base';
import { initChatModel } from 'langchain/chat_models/universal';
import type { Modality, ModelEntry, ProviderMeta, ProviderUsage, UsageWindow } from '@mempengy/shared/ipc';
import { clampPercent, createHeaderCapturingFetch, dedupeModels, defaultSupportsModality, fetchJson, parseResetTime } from './helpers';
import type { ModelProvider, ProviderModelEntry, ProviderRequestContext } from './types';
import { copy } from '@mempengy/themes/active';

const NOT_CHAT = /embed|whisper|tts|dall-e|moderation|image|audio|realtime|transcribe|davinci|babbage/i;

export function parseOpenAIRateHeaders(headers: Headers, now = Date.now()): UsageWindow[] {
  const specs: { id: string; label: string; unit: 'tokens' | 'requests'; suffix: string }[] = [
    { id: 'tokens', label: copy.system.usage.tokensPerMinute, unit: 'tokens', suffix: 'tokens' },
    { id: 'requests', label: copy.system.usage.requestsPerMinute, unit: 'requests', suffix: 'requests' }
  ];
  const windows: UsageWindow[] = [];
  for (const spec of specs) {
    const limitRaw = headers.get(`x-ratelimit-limit-${spec.suffix}`);
    const remRaw = headers.get(`x-ratelimit-remaining-${spec.suffix}`);
    if (limitRaw == null || remRaw == null) {
      continue;
    }

    const limit = Number(limitRaw);
    const remaining = Number(remRaw);
    if (!Number.isFinite(limit) || limit <= 0 || !Number.isFinite(remaining)) {
      continue;
    }

    const used = Math.max(0, limit - remaining);
    const resetsAt = parseResetTime(headers.get(`x-ratelimit-reset-${spec.suffix}`), now);
    windows.push({
      id: spec.id,
      label: spec.label,
      period: 'minute',
      unit: spec.unit,
      usedPercent: clampPercent((used / limit) * 100),
      used,
      limit,
      remaining: Math.max(0, remaining),
      ...(resetsAt !== undefined ? { resetsAt } : {})
    });
  }

  return windows;
}

export class OpenAIProvider implements ModelProvider {
  readonly meta: ProviderMeta = {
    id: 'openai',
    label: 'OpenAI',
    mark: 'AI',
    auth: [{ kind: 'apiKey', hint: 'sk-…' }],
    isShareable: true,
    supportsToolResultImages: false,
    supportsUsageLimits: true
  };

  private lastUsage: ProviderUsage | null = null;
  private readonly isShared: boolean;

  /** `isShared`: one object serves every user, so it remembers nobody's limits; it only tells the caller. */
  constructor({ isShared = false }: { isShared?: boolean } = {}) {
    this.isShared = isShared;
  }

  private captureHeaders(headers: Headers, onUsage?: (usage: ProviderUsage) => void) {
    const windows = parseOpenAIRateHeaders(headers);
    if (!windows.length) {
      return;
    }

    const usage: ProviderUsage = { providerId: this.meta.id, windows, source: 'headers', updatedAt: Date.now() };
    if (!this.isShared) {
      this.lastUsage = usage;
    }

    onUsage?.(usage);
  }

  async listModels(ctx: ProviderRequestContext): Promise<ProviderModelEntry[]> {
    const tracked = createHeaderCapturingFetch(ctx.fetch ?? fetch, (headers) => this.captureHeaders(headers, ctx.onUsage));
    const json = await fetchJson('https://api.openai.com/v1/models', { authorization: `Bearer ${ctx.apiKey}` }, tracked);
    // oxlint-disable-next-line id-denylist -- `data` is a property name fixed by the API, schema or caller
    const entries: ProviderModelEntry[] = ((json as { data?: { id?: unknown }[] }).data ?? [])
      .map((model) => ({ id: String(model.id ?? '') }))
      .filter((e: ProviderModelEntry) => e.id && !NOT_CHAT.test(e.id));

    return dedupeModels(entries);
  }

  async createChatModel(modelId: string, variant: string, ctx: ProviderRequestContext): Promise<BaseLanguageModel> {
    if (!ctx.apiKey) {
      throw new Error(copy.system.providers.noKey(this.meta.id));
    }

    const tracked = createHeaderCapturingFetch(ctx.fetch ?? fetch, (headers) => this.captureHeaders(headers, ctx.onUsage));

    return (await initChatModel(modelId, {
      modelProvider: 'openai',
      callbacks: ctx.callbacks,
      apiKey: ctx.apiKey,
      configuration: { fetch: tracked },
      ...(variant ? { reasoningEffort: variant } : {})
    })) as unknown as BaseLanguageModel;
  }

  supportsModality(model: ModelEntry | undefined, modelId: string, modality: Modality): boolean {
    return defaultSupportsModality(model, modelId, modality, this.meta.id);
  }

  getContextWindow(model: ModelEntry | undefined, modelId: string): number {
    if (model?.contextWindow && model.contextWindow > 0) {
      return model.contextWindow;
    }

    if (/gpt-5|gpt-4\.1/i.test(modelId)) {
      return 400_000;
    }

    if (/(^|[^a-z])o[134]([^a-z]|$)/i.test(modelId)) {
      return 200_000;
    }

    return 128_000;
  }

  async getUsageLimits(): Promise<ProviderUsage | null> {
    return this.lastUsage ?? { providerId: this.meta.id, windows: [], source: 'headers', updatedAt: Date.now() };
  }

  clearCache() {
    this.lastUsage = null;
  }
}
