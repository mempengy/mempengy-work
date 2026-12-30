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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function applyConst(target: Record<string, unknown>, constant: unknown): void {
  if (typeof constant === 'string') {
    target.type ??= 'string';
    if (constant.length > 0) {
      target.enum = [constant];
    }

    return;
  }

  if (typeof constant === 'number' || typeof constant === 'boolean') {
    target.type ??= typeof constant;

    return;
  }

  if (constant === null) {
    target.nullable = true;
  }
}

function applyType(target: Record<string, unknown>, rawType: unknown, hasUnion: boolean): void {
  if (typeof rawType === 'string') {
    target.type = rawType;

    return;
  }

  if (!Array.isArray(rawType)) {
    return;
  }

  const types = rawType.filter((item): item is string => typeof item === 'string');
  const nonNull = types.filter((item) => item !== 'null');
  if (types.includes('null')) {
    target.nullable = true;
  }

  if (nonNull.length === 1) {
    target.type = nonNull[0];
  } else if (nonNull.length > 1 && !hasUnion) {
    target.anyOf = nonNull.map((item) => ({ type: item }));
  }
}

function convertTypeAndConst(schema: Record<string, unknown>): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  if ('const' in schema) {
    applyConst(result, schema.const);
  }

  applyType(result, schema.type, Boolean(schema.anyOf || schema.oneOf));

  return result;
}

/**
 * Converts a JSON Schema (e.g. from Zod v4 or an external MCP server) into Gemini's v1beta Schema proto shape,
 * keeping only supported fields and translating `const` and array-valued `type`.
 */
export function toGeminiSchema(schema: unknown): unknown {
  if (Array.isArray(schema)) {
    return schema.map(toGeminiSchema);
  }

  if (!isRecord(schema)) {
    return schema;
  }

  return Object.fromEntries(
    Object.entries({
      title: schema.title,
      description: schema.description,
      format: schema.format,
      nullable: schema.nullable,
      enum: schema.enum,
      default: schema.default,
      example: schema.example,
      minItems: schema.minItems,
      maxItems: schema.maxItems,
      minProperties: schema.minProperties,
      maxProperties: schema.maxProperties,
      minLength: schema.minLength,
      maxLength: schema.maxLength,
      pattern: schema.pattern,
      minimum: schema.minimum,
      maximum: schema.maximum,
      required: schema.required,
      propertyOrdering: schema.propertyOrdering,
      properties: isRecord(schema.properties)
        ? Object.fromEntries(Object.entries(schema.properties).map(([name, value]) => [name, toGeminiSchema(value)]))
        : undefined,
      items: 'items' in schema ? toGeminiSchema(schema.items) : undefined,
      anyOf: Array.isArray(schema.anyOf) ? schema.anyOf.map(toGeminiSchema) : undefined,
      oneOf: Array.isArray(schema.oneOf) ? schema.oneOf.map(toGeminiSchema) : undefined,
      ...convertTypeAndConst(schema)
    }).filter(([, value]) => value !== undefined)
  );
}

function convertGeminiRequest(request: unknown): unknown {
  if (!isRecord(request)) {
    return request;
  }

  const next: Record<string, unknown> = { ...request };
  if (Array.isArray(request.tools)) {
    next.tools = request.tools.map((tool) => {
      if (!isRecord(tool) || !Array.isArray(tool.functionDeclarations)) {
        return tool;
      }

      const functionDeclarations = tool.functionDeclarations.map((declaration) =>
        isRecord(declaration) && isRecord(declaration.parameters) ? { ...declaration, parameters: toGeminiSchema(declaration.parameters) } : declaration
      );

      return { ...tool, functionDeclarations };
    });
  }

  if (isRecord(request.generationConfig) && isRecord(request.generationConfig.responseSchema)) {
    next.generationConfig = { ...request.generationConfig, responseSchema: toGeminiSchema(request.generationConfig.responseSchema) };
  }

  return next;
}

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
    const prepare = ([request, options]: SentArguments): SentArguments => {
      const converted = convertGeminiRequest(request);

      return requestHeaders
        ? [converted, { ...options, customHeaders: { ...(fields.customHeaders as Record<string, string>), ...requestHeaders() } }]
        : [converted, options];
    };

    client.generateContent = (...args: SentArguments) => answer(...prepare(args));
    client.generateContentStream = async (...args: SentArguments) => {
      const result = await send(...prepare(args));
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
