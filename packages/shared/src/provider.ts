export type Modality = 'text' | 'image' | 'audio' | 'video' | 'pdf';

export interface ModelModalities {
  input: Modality[];
  output?: Modality[];
}

export type ProviderAuthMethod =
  | { kind: 'apiKey'; hint: string }
  | { kind: 'url'; defaultUrl: string; label?: string }
  | { kind: 'deviceCode'; label?: string; supportsRefresh?: boolean }
  | { kind: 'pkce'; label?: string };

export type ProviderAuth = ProviderAuthMethod;

/** Public (secret-free) connection state for one provider, safe to send to the renderer. */
export interface ProviderAuthStatus {
  connected: boolean;
  method?: 'apiKey' | 'oauth' | 'url';
  account?: string;
  needsReauth?: boolean;
}

/** Live state of an interactive provider sign-in flow (OAuth device-code or PKCE). */
export type ProviderAuthState =
  | { providerId: string; status: 'idle' }
  | {
      providerId: string;
      status: 'pending';
      /** Present for RFC 8628 device-code flows; omitted for browser PKCE redirect flows. */
      userCode?: string;
      verificationUri: string;
      verificationUriComplete?: string;
      expiresAt: number;
    }
  | { providerId: string; status: 'authorized' }
  | { providerId: string; status: 'error'; message: string };

/** Static metadata supplied by a ModelProvider implementation; drives Settings UI and runtime capabilities. */
export interface ProviderMeta {
  id: string;
  label: string;
  /** A model configured by a server administrator. */
  source?: 'server' | 'byok';
  /** Short 2-character badge shown on provider cards in Settings. */
  mark: string;
  /** Supported auth methods in display order; the first element is the default shown in the UI. */
  auth: [ProviderAuthMethod, ...ProviderAuthMethod[]];
  /** Whether the provider accepts images directly inside tool result messages. */
  supportsToolResultImages: boolean;
  /** Whether a key for this provider can be shared with a connected cloud, so it can run models there. */
  isShareable: boolean;
  /** Whether this provider exposes usage / rate-limit windows. */
  supportsUsageLimits: boolean;
  /** Where the user manages their usage with this provider. The usage popover links to it. Must be https. */
  usageUrl?: string;
}

export type UsagePeriod = 'minute' | 'hour' | '5h' | 'daily' | 'weekly' | 'monthly' | 'total' | 'custom';
export type UsageUnit = 'tokens' | 'credits' | 'requests' | 'percent';

/** One quota or rate-limit window reported by a provider (e.g. 5-hour rolling, daily, weekly, monthly, TPM). */
export interface UsageWindow {
  /** Stable identifier within the provider (e.g. 'rolling', 'daily', 'weekly', 'monthly', 'tpm', 'credits'). */
  id: string;
  /** Human-readable label supplied by the provider (e.g. '5-hour', 'Daily', 'Weekly', 'Monthly'). */
  label: string;
  period: UsagePeriod;
  unit: UsageUnit;
  /** Consumed percentage (0–100). */
  usedPercent: number;
  /** Raw consumed amount when reported by the provider. */
  used?: number;
  /** Raw limit/cap when reported by the provider. */
  limit?: number;
  /** Raw remaining amount when reported by the provider. */
  remaining?: number;
  /** Epoch ms when this window resets, if known. */
  resetsAt?: number;
  /** Optional provider-reported status (e.g. 'ok', 'rate_limited', 'exceeded'). */
  status?: string;
}

/** Usage limit snapshot for one provider. */
export interface ProviderUsage {
  providerId: string;
  /** Ordered list of windows reported by the provider (empty if supported but no data yet). */
  windows: UsageWindow[];
  /** Whether this snapshot came from an active API endpoint, passive response headers, or nowhere: the provider cannot report usage. */
  source: 'api' | 'headers' | 'none';
  /** Epoch ms when this snapshot was last updated. */
  updatedAt: number;
  /** Non-fatal error when fetching usage failed. */
  error?: string;
  /** Said in place of the empty-list text, for a provider that has no numbers to give. */
  note?: string;
}
