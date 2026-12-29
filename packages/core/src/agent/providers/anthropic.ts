import type { BaseLanguageModel } from '@langchain/core/language_models/base';
import { initChatModel } from 'langchain/chat_models/universal';
import type { Modality, ModelEntry, ProviderMeta, ProviderUsage, UsageWindow } from '@mempengy/shared/ipc';
import {
  clampPercent,
  createHeaderCapturingFetch,
  dedupeModels,
  defaultSupportsModality,
  fetchJson,
  parseContextWindow,
  parseModelName,
  parseResetTime
} from './helpers';
import type { ModelProvider, ProviderModelEntry, ProviderRequestContext } from './types';
import { copy } from '@mempengy/themes/active';

function parseAnthropicRateHeaders(headers: Headers, now = Date.now()): UsageWindow[] {
  const specs: { id: string; label: string; unit: 'tokens' | 'requests'; prefix: string }[] = [
    { id: 'tokens', label: copy.system.usage.tokensPerMinute, unit: 'tokens', prefix: 'anthropic-ratelimit-tokens' },
    { id: 'input-tokens', label: copy.system.usage.inputPerMinute, unit: 'tokens', prefix: 'anthropic-ratelimit-input-tokens' },
    { id: 'output-tokens', label: copy.system.usage.outputPerMinute, unit: 'tokens', prefix: 'anthropic-ratelimit-output-tokens' },
    { id: 'requests', label: copy.system.usage.requestsPerMinute, unit: 'requests', prefix: 'anthropic-ratelimit-requests' }
  ];
  const windows: UsageWindow[] = [];
  for (const spec of specs) {
    const limitRaw = headers.get(`${spec.prefix}-limit`);
    const remRaw = headers.get(`${spec.prefix}-remaining`);
    if (limitRaw == null || remRaw == null) {
      continue;
    }

    const limit = Number(limitRaw);
    const remaining = Number(remRaw);
    if (!Number.isFinite(limit) || limit <= 0 || !Number.isFinite(remaining)) {
      continue;
    }

    const used = Math.max(0, limit - remaining);
    const resetsAt = parseResetTime(headers.get(`${spec.prefix}-reset`), now);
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

/**
 * LangChain caps output by a table of model names and falls back to 4,096 tokens for one it does not know, which cuts off large
 * file writes. Haiku 5.x is not in it, so it gets what the table gives the other 5.x models.
 */
const outputCap = (modelId: string): number | undefined => (modelId.startsWith('claude-haiku-5') ? 16_384 : undefined);

/** The beta that lets a request say what to do with reasoning that follows history which has changed since. */
export const THINKING_BINDING_BETA = 'thinking-binding-controls-2026-08-01';

/**
 * Models that refuse a request whose reasoning follows history that changed since it was written, and on which thinking is always on, so
 * saying `adaptive` changes nothing else. On older models saying it would turn thinking on where it is off.
 */
const checksReasoningHistory = (modelId: string): boolean =>
  /^claude-(opus|sonnet)-5-([5-9]|[1-9]\d)\b/.test(modelId) || /^claude-(fable|mythos)-5-[1-9]\d*\b/.test(modelId);

/**
 * A safety net for those models. The harness leaves out reasoning that no longer follows what is sent (see `stale-reasoning.ts`); should it
 * miss one, the API drops that reasoning instead of refusing the request, and the chat goes on.
 */
const reasoningHistoryOptions = (modelId: string) =>
  checksReasoningHistory(modelId)
    ? { thinking: { type: 'adaptive', block_binding: { prefix_mismatch_behavior: 'drop_block' } }, betas: [THINKING_BINDING_BETA] }
    : {};

export class AnthropicProvider implements ModelProvider {
  readonly meta: ProviderMeta = {
    id: 'anthropic',
    label: 'Anthropic',
    mark: 'An',
    auth: [{ kind: 'apiKey', hint: 'sk-ant-…' }],
    isShareable: true,
    supportsToolResultImages: true,
    supportsUsageLimits: true
  };

  private lastUsage: ProviderUsage | null = null;
  private readonly isShared: boolean;

  /** `isShared`: one object serves every user, so it remembers nobody's limits; it only tells the caller. */
  constructor({ isShared = false }: { isShared?: boolean } = {}) {
    this.isShared = isShared;
  }

  private captureHeaders(headers: Headers, onUsage?: (usage: ProviderUsage) => void) {
    const windows = parseAnthropicRateHeaders(headers);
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
    const base = ctx.fetch ?? fetch;
    const tracked = createHeaderCapturingFetch(base, (headers) => this.captureHeaders(headers, ctx.onUsage));
    const json = await fetchJson('https://api.anthropic.com/v1/models?limit=100', { 'x-api-key': ctx.apiKey!, 'anthropic-version': '2023-06-01' }, tracked);
    // oxlint-disable-next-line id-denylist -- `data` is a property name fixed by the API, schema or caller
    const { data: listed } = json as { data?: (NonNullable<Parameters<typeof parseContextWindow>[0]> & { id?: unknown })[] };
    const entries: ProviderModelEntry[] = (listed ?? []).map((model) => {
      const contextWindow = parseContextWindow(model);
      const name = parseModelName(model);

      return {
        id: String(model.id ?? ''),
        ...(name ? { name } : {}),
        modalities: { input: ['text', 'image', 'pdf'], output: ['text'] },
        vision: true,
        ...(contextWindow !== undefined ? { contextWindow } : {})
      };
    });

    return dedupeModels(entries);
  }

  async createChatModel(modelId: string, _variant: string, ctx: ProviderRequestContext): Promise<BaseLanguageModel> {
    if (!ctx.apiKey) {
      throw new Error(copy.system.providers.noKey(this.meta.id));
    }

    const tracked = createHeaderCapturingFetch(ctx.fetch ?? fetch, (headers) => this.captureHeaders(headers, ctx.onUsage));
    const maxTokens = outputCap(modelId);

    return (await initChatModel(modelId, {
      modelProvider: 'anthropic',
      callbacks: ctx.callbacks,
      ...(maxTokens ? { maxTokens } : {}),
      ...reasoningHistoryOptions(modelId),
      apiKey: ctx.apiKey,
      clientOptions: { fetch: tracked }
    })) as unknown as BaseLanguageModel;
  }

  supportsModality(model: ModelEntry | undefined, modelId: string, modality: Modality): boolean {
    if (modality === 'image') {
      return model?.vision ?? true;
    }

    return defaultSupportsModality(model, modelId, modality, this.meta.id);
  }

  getContextWindow(model: ModelEntry | undefined): number {
    if (model?.contextWindow && model.contextWindow > 0) {
      return model.contextWindow;
    }

    return 200_000;
  }

  async getUsageLimits(): Promise<ProviderUsage | null> {
    return this.lastUsage ?? { providerId: this.meta.id, windows: [], source: 'headers', updatedAt: Date.now() };
  }

  clearCache() {
    this.lastUsage = null;
  }
}
