import { createHash, randomBytes } from 'node:crypto';
import type { BaseLanguageModel } from '@langchain/core/language_models/base';
import { initChatModel } from 'langchain/chat_models/universal';
import type { Modality, ModelEntry, ProviderMeta, ProviderUsage, UsagePeriod, UsageWindow } from '@mempengy/shared/ipc';
import { asRecord, DeviceAuthError, isSafeAuthUrl, readPositive, readText, type DeviceCodeFlowConfig } from './auth/device-code';
import { clampPercent, dedupeModels, defaultContextWindow, defaultSupportsModality, fetchJson, parseOpenAIModels, parseResetTime } from './helpers';
import type { ModelProvider, ProviderModelEntry, ProviderRequestContext } from './types';
import { copy } from '@mempengy/themes/active';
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
const originAndPath = (address: string) => {
  const url = new URL(address);

  return `${url.origin}${url.pathname}`;
};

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
      const body = asRecord(json);
      const deviceCode = readText(body.device_code);
      const userCode = readText(body.user_code);
      const rawComplete = readText(body.verification_uri_complete);
      const rawUri = readText(body.verification_uri);
      if (!deviceCode || !userCode || (!rawComplete && !rawUri)) {
        throw new DeviceAuthError(copy.system.auth.incompleteConsole);
      }

      const verificationUriComplete = rawComplete ? resolveOpenCodeVerificationUrl(server, rawComplete) : undefined;
      const verificationUri = rawUri ? resolveOpenCodeVerificationUrl(server, rawUri) : originAndPath(verificationUriComplete!);
      const expiresIn = readPositive(body.expires_in) ?? 600;
      const interval = Math.max(1, readPositive(body.interval) ?? 5);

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
      const response = await fetchFn(`${server}/api/user`, {
        headers: { accept: 'application/json', authorization: `Bearer ${accessToken}` },
        signal
      });
      if (!response.ok) {
        return undefined;
      }

      const user = (await response.json()) as { email?: unknown };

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

/** The request body with no `name` on any message, or nothing when it is not a JSON message list. */
function withoutMessageNames(body: string): string | undefined {
  try {
    const parsed = JSON.parse(body);
    if (!Array.isArray(parsed.messages)) {
      return undefined;
    }

    for (const message of parsed.messages) {
      delete message.name;
    }

    return JSON.stringify(parsed);
  } catch {
    return undefined; /* not JSON: send as is */
  }
}

/**
 * Fetch wrapper for the OpenCode gateways. Some models (e.g. Claude) sit behind a translator that rejects the optional
 * `name` field LangChain puts on tool messages ("cannot preserve named conversation participants"). Tool results are
 * matched by tool_call_id, so dropping `name` loses nothing.
 */
export function createStripMessageNamesFetch(baseFetch: typeof fetch = fetch): typeof fetch {
  return (input, init) => {
    const body = typeof init?.body === 'string' ? withoutMessageNames(init.body) : undefined;
    if (body !== undefined) {
      return baseFetch(input, { ...init, body });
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

type WindowDefinition = { keys: string[]; id: string; label: string; period: UsagePeriod };

const readFinite = (value: unknown): number | undefined => (typeof value === 'number' && Number.isFinite(value) ? value : undefined);

function windowReset(raw: OpenCodeWindowPayload, now: number) {
  const resetSecs = readPositive(raw.reset_in_seconds ?? raw.resetInSeconds);

  return resetSecs !== undefined ? Math.round(now + resetSecs * 1000) : parseResetTime(raw.resets_at ?? raw.reset_at ?? raw.resetAt, now);
}

/** One usage window, or nothing when the answer does not say how much of it is used. */
function toUsageWindow(definition: WindowDefinition, raw: OpenCodeWindowPayload, now: number): UsageWindow | undefined {
  const used = readFinite(raw.used);
  const limit = readPositive(raw.limit);
  const remaining = readFinite(raw.remaining);
  const computed = used !== undefined && limit ? (used / limit) * 100 : undefined;
  const percent = readFinite(raw.percent ?? raw.usedPercent ?? raw.used_percent ?? computed);
  if (percent === undefined) {
    return undefined;
  }

  const resetsAt = windowReset(raw, now);

  return {
    id: definition.id,
    label: definition.label,
    period: definition.period,
    unit: limit !== undefined ? 'tokens' : 'percent',
    usedPercent: clampPercent(percent),
    ...(used !== undefined ? { used } : {}),
    ...(limit !== undefined ? { limit } : {}),
    ...(remaining !== undefined ? { remaining: Math.max(0, remaining) } : {}),
    ...(resetsAt !== undefined ? { resetsAt } : {}),
    ...(typeof raw.status === 'string' && raw.status ? { status: raw.status } : {})
  };
}

function parseOpenCodeUsage(json: unknown, now = Date.now()): UsageWindow[] {
  const root = ((json as { usage?: unknown } | null)?.usage ?? json ?? {}) as Record<string, OpenCodeWindowPayload | undefined>;
  const defs: WindowDefinition[] = [
    { keys: ['rolling', 'five_hour', '5h'], id: 'rolling', label: '5-hour', period: '5h' },
    { keys: ['daily', 'day'], id: 'daily', label: copy.system.usage.daily, period: 'daily' },
    { keys: ['weekly', 'week'], id: 'weekly', label: copy.system.usage.weekly, period: 'weekly' },
    { keys: ['monthly', 'month'], id: 'monthly', label: copy.system.usage.monthly, period: 'monthly' }
  ];

  return defs.flatMap((definition) => {
    const raw = definition.keys.map((key) => root[key]).find((value) => value && typeof value === 'object');
    const usageWindow = raw ? toUsageWindow(definition, raw, now) : undefined;

    return usageWindow ? [usageWindow] : [];
  });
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
      isShareable: true,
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
