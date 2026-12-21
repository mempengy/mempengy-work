import { randomBytes } from 'node:crypto'
import type { BaseLanguageModel } from '@langchain/core/language_models/base'
import { initChatModel } from 'langchain/chat_models/universal'
import type { Modality, ModelEntry, ProviderMeta, ProviderUsage, UsagePeriod, UsageWindow } from '../../../shared/ipc'
import { clampPercent, dedupeModels, defaultContextWindow, defaultSupportsModality, fetchJson, parseOpenAIModels, parseResetTime } from './helpers'
import type { ModelProvider, ProviderModelEntry, ProviderRequestContext } from './types'

/** OpenAI-compatible endpoints of OpenCode's hosted gateways. */
export const OPENCODE_URL = {
  opencode: 'https://opencode.ai/inference/openai/v1',
  'opencode-go': 'https://opencode.ai/inference/go/openai/v1'
} as const

const OPENCODE_GO_USAGE_URL = 'https://opencode.ai/inference/go/v1/usage'

/** The gateways reject requests without `x-opencode-session: ses_…` (12 hex + 14 base62, like OpenCode's own ids). */
export function sessionHeader(): Record<string, string> {
  const b62 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'
  return { 'x-opencode-session': 'ses_' + randomBytes(6).toString('hex') + Array.from(randomBytes(14), (x) => b62[x % 62]).join('') }
}

/**
 * Fetch wrapper for the OpenCode gateways. Some models (e.g. Claude) sit behind a translator that rejects the optional
 * `name` field LangChain puts on tool messages ("cannot preserve named conversation participants"). Tool results are
 * matched by tool_call_id, so dropping `name` loses nothing.
 */
export function createStripMessageNamesFetch(baseFetch: typeof fetch = fetch): typeof fetch {
  return (input, init) => {
    if (typeof init?.body === 'string') {
      try {
        const j = JSON.parse(init.body)
        if (Array.isArray(j.messages)) {
          for (const m of j.messages) delete m.name
          return baseFetch(input, { ...init, body: JSON.stringify(j) })
        }
      } catch {
        /* not JSON: send as is */
      }
    }
    return baseFetch(input, init)
  }
}

export const stripMessageNames: typeof fetch = createStripMessageNamesFetch(fetch)

interface OpenCodeWindowPayload {
  status?: string
  percent?: number
  usedPercent?: number
  used_percent?: number
  used?: number
  limit?: number
  remaining?: number
  reset_in_seconds?: number
  resetInSeconds?: number
  reset_at?: string | number
  resets_at?: string | number
  resetAt?: string | number
}

function parseOpenCodeUsage(json: any, now = Date.now()): UsageWindow[] {
  const root = json?.usage ?? json ?? {}
  const defs: { keys: string[]; id: string; label: string; period: UsagePeriod }[] = [
    { keys: ['rolling', 'five_hour', '5h'], id: 'rolling', label: '5-hour', period: '5h' },
    { keys: ['daily', 'day'], id: 'daily', label: 'Daily', period: 'daily' },
    { keys: ['weekly', 'week'], id: 'weekly', label: 'Weekly', period: 'weekly' },
    { keys: ['monthly', 'month'], id: 'monthly', label: 'Monthly', period: 'monthly' }
  ]
  const windows: UsageWindow[] = []
  for (const d of defs) {
    const raw: OpenCodeWindowPayload | undefined = d.keys.map((k) => root[k]).find((v) => v && typeof v === 'object')
    if (!raw) continue
    const used = typeof raw.used === 'number' && Number.isFinite(raw.used) ? raw.used : undefined
    const limit = typeof raw.limit === 'number' && Number.isFinite(raw.limit) && raw.limit > 0 ? raw.limit : undefined
    const remaining = typeof raw.remaining === 'number' && Number.isFinite(raw.remaining) ? Math.max(0, raw.remaining) : undefined
    const pctRaw = raw.percent ?? raw.usedPercent ?? raw.used_percent ?? (used !== undefined && limit ? (used / limit) * 100 : undefined)
    if (typeof pctRaw !== 'number' || !Number.isFinite(pctRaw)) continue

    const resetSecs = raw.reset_in_seconds ?? raw.resetInSeconds
    const resetsAt =
      typeof resetSecs === 'number' && Number.isFinite(resetSecs) && resetSecs > 0
        ? Math.round(now + resetSecs * 1000)
        : parseResetTime(raw.resets_at ?? raw.reset_at ?? raw.resetAt, now)

    windows.push({
      id: d.id,
      label: d.label,
      period: d.period,
      unit: limit !== undefined ? 'tokens' : 'percent',
      usedPercent: clampPercent(pctRaw),
      ...(used !== undefined ? { used } : {}),
      ...(limit !== undefined ? { limit } : {}),
      ...(remaining !== undefined ? { remaining } : {}),
      ...(resetsAt !== undefined ? { resetsAt } : {}),
      ...(typeof raw.status === 'string' && raw.status ? { status: raw.status } : {})
    })
  }
  return windows
}

export class OpenCodeProvider implements ModelProvider {
  readonly meta: ProviderMeta
  private readonly baseUrl: string
  private readonly usageUrl?: string

  constructor(variant: 'opencode-go' | 'opencode') {
    const isGo = variant === 'opencode-go'
    this.baseUrl = OPENCODE_URL[variant]
    this.usageUrl = isGo ? OPENCODE_GO_USAGE_URL : undefined
    this.meta = {
      id: variant,
      label: isGo ? 'OpenCode Go' : 'OpenCode Zen',
      mark: isGo ? 'Go' : 'Zn',
      auth: { kind: 'apiKey', hint: isGo ? 'OpenCode Go API key' : 'OpenCode Zen API key' },
      supportsToolResultImages: false,
      supportsUsageLimits: isGo
    }
  }

  async listModels(ctx: ProviderRequestContext): Promise<ProviderModelEntry[]> {
    const json = await fetchJson(`${this.baseUrl}/models`, { authorization: `Bearer ${ctx.apiKey}`, ...sessionHeader() }, ctx.fetch ?? fetch)
    return dedupeModels(parseOpenAIModels(json))
  }

  async createChatModel(modelId: string, variant: string, ctx: ProviderRequestContext): Promise<BaseLanguageModel> {
    if (!ctx.apiKey) throw new Error(`No API key saved for ${this.meta.id}. Add one in Settings.`)
    return (await initChatModel(modelId, {
      modelProvider: 'openai',
      callbacks: ctx.callbacks,
      apiKey: ctx.apiKey,
      configuration: {
        baseURL: this.baseUrl,
        defaultHeaders: sessionHeader(),
        fetch: createStripMessageNamesFetch(ctx.fetch ?? fetch)
      },
      ...(variant ? { reasoningEffort: variant } : {})
    })) as unknown as BaseLanguageModel
  }

  supportsModality(model: ModelEntry | undefined, modelId: string, modality: Modality): boolean {
    return defaultSupportsModality(model, modelId, modality, this.meta.id)
  }

  getContextWindow(model: ModelEntry | undefined, modelId: string): number {
    return defaultContextWindow(model, modelId, this.meta.id)
  }

  async getUsageLimits(ctx: ProviderRequestContext): Promise<ProviderUsage | null> {
    if (!this.usageUrl || !ctx.apiKey) return null
    try {
      const json = await fetchJson(this.usageUrl, { authorization: `Bearer ${ctx.apiKey}`, ...sessionHeader() }, ctx.fetch ?? fetch)
      const windows = parseOpenCodeUsage(json)
      return { providerId: this.meta.id, windows, source: 'api', updatedAt: Date.now() }
    } catch (err) {
      return {
        providerId: this.meta.id,
        windows: [],
        source: 'api',
        updatedAt: Date.now(),
        error: err instanceof Error ? err.message : String(err)
      }
    }
  }
}
