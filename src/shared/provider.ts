export type Modality = 'text' | 'image' | 'audio' | 'video' | 'pdf'

export interface ModelModalities {
  input: Modality[]
  output?: Modality[]
}

export type ProviderAuth =
  | { kind: 'apiKey'; hint: string }
  | { kind: 'url'; defaultUrl: string; label?: string }

/** Static metadata supplied by a ModelProvider implementation; drives Settings UI and runtime capabilities. */
export interface ProviderMeta {
  id: string
  label: string
  /** Short 2-character badge shown on provider cards in Settings. */
  mark: string
  /** How the user connects this provider (API key or local server URL). */
  auth: ProviderAuth
  /** Whether the provider accepts images directly inside tool result messages. */
  supportsToolResultImages: boolean
  /** Whether this provider exposes usage / rate-limit windows. */
  supportsUsageLimits: boolean
  /** Default context window in tokens when a model does not report one. */
  defaultContextLimit?: number
}

export type UsagePeriod = 'minute' | 'hour' | '5h' | 'daily' | 'weekly' | 'monthly' | 'total' | 'custom'
export type UsageUnit = 'tokens' | 'credits' | 'requests' | 'percent'

/** One quota or rate-limit window reported by a provider (e.g. 5-hour rolling, daily, weekly, monthly, TPM). */
export interface UsageWindow {
  /** Stable identifier within the provider (e.g. 'rolling', 'daily', 'weekly', 'monthly', 'tpm', 'credits'). */
  id: string
  /** Human-readable label supplied by the provider (e.g. '5-hour', 'Daily', 'Weekly', 'Monthly'). */
  label: string
  period: UsagePeriod
  unit: UsageUnit
  /** Consumed percentage (0–100). */
  usedPercent: number
  /** Raw consumed amount when reported by the provider. */
  used?: number
  /** Raw limit/cap when reported by the provider. */
  limit?: number
  /** Raw remaining amount when reported by the provider. */
  remaining?: number
  /** Epoch ms when this window resets, if known. */
  resetsAt?: number
  /** Optional provider-reported status (e.g. 'ok', 'rate_limited', 'exceeded'). */
  status?: string
}

/** Usage limit snapshot for one provider. */
export interface ProviderUsage {
  providerId: string
  /** Ordered list of windows reported by the provider (empty if supported but no data yet). */
  windows: UsageWindow[]
  /** Whether this snapshot came from an active API endpoint or passive response headers. */
  source: 'api' | 'headers'
  /** Epoch ms when this snapshot was last updated. */
  updatedAt: number
  /** Non-fatal error when fetching usage failed. */
  error?: string
}
