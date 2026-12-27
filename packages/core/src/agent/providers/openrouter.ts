import type { BaseLanguageModel } from '@langchain/core/language_models/base';
import { initChatModel } from 'langchain/chat_models/universal';
import type { Modality, ModelEntry, ProviderMeta, ProviderUsage, UsageWindow } from '@mempengy/shared/ipc';
import type { PkceFlowConfig } from './auth/pkce';
import {
  clampPercent,
  dedupeModels,
  defaultContextWindow,
  defaultSupportsModality,
  fetchJson,
  parseContextWindow,
  parseModelName,
  parseModelModalities
} from './helpers';
import type { ModelProvider, ProviderModelEntry, ProviderRequestContext } from './types';
import { copy } from '@mempengy/themes/active';

const OPENROUTER_BASE = 'https://openrouter.ai/api/v1';
const OPENROUTER_AUTH_URL = 'https://openrouter.ai/auth';

/**
 * OpenRouter OAuth PKCE configuration: opens `https://openrouter.ai/auth` with an S256 challenge,
 * receives `?code=...` on a loopback callback, and exchanges it at `/api/v1/auth/keys`.
 */
export function createOpenRouterPkceFlow(): PkceFlowConfig {
  return {
    authorizeUrl: OPENROUTER_AUTH_URL,
    tokenUrl: `${OPENROUTER_BASE}/auth/keys`,
    callbackParam: 'callback_url',
    useState: false,
    encoding: 'json'
  };
}

/** How much of the key's credit limit is gone, when it has one. */
function keyLimitWindows(payload: Record<string, unknown>, limit: number | undefined): UsageWindow[] {
  if (limit === undefined) {
    return [];
  }

  const remaining = typeof payload.limit_remaining === 'number' ? Math.max(0, payload.limit_remaining) : undefined;
  const spent = remaining !== undefined ? Math.max(0, limit - remaining) : undefined;
  const used = (typeof payload.usage === 'number' ? payload.usage : spent) ?? 0;

  return [
    {
      id: 'credits',
      label: copy.system.usage.keyLimit,
      period: 'total',
      unit: 'credits',
      usedPercent: clampPercent((used / limit) * 100),
      used,
      limit,
      remaining: remaining ?? Math.max(0, limit - used)
    }
  ];
}

function spendWindows(payload: Record<string, unknown>, limit: number | undefined): UsageWindow[] {
  const periods: { key: string; id: string; label: string; period: 'daily' | 'weekly' | 'monthly' }[] = [
    { key: 'usage_daily', id: 'daily', label: copy.system.usage.dailySpend, period: 'daily' },
    { key: 'usage_weekly', id: 'weekly', label: copy.system.usage.weeklySpend, period: 'weekly' },
    { key: 'usage_monthly', id: 'monthly', label: copy.system.usage.monthlySpend, period: 'monthly' }
  ];

  return periods.flatMap((period): UsageWindow[] => {
    const value = payload[period.key];
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      return [];
    }

    return [
      {
        id: period.id,
        label: period.label,
        period: period.period,
        unit: 'credits',
        usedPercent: limit ? clampPercent((value / limit) * 100) : 0,
        used: value,
        ...(limit ? { limit } : {})
      }
    ];
  });
}

export class OpenRouterProvider implements ModelProvider {
  readonly pkceFlow: PkceFlowConfig;
  readonly meta: ProviderMeta = {
    id: 'openrouter',
    label: 'OpenRouter',
    mark: 'OR',
    auth: [
      { kind: 'pkce', label: copy.system.providers.signInOpenrouter },
      { kind: 'apiKey', hint: 'sk-or-…' }
    ],
    isShareable: true,
    supportsToolResultImages: false,
    supportsUsageLimits: true
  };

  constructor(pkceFlow?: PkceFlowConfig) {
    this.pkceFlow = pkceFlow ?? createOpenRouterPkceFlow();
  }

  async listModels(ctx: ProviderRequestContext): Promise<ProviderModelEntry[]> {
    const json = await fetchJson(`${OPENROUTER_BASE}/models`, { authorization: `Bearer ${ctx.apiKey}` }, ctx.fetch ?? fetch);
    const { data: models } = json as {
      // oxlint-disable-next-line id-denylist -- `data` is a property name fixed by the API, schema or caller
      data?: (NonNullable<Parameters<typeof parseContextWindow>[0]> & Parameters<typeof parseModelModalities>[0] & { id?: unknown })[];
    };
    const entries: ProviderModelEntry[] = (models ?? []).map((model) => {
      const { modalities, vision } = parseModelModalities(model);
      const contextWindow = parseContextWindow(model);
      const name = parseModelName(model);

      return {
        id: String(model.id ?? ''),
        ...(name ? { name } : {}),
        ...(modalities ? { modalities } : {}),
        ...(vision !== undefined ? { vision } : {}),
        ...(contextWindow !== undefined ? { contextWindow } : {})
      };
    });

    return dedupeModels(entries);
  }

  async createChatModel(modelId: string, variant: string, ctx: ProviderRequestContext): Promise<BaseLanguageModel> {
    if (!ctx.apiKey) {
      throw new Error(copy.system.providers.noKey(this.meta.id));
    }

    return (await initChatModel(modelId, {
      modelProvider: 'openai',
      callbacks: ctx.callbacks,
      apiKey: ctx.apiKey,
      configuration: { baseURL: OPENROUTER_BASE, ...(ctx.fetch ? { fetch: ctx.fetch } : {}) },
      ...(variant ? { reasoningEffort: variant } : {})
    })) as unknown as BaseLanguageModel;
  }

  supportsModality(model: ModelEntry | undefined, modelId: string, modality: Modality): boolean {
    return defaultSupportsModality(model, modelId, modality, this.meta.id);
  }

  getContextWindow(model: ModelEntry | undefined, modelId: string): number {
    return defaultContextWindow(model, modelId, this.meta.id);
  }

  async getUsageLimits(ctx: ProviderRequestContext): Promise<ProviderUsage | null> {
    if (!ctx.apiKey) {
      return null;
    }

    try {
      const json = await fetchJson(`${OPENROUTER_BASE}/key`, { authorization: `Bearer ${ctx.apiKey}` }, ctx.fetch ?? fetch);
      // oxlint-disable-next-line id-denylist -- `data` is a property name fixed by the API, schema or caller
      const payload = ((json as { data?: unknown } | null)?.data ?? json ?? {}) as Record<string, unknown>;
      const limit = typeof payload.limit === 'number' && payload.limit > 0 ? payload.limit : undefined;
      const windows = [...keyLimitWindows(payload, limit), ...spendWindows(payload, limit)];

      return { providerId: this.meta.id, windows, source: 'api', updatedAt: Date.now() };
    } catch (err) {
      return {
        providerId: this.meta.id,
        windows: [],
        source: 'api',
        updatedAt: Date.now(),
        error: err instanceof Error ? err.message : String(err)
      };
    }
  }
}
