import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { parse } from 'yaml';
import { initChatModel } from 'langchain/chat_models/universal';
import type { BaseLanguageModel } from '@langchain/core/language_models/base';
import type { Modality, ModelEntry, ProviderMeta, ProviderUsage } from '@mempengy/shared/ipc';
import type { ModelProvider, ProviderModelEntry, ProviderRequestContext } from '@mempengy/core/agent/providers/types';
import { getUser } from './identity';
import { ModelAuthorizationCache, validateModelHeaders, type ModelAuthorizer } from './model-authorizer';
import { createModuleContext, createRedactingLogger, type ModuleLogger } from '@mempengy/hub-sdk/context';
import { ModuleLoadError } from '@mempengy/hub-sdk/errors';
import { bundledModules } from './modules/bundled';
import { loadModule } from './modules/loader';

const defaultLogger = createRedactingLogger((level, message, fields) => {
  console[level === 'debug' ? 'log' : level](`[modules] ${message}`, ...(fields ? [fields] : []));
});

export interface ManagedModelsOptions {
  logger?: ModuleLogger;
}

interface ManagedModel {
  id: string;
  model: string;
  name: string;
  contextWindow?: number;
  capabilities?: { input?: Modality[]; tools?: boolean };
}

interface ManagedProviderConfig {
  id: string;
  name: string;
  baseUrl: string;
  headers: Record<string, string>;
  models: ManagedModel[];
  authorizer?: ModelAuthorizationCache;
}

function object(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`Invalid ${label}`);
  }

  return value as Record<string, unknown>;
}

function string(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`Invalid ${label}`);
  }

  return value;
}

function identifier(value: unknown, label: string): string {
  const result = string(value, label);
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(result)) {
    throw new Error(`Invalid ${label}`);
  }

  return result;
}

function endpoint(value: unknown): string {
  const url = new URL(string(value, 'provider URL'));
  const isLoopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && isLoopback)) || url.username || url.password || url.search || url.hash) {
    throw new Error('Invalid provider URL');
  }

  return url.toString().replace(/\/$/, '');
}

function headers(value: unknown): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [name, raw] of Object.entries(value === undefined ? {} : object(value, 'headers'))) {
    if (typeof raw === 'string') {
      result[name] = raw;
    } else {
      const envName = string(object(raw, 'header reference').env, 'header environment variable');
      const secret = process.env[envName];
      if (secret === undefined) {
        throw new Error(`Missing header environment variable ${envName}`);
      }

      result[name] = secret;
    }
  }

  return validateModelHeaders(result);
}

function models(value: unknown): ManagedModel[] {
  if (!Array.isArray(value) || !value.length) {
    throw new Error('Provider must have models');
  }

  const seen = new Set<string>();

  return value.map((raw) => {
    const entry = object(raw, 'model');
    const id = identifier(entry.id, 'model ID');
    if (seen.has(id)) {
      throw new Error(`Duplicate model ID ${id}`);
    }

    seen.add(id);
    const capabilities = entry.capabilities === undefined ? {} : object(entry.capabilities, 'model capabilities');
    if (
      capabilities.input !== undefined &&
      (!Array.isArray(capabilities.input) || capabilities.input.some((item) => !['text', 'image', 'audio', 'video', 'pdf'].includes(item)))
    ) {
      throw new Error('Invalid model input capabilities');
    }

    if (capabilities.tools !== undefined && typeof capabilities.tools !== 'boolean') {
      throw new Error('Invalid model tools capability');
    }

    if (entry.contextWindow !== undefined && (!Number.isSafeInteger(entry.contextWindow) || Number(entry.contextWindow) <= 0)) {
      throw new Error('Invalid model context window');
    }

    return {
      id,
      model: string(entry.model, 'upstream model'),
      name: string(entry.name, 'model name'),
      ...(entry.contextWindow === undefined ? {} : { contextWindow: Number(entry.contextWindow) }),
      capabilities: {
        ...(capabilities.input === undefined ? {} : { input: capabilities.input as Modality[] }),
        ...(capabilities.tools === undefined ? {} : { tools: capabilities.tools as boolean })
      }
    };
  });
}

function cacheLifetime(value: unknown): number {
  const seconds = value ?? 300;
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0 || seconds > 86400) {
    throw new Error('Invalid model authorization cache lifetime');
  }

  return seconds;
}

function moduleSettings(document: Record<string, unknown>, configDir: string): { modulesDir?: string; allow?: string[] } {
  const settings = document.modules === undefined ? {} : object(document.modules, 'modules');
  if (Object.keys(settings).some((key) => key !== 'allow')) {
    throw new Error('Invalid modules');
  }

  const allow = settings.allow;
  if (allow !== undefined && (!Array.isArray(allow) || allow.some((entry) => typeof entry !== 'string' || !entry.trim()))) {
    throw new Error('Invalid modules.allow');
  }

  const modulesDir = document.modulesDir === undefined ? undefined : resolve(configDir, string(document.modulesDir, 'modulesDir'));

  return { ...(modulesDir === undefined ? {} : { modulesDir }), ...(allow === undefined ? {} : { allow: allow as string[] }) };
}

async function loadAuthorizers(
  file: string,
  document: Record<string, unknown>,
  authorizers: Map<string, ModelAuthorizationCache>,
  maxCacheTtlSeconds: number,
  logger: ModuleLogger
) {
  const configDir = dirname(resolve(file));
  const { modulesDir, allow } = moduleSettings(document, configDir);
  const definitions = document.modelAuthorizers === undefined ? {} : object(document.modelAuthorizers, 'model authorizers');
  for (const [id, value] of Object.entries(definitions)) {
    identifier(id, 'authorizer ID');
    const definition = object(value, 'model authorizer');
    const permissions = object(definition.userCredentials ?? {}, 'userCredentials');
    for (const [key, value] of Object.entries(permissions)) {
      if (!['accessToken', 'refreshToken'].includes(key) || typeof value !== 'boolean') {
        throw new Error('Invalid authorizer credential permission');
      }
    }

    const moduleSpec = string(definition.module, 'authorizer module');
    let authorizer: ModelAuthorizer;
    try {
      const loaded = await loadModule(moduleSpec, { kind: 'model-authorizer', configDir, modulesDir, bundled: bundledModules, allow, logger });
      authorizer = await loaded.instantiate<ModelAuthorizer>(definition.options ?? {}, createModuleContext({ configDir, logger }));
    } catch (error) {
      // Only the loader's own messages are safe to log; a module's factory errors can contain credentials.
      if (error instanceof ModuleLoadError) {
        logger.error('model authorizer could not be loaded', { authorizer: id, reason: error.message });
      }

      throw new Error(`Could not load model authorizer ${id}`);
    }

    if (!authorizer || typeof authorizer.authorize !== 'function') {
      throw new Error(`Invalid model authorizer ${id}`);
    }

    const restricted: ModelAuthorizer = {
      authorize: (input) => {
        const { credentials, ...user } = structuredClone(input.user);
        const allowed = {
          ...(permissions.accessToken && credentials?.accessToken ? { accessToken: credentials.accessToken } : {}),
          ...(permissions.refreshToken && credentials?.refreshToken ? { refreshToken: credentials.refreshToken } : {})
        };

        return authorizer.authorize({ ...input, user: { ...user, ...(Object.keys(allowed).length ? { credentials: allowed } : {}) } });
      }
    };
    authorizers.set(id, new ModelAuthorizationCache(restricted, { maxTtlSeconds: maxCacheTtlSeconds, timeoutMs: 10000, maxEntries: 1000 }));
  }
}

/** Loads administrator-controlled providers and their trusted authorizer modules at startup. */
export async function loadManagedModels(file: string, managedOptions: ManagedModelsOptions = {}): Promise<ManagedModelProvider[]> {
  const source = await readFile(file, 'utf8');
  let parsed: unknown;
  try {
    parsed = parse(source, { uniqueKeys: true });
  } catch {
    throw new Error('Invalid provider configuration YAML');
  }

  const document = object(parsed, 'provider configuration');
  if (document.version !== 1 || !Array.isArray(document.providers)) {
    throw new Error('Invalid provider configuration version or providers');
  }

  const maxCacheTtlSeconds = cacheLifetime(document.maxCacheTtlSeconds);

  const authorizers = new Map<string, ModelAuthorizationCache>();
  await loadAuthorizers(file, document, authorizers, maxCacheTtlSeconds, managedOptions.logger ?? defaultLogger);

  const seen = new Set<string>();

  return document.providers.map((raw) => {
    const provider = object(raw, 'provider');
    const id = identifier(provider.id, 'provider ID');
    if (seen.has(id)) {
      throw new Error(`Duplicate provider ID ${id}`);
    }

    seen.add(id);
    if (provider.protocol !== 'openai-compatible') {
      throw new Error(`Unsupported protocol for provider ${id}`);
    }

    const authorizerId = provider.authorizer === undefined ? undefined : string(provider.authorizer, 'authorizer reference');
    const authorizer = authorizerId ? authorizers.get(authorizerId) : undefined;
    if (authorizerId && !authorizer) {
      throw new Error(`Unknown authorizer ${authorizerId}`);
    }

    return new ManagedModelProvider({
      id,
      name: string(provider.name, 'provider name'),
      baseUrl: endpoint(provider.baseUrl),
      headers: headers(provider.headers),
      models: models(provider.models),
      authorizer
    });
  });
}

/** Managed providers resolve authorization at each upstream request, never at model construction. */
export class ManagedModelProvider implements ModelProvider {
  readonly meta: ProviderMeta;

  constructor(private readonly config: ManagedProviderConfig) {
    this.meta = {
      id: config.id,
      label: config.name,
      source: 'server',
      mark: config.name.slice(0, 2).toUpperCase(),
      auth: [{ kind: 'url', defaultUrl: '' }],
      isShareable: false,
      supportsToolResultImages: false,
      supportsUsageLimits: false
    };
  }

  private async authorization(model: ManagedModel) {
    if (!this.config.authorizer) {
      return { allowed: true as const, headers: {}, cacheTtlSeconds: 0 };
    }

    return this.config.authorizer.authorize({
      user: getUser(),
      provider: { id: this.config.id, name: this.config.name },
      model: { id: model.id, upstreamModel: model.model, name: model.name }
    });
  }

  get baseUrl(): string {
    return this.config.baseUrl;
  }

  /**
   * What a request to the model of that upstream name carries, asked of the authorizer for each one, and refused when the person may
   * not use it or it asks for what the model cannot do. The server's own calls and those it sends for a container are held to this.
   */
  async admit(upstreamModel: string, hasTools: boolean): Promise<{ modelId: string; headers: Record<string, string> }> {
    let refusal = new Error('Unknown managed model');
    for (const model of this.config.models.filter((each) => each.model === upstreamModel)) {
      try {
        return { modelId: model.id, headers: await this.headersFor(model, hasTools) };
      } catch (error) {
        refusal = error as Error;
      }
    }

    throw refusal;
  }

  /** The one check of a request, whoever sends it. */
  private async headersFor(model: ManagedModel, hasTools: boolean): Promise<Record<string, string>> {
    const decision = await this.authorization(model);
    if (!decision.allowed) {
      throw new Error('Model access denied');
    }

    if (hasTools && model.capabilities?.tools === false) {
      throw new Error('This model does not support tools');
    }

    return { ...this.config.headers, ...decision.headers };
  }

  async listModels(): Promise<ProviderModelEntry[]> {
    const allowed = await Promise.all(this.config.models.map(async (model) => ({ model, decision: await this.authorization(model) })));

    return allowed
      .filter(({ decision }) => decision.allowed)
      .map(({ model }) => ({
        id: model.id,
        name: model.name,
        contextWindow: model.contextWindow,
        ...(model.capabilities?.input ? { modalities: { input: model.capabilities.input } } : {})
      }));
  }

  async createChatModel(modelId: string, variant: string, context: ProviderRequestContext): Promise<BaseLanguageModel> {
    const model = this.config.models.find((item) => item.id === modelId);
    if (!model) {
      throw new Error('Unknown managed model');
    }

    const target = new URL(this.config.baseUrl);
    const requestFetch: typeof fetch = async (input, init) => {
      const request = new Request(input, init);
      if (new URL(request.url).origin !== target.origin) {
        throw new Error('Invalid provider request destination');
      }

      const hasTools = model.capabilities?.tools === false && !!((await request.clone().json()) as { tools?: unknown[] }).tools?.length;
      const headers = await this.headersFor(model, hasTools);
      const merged = new Headers(request.headers);
      merged.delete('authorization');
      for (const [name, value] of Object.entries(headers)) {
        merged.set(name, value);
      }

      let response: Response;
      try {
        response = await (context.fetch ?? fetch)(new Request(request, { headers: merged, redirect: 'error' }));
      } catch {
        throw new Error('Managed provider request failed');
      }

      if (!response.ok) {
        return Response.json(
          { error: { message: `Managed provider request failed (${response.status})`, type: 'upstream_error' } },
          { status: response.status }
        );
      }

      return response;
    };

    return (await initChatModel(model.model, {
      modelProvider: 'openai',
      apiKey: 'managed',
      maxRetries: 0,
      callbacks: context.callbacks,
      configuration: { baseURL: this.config.baseUrl, fetch: requestFetch },
      ...(variant ? { reasoningEffort: variant } : {})
    })) as unknown as BaseLanguageModel;
  }

  supportsModality(model: ModelEntry | undefined, _modelId: string, modality: Modality): boolean {
    return model?.modalities?.input.includes(modality) ?? modality === 'text';
  }

  getContextWindow(model: ModelEntry | undefined): number {
    return model?.contextWindow ?? 128000;
  }

  async getUsageLimits(): Promise<ProviderUsage | null> {
    return null;
  }

  clearCache(): void {
    this.config.authorizer?.clear();
  }
}
