import { createHash, randomBytes } from 'node:crypto';
import type { BaseLanguageModel } from '@langchain/core/language_models/base';
import { initChatModel } from 'langchain/chat_models/universal';
import type { Modality, ModelEntry, ProviderMeta, ProviderUsage, UsagePeriod, UsageWindow } from '../../../shared/ipc';
import { DeviceAuthError, isSafeAuthUrl, type DeviceCodeFlowConfig } from './auth/device-code';
import { clampPercent, dedupeModels, defaultContextWindow, defaultSupportsModality, fetchJson, parseOpenAIModels, parseResetTime } from './helpers';
import type { ModelProvider, ProviderModelEntry, ProviderRequestContext } from './types';
import { copy } from '../../../themes/active';
import { getCurrentThreadId } from './thread-context';

/** OpenAI-compatible endpoints of OpenCode's hosted gateways. */
export const OPENCODE_URL = {
  opencode: 'https://opencode.ai/inference/openai/v1',
  'opencode-go': 'https://opencode.ai/inference/go/openai/v1'
} as const;

const OPENCODE_GO_USAGE_URL = 'https://opencode.ai/inference/go/v1/usage';
const OPENCODE_CONSOLE_SERVER = 'https://opencode.ai/console';
const OPENCODE_CONSOLE_ALIAS_HOST = 'console.opencode.ai';
const OPENCODE_OAUTH_CLIENT_ID = 'opencode-cli';

/**
 * Resolve OpenCode Console's verification URL against the Console base.
 * The live API returns an origin-absolute `/console/device?...` path, and `console.opencode.ai`
 * 302-prefixes `/console`, so naive concatenation doubles `/console`.
 */
export function resolveOpenCodeVerificationUrl(server: string, verification: string): string {
  const base = `${server.replace(/\/+$/, '')}/`;
  let url: URL;
  try {
    url = new URL(verification, base);
  } catch {
    throw new DeviceAuthError(copy.system.auth.badVerification);
  }

  if (url.hostname === OPENCODE_CONSOLE_ALIAS_HOST) {
    url.hostname = 'opencode.ai';
    if (url.pathname !== '/console' && !url.pathname.startsWith('/console/')) {
      url.pathname = `/console${url.pathname.startsWith('/') ? url.pathname : `/${url.pathname}`}`;
    }
  }

  if (!isSafeAuthUrl(url.href)) {
    throw new DeviceAuthError(copy.system.auth.unsafeConsoleUrl);
  }

  return url.href;
}

/**
 * OAuth 2.0 Device Authorization Grant (RFC 8628) configuration for OpenCode Console.
 * Uses the same endpoints, JSON encoding, and `opencode-cli` client id as `pi-provider-opencode-console`.
 * Overrideable via OPENCODE_CONSOLE_SERVER / OPENCODE_OAUTH_DEVICE_URL / OPENCODE_OAUTH_TOKEN_URL / OPENCODE_OAUTH_CLIENT_ID.
 */
export function createOpenCodeDeviceFlow(_variant: 'opencode-go' | 'opencode'): DeviceCodeFlowConfig {
  const server = (process.env.OPENCODE_CONSOLE_SERVER || OPENCODE_CONSOLE_SERVER).replace(/\/+$/, '');

  return {
    deviceAuthorizationUrl: process.env.OPENCODE_OAUTH_DEVICE_URL || `${server}/auth/device/code`,
    tokenUrl: process.env.OPENCODE_OAUTH_TOKEN_URL || `${server}/auth/device/token`,
    clientId: process.env.OPENCODE_OAUTH_CLIENT_ID || OPENCODE_OAUTH_CLIENT_ID,
    encoding: 'json',
    extraDeviceParams: { supports_org_scope: true },
    parseDeviceResponse: (json, now = Date.now()) => {
      const data = (json && typeof json === 'object' ? json : {}) as Record<string, unknown>;
      const deviceCode = typeof data.device_code === 'string' ? data.device_code : '';
      const userCode = typeof data.user_code === 'string' ? data.user_code : '';
      const rawComplete = typeof data.verification_uri_complete === 'string' ? data.verification_uri_complete : '';
      const rawUri = typeof data.verification_uri === 'string' ? data.verification_uri : '';
      if (!deviceCode || !userCode || (!rawComplete && !rawUri)) {
        throw new DeviceAuthError(copy.system.auth.incompleteConsole);
      }

      const verificationUriComplete = rawComplete ? resolveOpenCodeVerificationUrl(server, rawComplete) : undefined;
      const verificationUri = rawUri
        ? resolveOpenCodeVerificationUrl(server, rawUri)
        : (() => {
            const u = new URL(verificationUriComplete!);

            return `${u.origin}${u.pathname}`;
          })();
      const expiresIn = typeof data.expires_in === 'number' && Number.isFinite(data.expires_in) && data.expires_in > 0 ? data.expires_in : 600;
      const interval = Math.max(1, typeof data.interval === 'number' && Number.isFinite(data.interval) && data.interval > 0 ? data.interval : 5);

      return {
        deviceCode,
        userCode,
        verificationUri,
        ...(verificationUriComplete ? { verificationUriComplete } : {}),
        expiresAt: Math.round(now + expiresIn * 1000),
        intervalMs: Math.round(interval * 1000)
      };
    },
    resolveAccount: async (accessToken, fetchFn, signal) => {
      const res = await fetchFn(`${server}/api/user`, {
        headers: { accept: 'application/json', authorization: `Bearer ${accessToken}` },
        signal
      });
      if (!res.ok) {
        return undefined;
      }

      const user = (await res.json()) as { email?: unknown };

      return typeof user.email === 'string' && user.email ? user.email : undefined;
    }
  };
}

/**
 * The gateways reject requests without `x-opencode-session: ses_…` (12 hex + 14 base62, like OpenCode's own ids).
 * A thread always gets the same id, derived from its own so nothing has to be stored; without a thread the id is random.
 */
export function sessionHeader(threadId?: string): Record<string, string> {
  const b62 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  const bytes = threadId ? createHash('sha256').update(threadId).digest() : randomBytes(20);
  const suffix = Array.from(bytes.subarray(6, 20), (byte) => b62[byte % 62]).join('');

  return { 'x-opencode-session': `ses_${bytes.subarray(0, 6).toString('hex')}${suffix}` };
}

/** Fetch wrapper that gives each request the session id of the thread it is made for. */
function createThreadSessionFetch(baseFetch: typeof fetch): typeof fetch {
  return (input, init) => {
    const threadId = getCurrentThreadId();
    if (!threadId) {
      return baseFetch(input, init);
    }

    const headers = new Headers(init?.headers);
    for (const [name, value] of Object.entries(sessionHeader(threadId))) {
      headers.set(name, value);
    }

    return baseFetch(input, { ...init, headers });
  };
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
        const j = JSON.parse(init.body);
        if (Array.isArray(j.messages)) {
          for (const m of j.messages) {
            delete m.name;
          }

          return baseFetch(input, { ...init, body: JSON.stringify(j) });
        }
      } catch {
        /* not JSON: send as is */
      }
    }

    return baseFetch(input, init);
  };
}

export const stripMessageNames: typeof fetch = createStripMessageNamesFetch(fetch);

interface OpenCodeWindowPayload {
  status?: string;
  percent?: number;
  usedPercent?: number;
  used_percent?: number;
  used?: number;
  limit?: number;
  remaining?: number;
  reset_in_seconds?: number;
  resetInSeconds?: number;
  reset_at?: string | number;
  resets_at?: string | number;
  resetAt?: string | number;
}

function parseOpenCodeUsage(json: unknown, now = Date.now()): UsageWindow[] {
  const root = ((json as { usage?: unknown } | null)?.usage ?? json ?? {}) as Record<string, OpenCodeWindowPayload | undefined>;
  const defs: { keys: string[]; id: string; label: string; period: UsagePeriod }[] = [
    { keys: ['rolling', 'five_hour', '5h'], id: 'rolling', label: '5-hour', period: '5h' },
    { keys: ['daily', 'day'], id: 'daily', label: copy.system.usage.daily, period: 'daily' },
    { keys: ['weekly', 'week'], id: 'weekly', label: copy.system.usage.weekly, period: 'weekly' },
    { keys: ['monthly', 'month'], id: 'monthly', label: copy.system.usage.monthly, period: 'monthly' }
  ];
  const windows: UsageWindow[] = [];
  for (const d of defs) {
    const raw: OpenCodeWindowPayload | undefined = d.keys.map((k) => root[k]).find((v) => v && typeof v === 'object');
    if (!raw) {
      continue;
    }

    const used = typeof raw.used === 'number' && Number.isFinite(raw.used) ? raw.used : undefined;
    const limit = typeof raw.limit === 'number' && Number.isFinite(raw.limit) && raw.limit > 0 ? raw.limit : undefined;
    const remaining = typeof raw.remaining === 'number' && Number.isFinite(raw.remaining) ? Math.max(0, raw.remaining) : undefined;
    const pctRaw = raw.percent ?? raw.usedPercent ?? raw.used_percent ?? (used !== undefined && limit ? (used / limit) * 100 : undefined);
    if (typeof pctRaw !== 'number' || !Number.isFinite(pctRaw)) {
      continue;
    }

    const resetSecs = raw.reset_in_seconds ?? raw.resetInSeconds;
    const resetsAt =
      typeof resetSecs === 'number' && Number.isFinite(resetSecs) && resetSecs > 0
        ? Math.round(now + resetSecs * 1000)
        : parseResetTime(raw.resets_at ?? raw.reset_at ?? raw.resetAt, now);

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
    });
  }

  return windows;
}

export class OpenCodeProvider implements ModelProvider {
  readonly meta: ProviderMeta;
  readonly deviceCodeFlow: DeviceCodeFlowConfig;
  private readonly baseUrl: string;
  private readonly usageUrl?: string;

  constructor(variant: 'opencode-go' | 'opencode', deviceCodeFlow?: DeviceCodeFlowConfig) {
    const isGo = variant === 'opencode-go';
    this.baseUrl = OPENCODE_URL[variant];
    this.usageUrl = isGo ? OPENCODE_GO_USAGE_URL : undefined;
    this.deviceCodeFlow = deviceCodeFlow ?? createOpenCodeDeviceFlow(variant);
    this.meta = {
      id: variant,
      label: isGo ? 'OpenCode Go' : 'OpenCode Zen',
      mark: isGo ? 'Go' : 'Zn',
      auth: [
        { kind: 'deviceCode', label: copy.system.providers.signInOpencode, supportsRefresh: true },
        { kind: 'apiKey', hint: isGo ? copy.system.providers.opencodeGoKey : copy.system.providers.opencodeZenKey }
      ],
      supportsToolResultImages: false,
      supportsUsageLimits: isGo
    };
  }

  async listModels(ctx: ProviderRequestContext): Promise<ProviderModelEntry[]> {
    const json = await fetchJson(`${this.baseUrl}/models`, { authorization: `Bearer ${ctx.apiKey}`, ...sessionHeader() }, ctx.fetch ?? fetch);

    return dedupeModels(parseOpenAIModels(json));
  }

  async createChatModel(modelId: string, variant: string, ctx: ProviderRequestContext): Promise<BaseLanguageModel> {
    if (!ctx.apiKey) {
      throw new Error(copy.system.providers.notConnected(this.meta.label));
    }

    return (await initChatModel(modelId, {
      modelProvider: 'openai',
      callbacks: ctx.callbacks,
      apiKey: ctx.apiKey,
      configuration: {
        baseURL: this.baseUrl,
        defaultHeaders: sessionHeader(),
        fetch: createThreadSessionFetch(createStripMessageNamesFetch(ctx.fetch ?? fetch))
      },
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
    if (!this.usageUrl || !ctx.apiKey) {
      return null;
    }

    try {
      const json = await fetchJson(this.usageUrl, { authorization: `Bearer ${ctx.apiKey}`, ...sessionHeader() }, ctx.fetch ?? fetch);
      const windows = parseOpenCodeUsage(json);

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
