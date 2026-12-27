import type { BaseLanguageModel } from '@langchain/core/language_models/base';
import { ChatOpenAI } from '@langchain/openai';
import type { Modality, ModelEntry, ProviderMeta, ProviderUsage, UsageWindow } from '@mempengy/shared/ipc';
import { copy } from '@mempengy/themes/active';
import type { ProviderCredential } from '../../settings/secrets';
import {
  CHATGPT_RESOURCE,
  CHATGPT_USAGE_URL,
  createChatGptPkceFlow,
  refreshChatGptCredential,
  revokeChatGptCredential,
  type ChatGptAuthOptions
} from './auth/chatgpt';
import type { OAuthTokenResult } from './auth/device-code';
import type { PkceFlowConfig } from './auth/pkce';
import { dedupeModels, defaultSupportsModality, fetchJson, parseModelModalities } from './helpers';
import type { ModelProvider, ProviderModelEntry, ProviderRequestContext } from './types';

/**
 * What the plan-usage preview refuses in a Responses request:
 * https://developers.openai.com/siwc/token-sharing-open-source/preview-limitations
 */
const REFUSED_FIELDS = [
  'background',
  'conversation',
  'max_output_tokens',
  'max_tool_calls',
  'metadata',
  'moderation',
  'multi_agent',
  'prompt',
  'prompt_cache_retention',
  'safety_identifier',
  'temperature',
  'top_logprobs',
  'top_p',
  'truncation',
  'user',
  'previous_response_id'
];

const DEFAULT_CONTEXT_WINDOW = 128_000;

const asRecord = (value: unknown): Record<string, unknown> => (value && typeof value === 'object' ? (value as Record<string, unknown>) : {});

/** The text of a message item's content, which is a string or a list of parts. */
function textOf(content: unknown): string {
  if (typeof content === 'string') {
    return content;
  }

  if (!Array.isArray(content)) {
    return '';
  }

  return content
    .map((part) => asRecord(part).text)
    .filter((text): text is string => typeof text === 'string')
    .join('\n');
}

/**
 * Makes a Responses request one the preview accepts: nothing is stored, the answer streams, the refused fields are gone,
 * and system messages become `instructions`.
 */
export function rewriteResponsesBody(body: Record<string, unknown>): Record<string, unknown> {
  const rewritten: Record<string, unknown> = { ...body, store: false, stream: true };
  for (const field of REFUSED_FIELDS) {
    delete rewritten[field];
  }

  if (Array.isArray(rewritten.input)) {
    const systemTexts: string[] = [];
    rewritten.input = rewritten.input.filter((item) => {
      const entry = asRecord(item);
      if (entry.role !== 'system') {
        return true;
      }

      systemTexts.push(textOf(entry.content));

      return false;
    });
    if (systemTexts.length) {
      const existing = typeof rewritten.instructions === 'string' ? [rewritten.instructions] : [];
      rewritten.instructions = [...existing, ...systemTexts].filter(Boolean).join('\n\n');
    }
  }

  return rewritten;
}

/** Told after each Responses call whether the plan's limit is reached. */
export type PlanLimitListener = (isReached: boolean) => void;

/** Puts a plain reason, and the link to the usage page, where the API says only that a plan limit was hit. */
async function explainPlanError(response: Response, onLimit: PlanLimitListener | undefined): Promise<Response> {
  if (response.ok) {
    onLimit?.(false);

    return response;
  }

  let json: Record<string, unknown>;
  try {
    json = asRecord(await response.clone().json());
  } catch {
    return response;
  }

  const error = asRecord(json.error);
  const messages: Record<string, string> = {
    subscription_sharing_usage_limit_exceeded: copy.system.auth.chatgpt.usageLimit,
    subscription_sharing_user_not_eligible: copy.system.auth.chatgpt.notEligible
  };
  const message = typeof error.code === 'string' ? messages[error.code] : undefined;
  if (error.code === 'subscription_sharing_usage_limit_exceeded') {
    onLimit?.(true);
  }

  if (!message) {
    return response;
  }

  return new Response(JSON.stringify({ ...json, error: { ...error, message } }), { status: response.status, headers: response.headers });
}

const requestAddress = (input: Parameters<typeof fetch>[0]): string => {
  if (typeof input === 'string') {
    return input;
  }

  return input instanceof URL ? input.href : input.url;
};

/** Wraps fetch so every Responses request meets the preview's rules and plan errors read plainly. */
export function createChatGptFetch(baseFetch: typeof fetch = fetch, onLimit?: PlanLimitListener): typeof fetch {
  return async (input, init) => {
    const address = requestAddress(input);
    const isResponsesCall = new URL(address).pathname.endsWith('/responses') && init?.method?.toUpperCase() === 'POST' && typeof init.body === 'string';
    if (!isResponsesCall) {
      return baseFetch(input, init);
    }

    const body = rewriteResponsesBody(asRecord(JSON.parse(init!.body as string)));

    return explainPlanError(await baseFetch(input, { ...init, body: JSON.stringify(body) }), onLimit);
  };
}

/** The models the signed-in plan offers. The list is `{ models: [{ slug, display_name, visibility }] }`, not the API's `{ data: [{ id }] }`. */
export function parseChatGptModels(json: unknown): ProviderModelEntry[] {
  const { models } = asRecord(json);
  if (!Array.isArray(models)) {
    return [];
  }

  const entries: ProviderModelEntry[] = [];
  for (const model of models) {
    const { slug, display_name: displayName, visibility } = asRecord(model);
    if (visibility === 'list' && typeof slug === 'string' && slug) {
      const { modalities, vision } = parseModelModalities(model as Parameters<typeof parseModelModalities>[0]);
      entries.push({
        id: slug,
        ...(typeof displayName === 'string' && displayName ? { name: displayName } : {}),
        ...(modalities ? { modalities } : {}),
        ...(vision !== undefined ? { vision } : {})
      });
    }
  }

  return dedupeModels(entries);
}

type OAuthCredential = Extract<ProviderCredential, { kind: 'oauth' }>;

export class OpenAIChatGptProvider implements ModelProvider {
  readonly pkceFlow: PkceFlowConfig;
  private lastUsage: ProviderUsage | null = null;
  readonly meta: ProviderMeta = {
    id: 'openai-chatgpt',
    label: 'ChatGPT',
    mark: 'GP',
    auth: [{ kind: 'pkce', label: copy.system.providers.signInChatgpt }],
    isShareable: false,
    supportsToolResultImages: false,
    // The plan's limits are not in the API: the popover has no windows, only the link to where they are shown.
    supportsUsageLimits: true,
    usageUrl: CHATGPT_USAGE_URL
  };

  constructor(options: ChatGptAuthOptions = {}) {
    this.pkceFlow = createChatGptPkceFlow(options);
  }

  refreshCredential(credential: OAuthCredential, fetchFn: typeof fetch): Promise<OAuthTokenResult> {
    return refreshChatGptCredential(credential, fetchFn);
  }

  signOut(credential: OAuthCredential, fetchFn: typeof fetch): Promise<boolean> {
    return revokeChatGptCredential(credential, fetchFn);
  }

  async listModels(requestContext: ProviderRequestContext): Promise<ProviderModelEntry[]> {
    return parseChatGptModels(
      await fetchJson(`${CHATGPT_RESOURCE}/models`, { authorization: `Bearer ${requestContext.apiKey}` }, requestContext.fetch ?? fetch)
    );
  }

  async createChatModel(modelId: string, variant: string, requestContext: ProviderRequestContext): Promise<BaseLanguageModel> {
    if (!requestContext.apiKey) {
      throw new Error(copy.system.providers.noKey(this.meta.id));
    }

    return new ChatOpenAI({
      model: modelId,
      apiKey: requestContext.apiKey,
      useResponsesApi: true,
      streaming: true,
      maxRetries: 0,
      callbacks: requestContext.callbacks,
      configuration: {
        baseURL: CHATGPT_RESOURCE,
        fetch: createChatGptFetch(requestContext.fetch ?? fetch, this.limitListener(requestContext.onUsage))
      },
      ...(variant ? { reasoning: { effort: variant as 'low' | 'medium' | 'high' } } : {})
    }) as unknown as BaseLanguageModel;
  }

  /**
   * What the model list reports wins. Without it, a picture is assumed to be fine, because the preview takes images
   * where the model does and the slugs are new names no pattern knows. A wrong yes is retried without the picture.
   */
  supportsModality(model: ModelEntry | undefined, modelId: string, modality: Modality): boolean {
    if (modality === 'image' && !model?.modalities?.input && model?.vision === undefined) {
      return true;
    }

    return defaultSupportsModality(model, modelId, modality, this.meta.id);
  }

  getContextWindow(model: ModelEntry | undefined): number {
    return model?.contextWindow && model.contextWindow > 0 ? model.contextWindow : DEFAULT_CONTEXT_WINDOW;
  }

  /** What the popover shows: a full window while the plan's limit is reached, otherwise the note that nothing is reported. */
  async getUsageLimits(): Promise<ProviderUsage | null> {
    return this.lastUsage ?? this.unreportedUsage();
  }

  private unreportedUsage(): ProviderUsage {
    return { providerId: this.meta.id, windows: [], source: 'none', note: copy.system.auth.chatgpt.usageNote, updatedAt: Date.now() };
  }

  private limitReachedUsage(): ProviderUsage {
    const windowOfPlan: UsageWindow = {
      id: 'plan',
      label: copy.system.auth.chatgpt.limitReached,
      period: 'custom',
      unit: 'percent',
      usedPercent: 100,
      status: 'limit_reached'
    };

    return { providerId: this.meta.id, windows: [windowOfPlan], source: 'api', updatedAt: Date.now() };
  }

  /** Listens to the plan's limit: remembers that it was hit and tells the window, then forgets it after the next call that goes through. */
  limitListener(onUsage: ((usage: ProviderUsage) => void) | undefined): PlanLimitListener {
    return (isReached) => {
      if (isReached === !!this.lastUsage) {
        return;
      }

      this.lastUsage = isReached ? this.limitReachedUsage() : null;
      onUsage?.(this.lastUsage ?? this.unreportedUsage());
    };
  }

  clearCache() {
    this.lastUsage = null;
  }
}
