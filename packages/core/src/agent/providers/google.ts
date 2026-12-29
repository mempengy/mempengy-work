import type { BaseLanguageModel } from '@langchain/core/language_models/base';
import { ChatGoogleGenerativeAI } from '@langchain/google-genai';
import type { Modality, ModelEntry, ProviderMeta, ProviderUsage } from '@mempengy/shared/ipc';
import { dedupeModels, defaultSupportsModality, fetchJson } from './helpers';
import type { ModelProvider, ProviderModelEntry, ProviderRequestContext } from './types';
import { copy } from '@mempengy/themes/active';

interface GeminiModel {
  name?: unknown;
  displayName?: unknown;
  supportedGenerationMethods?: string[];
  inputTokenLimit?: unknown;
}

/** What the SDK's client is asked with: the request, and options that hold for it alone. */
type SentArguments = [request: unknown, options?: object];

/**
 * The SDK splits a stream in two: the chunks, and a promise of the whole answer that the model class never reads. When a stream is
 * cancelled or breaks, that promise fails with nobody listening, which ends a process. The chunks' reader is told of the failure anyway.
 */
class Gemini extends ChatGoogleGenerativeAI {
  constructor(fields: ConstructorParameters<typeof ChatGoogleGenerativeAI>[0], requestHeaders?: () => Record<string, string>) {
    super(fields);
    // Private to the class, but the only place the promise can be reached.
    const client = this['client'];
    const send = client.generateContentStream.bind(client);
    const answer = client.generateContent.bind(client);
    const withHeaders = ([request, options]: SentArguments): SentArguments =>
      requestHeaders
        ? [request, { ...options, customHeaders: { ...(fields.customHeaders as Record<string, string>), ...requestHeaders() } }]
        : [request, options];
    client.generateContent = (...args: SentArguments) => answer(...withHeaders(args));
    client.generateContentStream = async (...args: SentArguments) => {
      const result = await send(...withHeaders(args));
      result.response.catch(() => undefined);

      return result;
    };
  }
}

export class GoogleProvider implements ModelProvider {
  readonly meta: ProviderMeta = {
    id: 'google',
    label: 'Google Gemini',
    mark: 'Gm',
    auth: [{ kind: 'apiKey', hint: 'AIza…' }],
    isShareable: true,
    supportsToolResultImages: true,
    supportsUsageLimits: false
  };

  async listModels(ctx: ProviderRequestContext): Promise<ProviderModelEntry[]> {
    const json = await fetchJson('https://generativelanguage.googleapis.com/v1beta/models?pageSize=100', { 'x-goog-api-key': ctx.apiKey! }, ctx.fetch ?? fetch);
    const entries: ProviderModelEntry[] = ((json as { models?: GeminiModel[] }).models ?? [])
      .filter((model) => (model.supportedGenerationMethods ?? []).includes('generateContent'))
      .map((model) => ({
        id: String(model.name ?? '').replace(/^models\//, ''),
        ...(typeof model.displayName === 'string' && model.displayName ? { name: model.displayName } : {}),
        modalities: { input: ['text', 'image', 'audio', 'video', 'pdf'], output: ['text'] },
        vision: true,
        ...(typeof model.inputTokenLimit === 'number' && model.inputTokenLimit > 0 ? { contextWindow: Math.round(model.inputTokenLimit) } : {})
      }));

    return dedupeModels(entries);
  }

  async createChatModel(modelId: string, _variant: string, ctx: ProviderRequestContext): Promise<BaseLanguageModel> {
    if (!ctx.apiKey) {
      throw new Error(copy.system.providers.noKey(this.meta.id));
    }

    const through = ctx.through?.('https://generativelanguage.googleapis.com');

    return new Gemini(
      {
        model: modelId,
        callbacks: ctx.callbacks,
        apiKey: ctx.apiKey,
        ...(through ? { baseUrl: through.baseUrl, customHeaders: through.headers } : {})
      },
      through?.requestHeaders
    );
  }

  supportsModality(model: ModelEntry | undefined, modelId: string, modality: Modality): boolean {
    if (modality === 'image') {
      return model?.vision ?? true;
    }

    return defaultSupportsModality(model, modelId, modality, this.meta.id);
  }

  getContextWindow(model: ModelEntry | undefined, modelId: string): number {
    if (model?.contextWindow && model.contextWindow > 0) {
      return model.contextWindow;
    }

    return /gemini/i.test(modelId) ? 1_000_000 : 128_000;
  }

  async getUsageLimits(): Promise<ProviderUsage | null> {
    return null;
  }
}
