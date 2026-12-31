import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { parse } from 'yaml';
import { initChatModel } from 'langchain/chat_models/universal';
import type { BaseLanguageModel } from '@langchain/core/language_models/base';
import type { Modality, ModelEntry, ProviderMeta, ProviderUsage } from '@mempengy/shared/ipc';
import { dedupeModels, defaultContextWindow, defaultSupportsModality, parseOpenAIModels } from '@mempengy/core/agent/providers/helpers';
import type { ModelProvider, ProviderModelEntry, ProviderRequestContext } from '@mempengy/core/agent/providers/types';
import { getUser } from './identity';
import { resolveEnvironmentReferences } from './hub/config';
import {
  object,
  string,
  identifier,
  endpoint,
  headers,
  models,
  parseBoolean,
  parseAllowedModels,
  parseModelOverrides,
  type ManagedModel,
  type ManagedModelOverride
} from './managed-config';
import { ModelAuthorizationCache, type ModelAuthorizer } from './model-authorizer';
import { createModuleContext, createRedactingLogger, type ModuleLogger } from '@mempengy/hub-sdk/context';
import { ModuleLoadError } from '@mempengy/hub-sdk/errors';
import { bundledModules } from './modules/bundled';
import { loadModule } from './modules/loader';

const defaultLogger = createRedactingLogger((level, message, fields) => {
  console[level === 'debug' ? 'log' : level](`[modules] ${message}`, ...(fields ? [fields] : []));
});

export interface ManagedModelsOptions {
  logger?: ModuleLogger;
  fetch?: typeof fetch;
  now?: () => number;
  modelsCacheTtlSeconds?: number;
}

interface ManagedDiscoveryConfig {
  fetch: typeof fetch;
  now: () => number;
  cacheTtlMs: number;
  logger: ModuleLogger;
}

interface ManagedProviderConfig {
  id: string;
  name: string;
  baseUrl: string;
  headers: Record<string, string>;
  models: ManagedModel[];
  isAutoPopulated: boolean;
  allowedModels?: ReadonlySet<string>;
  modelOverrides: readonly ManagedModelOverride[];
  authorizer?: ModelAuthorizationCache;
  discovery?: ManagedDiscoveryConfig;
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
      authorizer = await loaded.instantiate<ModelAuthorizer>(
        resolveEnvironmentReferences(definition.options ?? {}),
        createModuleContext({ configDir, logger })
      );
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

interface ProviderBuildContext {
  authorizers: ReadonlyMap<string, ModelAuthorizationCache>;
  seen: Set<string>;
  discovery: ManagedDiscoveryConfig;
}

function buildManagedProvider(raw: unknown, { authorizers, seen, discovery }: ProviderBuildContext): ManagedModelProvider {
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

  const isAutoPopulated = parseBoolean(provider.autoPopulateModels, 'autoPopulateModels', false);
  if (!isAutoPopulated && provider.allowedModels !== undefined) {
    throw new Error(`Provider ${id} cannot set allowedModels without autoPopulateModels`);
  }

  const allowedModels = isAutoPopulated ? parseAllowedModels(provider.allowedModels) : undefined;

  return new ManagedModelProvider({
    id,
    name: string(provider.name, 'provider name'),
    baseUrl: endpoint(provider.baseUrl),
    headers: headers(provider.headers),
    models: isAutoPopulated ? [] : models(provider.models),
    isAutoPopulated,
    ...(allowedModels ? { allowedModels: new Set(allowedModels) } : {}),
    modelOverrides: isAutoPopulated ? parseModelOverrides(provider.models) : [],
    authorizer,
    ...(isAutoPopulated ? { discovery } : {})
  });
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
  const logger = managedOptions.logger ?? defaultLogger;
  const authorizers = new Map<string, ModelAuthorizationCache>();
  await loadAuthorizers(file, document, authorizers, maxCacheTtlSeconds, logger);
  const discoveryCacheTtlSeconds =
    managedOptions.modelsCacheTtlSeconds === undefined ? maxCacheTtlSeconds : cacheLifetime(managedOptions.modelsCacheTtlSeconds);

  const discovery: ManagedDiscoveryConfig = {
    fetch: managedOptions.fetch ?? fetch,
    now: managedOptions.now ?? Date.now,
    cacheTtlMs: discoveryCacheTtlSeconds * 1000,
    logger
  };
  const seen = new Set<string>();
  const providers = document.providers.map((raw) => buildManagedProvider(raw, { authorizers, seen, discovery }));

  await Promise.allSettled(providers.filter((provider) => provider.isAutoPopulated).map((provider) => provider.warmModels()));

  return providers;
}

function applyModelOverride(discovered: ManagedModel, override: ManagedModelOverride | undefined): ManagedModel {
  if (!override) {
    return discovered;
  }

  const input = override.capabilities?.input ?? discovered.capabilities?.input;
  const tools = override.capabilities?.tools ?? discovered.capabilities?.tools;

  return {
    ...discovered,
    ...(override.id === undefined ? {} : { id: override.id }),
    ...(override.name === undefined ? {} : { name: override.name }),
    ...(override.contextWindow === undefined ? {} : { contextWindow: override.contextWindow }),
    ...(input !== undefined ? { vision: input.includes('image') } : {}),
    capabilities: {
      ...(input === undefined ? {} : { input }),
      ...(tools === undefined ? {} : { tools })
    }
  };
}

/** Managed providers resolve authorization at each upstream request, never at model construction. */
export class ManagedModelProvider implements ModelProvider {
  readonly meta: ProviderMeta;
  private discoveredModels: ManagedModel[] = [];
  private hasDiscovered = false;
  private discoveredExpiresAt = 0;
  private inflightDiscovery?: Promise<ManagedModel[]>;
  private discoveryGeneration = 0;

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

  get isAutoPopulated(): boolean {
    return this.config.isAutoPopulated;
  }

  get upstreamModels(): readonly { id: string; model: string }[] {
    if (!this.config.isAutoPopulated) {
      return this.config.models;
    }

    if (this.hasDiscovered) {
      return this.discoveredModels;
    }

    return this.config.modelOverrides.flatMap((entry) => (entry.id === undefined ? [] : [{ id: entry.id, model: entry.model }]));
  }

  /** Best-effort warm-up at server startup so discovered models are ready immediately when reachable. */
  async warmModels(): Promise<void> {
    if (!this.config.isAutoPopulated) {
      return;
    }

    try {
      await this.resolveModels();
    } catch {
      this.config.discovery?.logger.warn('managed provider initial model discovery failed', { provider: this.config.id });
    }
  }

  private async fetchDiscoveredModels(): Promise<ManagedModel[]> {
    const discovery = this.config.discovery;
    const fetchFn = discovery?.fetch ?? fetch;
    const target = new URL(this.config.baseUrl);
    const modelsUrl = new URL(`${this.config.baseUrl}/models`);
    if (modelsUrl.origin !== target.origin) {
      throw new Error('Invalid provider request destination');
    }

    let response: Response;
    try {
      response = await fetchFn(modelsUrl.toString(), {
        method: 'GET',
        headers: this.config.headers,
        redirect: 'error',
        signal: AbortSignal.timeout(10_000)
      });
    } catch {
      throw new Error('Managed provider model discovery failed');
    }

    if (!response.ok) {
      throw new Error('Managed provider model discovery failed');
    }

    let parsed: unknown;
    try {
      parsed = await response.json();
    } catch {
      throw new Error('Managed provider model discovery failed');
    }

    const overridesByModel = new Map(this.config.modelOverrides.map((override) => [override.model, override]));
    const allowed = this.config.allowedModels;
    const discovered = dedupeModels(parseOpenAIModels(parsed))
      .filter((entry) => !allowed || allowed.has(entry.id))
      .map((entry): ManagedModel => {
        const base: ManagedModel = {
          id: entry.id,
          model: entry.id,
          name: entry.name ?? entry.id,
          ...(entry.contextWindow === undefined ? {} : { contextWindow: entry.contextWindow }),
          ...(entry.variants?.length ? { variants: entry.variants } : {}),
          ...(entry.vision === undefined ? {} : { vision: entry.vision }),
          capabilities: {
            ...(entry.modalities?.input ? { input: entry.modalities.input } : {})
          }
        };

        return applyModelOverride(base, overridesByModel.get(entry.id));
      });

    return discovered;
  }

  private async resolveModels(): Promise<ManagedModel[]> {
    if (!this.config.isAutoPopulated) {
      return this.config.models;
    }

    const now = this.config.discovery?.now ?? Date.now;
    const cacheTtlMs = this.config.discovery?.cacheTtlMs ?? 300_000;
    if (this.hasDiscovered && now() < this.discoveredExpiresAt) {
      return this.discoveredModels;
    }

    let task = this.inflightDiscovery;
    if (!task) {
      const generation = this.discoveryGeneration;
      task = this.fetchDiscoveredModels().then((discovered) => {
        if (generation === this.discoveryGeneration) {
          this.discoveredModels = discovered;
          this.hasDiscovered = true;
          this.discoveredExpiresAt = now() + cacheTtlMs;
        }

        return discovered;
      });
      this.inflightDiscovery = task;
      void task
        .finally(() => {
          if (this.inflightDiscovery === task) {
            this.inflightDiscovery = undefined;
          }
        })
        .catch(() => undefined);
    }

    return task;
  }

  /**
   * What a request to the model of that upstream name carries, asked of the authorizer for each one, and refused when the person may
   * not use it or it asks for what the model cannot do. The server's own calls and those it sends for a container are held to this.
   */
  async admit(upstreamModel: string, hasTools: boolean): Promise<{ modelId: string; headers: Record<string, string> }> {
    const catalog = await this.resolveModels();
    let refusal = new Error('Unknown managed model');
    for (const model of catalog.filter((each) => each.model === upstreamModel)) {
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
    let catalog: ManagedModel[];
    try {
      catalog = await this.resolveModels();
    } catch {
      this.config.discovery?.logger.warn('managed provider model discovery failed', { provider: this.config.id });
      catalog = this.hasDiscovered ? this.discoveredModels : [];
    }

    const allowed = await Promise.all(catalog.map(async (model) => ({ model, decision: await this.authorization(model) })));

    return allowed
      .filter(({ decision }) => decision.allowed)
      .map(({ model }) => ({
        id: model.id,
        name: model.name,
        ...(model.contextWindow === undefined ? {} : { contextWindow: model.contextWindow }),
        ...(model.variants?.length ? { variants: model.variants } : {}),
        ...(model.vision === undefined ? {} : { vision: model.vision }),
        ...(model.capabilities?.input ? { modalities: { input: model.capabilities.input } } : {})
      }));
  }

  async createChatModel(modelId: string, variant: string, context: ProviderRequestContext): Promise<BaseLanguageModel> {
    const catalog = await this.resolveModels();
    const model = catalog.find((item) => item.id === modelId);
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

  supportsModality(model: ModelEntry | undefined, modelId: string, modality: Modality): boolean {
    if (this.config.isAutoPopulated) {
      return defaultSupportsModality(model, modelId, modality, this.meta.id);
    }

    return model?.modalities?.input.includes(modality) ?? modality === 'text';
  }

  getContextWindow(model: ModelEntry | undefined, modelId: string): number {
    if (this.config.isAutoPopulated) {
      return defaultContextWindow(model, modelId, this.meta.id);
    }

    return model?.contextWindow ?? 128000;
  }

  async getUsageLimits(): Promise<ProviderUsage | null> {
    return null;
  }

  clearCache(): void {
    this.config.authorizer?.clear();
    this.discoveryGeneration++;
    this.discoveredModels = [];
    this.hasDiscovered = false;
    this.discoveredExpiresAt = 0;
    this.inflightDiscovery = undefined;
  }
}
