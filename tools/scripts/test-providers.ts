// Connecting providers: model listing per provider (mocked fetch), settings behaviour, OpenCode gateway setup.
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CustomOpenAIProvider, ProviderError, ProviderRegistry, OPENCODE_URL, createBuiltinProviders, sessionHeader } from '@mempengy/core/agent/providers';
import { Settings } from '@mempengy/core/settings';
import { checkCustomProviders, modelList, type Resolved } from './providers-custom-checks';

let failures = 0;
const ok = (name: string, cond: unknown) => {
  assert.ok(cond, name);
  failures++;

  return console.log('  ok', name);
};

const cipher = {
  available: () => true,
  encrypt: (plain: string) => Buffer.from(plain).toString('base64'),
  decrypt: (encoded: string) => Buffer.from(encoded, 'base64').toString()
};

const meta = () => createBuiltinProviders().map((provider) => provider.meta);
const settings = (dir = mkdtempSync(join(tmpdir(), 'pengy-prov-'))) => new Settings(dir, cipher, undefined, meta);
const listModels = (provider: string, apiKey: string | undefined, baseUrl: string, fetchFn: typeof fetch) =>
  new ProviderRegistry(settings()).listModels(provider, { apiKey, baseUrl, fetch: fetchFn });
const listCustomModels = (baseUrl: string, apiKey: string, fetchFn: typeof fetch) =>
  new CustomOpenAIProvider({ id: 'custom-x', name: 'X', baseUrl }).listModels({ apiKey, fetch: fetchFn });
const refreshStoredModels = (settings: Settings, fetchFn: typeof fetch) => new ProviderRegistry(settings, { fetch: fetchFn }).refreshStoredModels();
const resolveModel = (id: string, settings: Settings) => new ProviderRegistry(settings).resolveModel(id);

// ---- listModels: right URL, right auth header, right parsing ----
const calls: { url: string; headers: Record<string, string> }[] = [];
const reply = (body: unknown, status = 200) =>
  (async (url: string, init?: RequestInit) => {
    calls.push({ url: String(url), headers: (init?.headers ?? {}) as Record<string, string> });

    return new Response(JSON.stringify(body), { status });
  }) as typeof fetch;
const last = () => calls.at(-1)!;

const ids = (ms: { id: string; variants?: string[] }[]) => ms.map((model) => model.id).join();

ok(
  'anthropic: x-api-key + version header',
  ids(await listModels('anthropic', 'K', '', reply(modelList([{ id: 'b' }, { id: 'a' }])))) === 'a,b' &&
    last().headers['x-api-key'] === 'K' &&
    !!last().headers['anthropic-version']
);
ok(
  'openai: bearer, embeddings/audio filtered',
  ids(await listModels('openai', 'K', '', reply(modelList([{ id: 'gpt-x' }, { id: 'text-embedding-3' }, { id: 'whisper-1' }])))) === 'gpt-x' &&
    last().headers['authorization'] === 'Bearer K'
);
const goModels = await listModels(
  'google',
  'K',
  '',
  reply({
    models: [
      { name: 'models/gemini-a', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/embed', supportedGenerationMethods: ['embedContent'] }
    ]
  })
);
ok(
  'google: key in a header, not the URL; only chat-capable models',
  ids(goModels) === 'gemini-a' && last().headers['x-goog-api-key'] === 'K' && !last().url.includes('K')
);
ok(
  'openrouter: bearer',
  ids(await listModels('openrouter', 'K', '', reply(modelList([{ id: 'x/y' }])))) === 'x/y' && last().url === 'https://openrouter.ai/api/v1/models'
);
const oc = await listModels('opencode-go', 'K', '', reply(modelList([{ id: 'glm-5.3' }, { id: 'glm-5.3' }])));
ok(
  'opencode-go: its own gateway, bearer key, ses_ routing header, deduped',
  ids(oc) === 'glm-5.3' &&
    last().url === `${OPENCODE_URL['opencode-go']}/models` &&
    last().headers['authorization'] === 'Bearer K' &&
    /^ses_[0-9a-f]{12}[0-9A-Za-z]{14}$/.test(last().headers['x-opencode-session'])
);
const gv = await listModels(
  'opencode-go',
  'K',
  '',
  reply(modelList([{ id: 'glm-5.3', capabilities: { reasoning: { effort: ['max', 'low', 'high'] } } }, { id: 'plain', capabilities: {} }, { id: 'bare' }]))
);
ok(
  'opencode-go: reasoning effort levels become variants, sorted canonically',
  (gv.find((model) => model.id === 'glm-5.3')!.variants ?? []).join() === 'low,high,max'
);
ok(
  'opencode-go: models without effort levels get no variants',
  !('variants' in gv.find((model) => model.id === 'plain')!) && !('variants' in gv.find((model) => model.id === 'bare')!)
);
const turboModels = await listModels('opencode-go', 'K', '', reply(modelList([{ id: 'm', capabilities: { reasoning: { effort: ['turbo', 'high'] } } }])));
ok('effort ids outside the canon sort alphabetically', turboModels.at(0)!.variants!.join() === 'high,turbo');
await listModels('opencode', 'K', '', reply(modelList([])));
ok('opencode (Zen): the other gateway', last().url === `${OPENCODE_URL['opencode']}/models`);
const local = await listModels(
  'ollama',
  undefined,
  'http://h:1/',
  (async (url: string) =>
    new Response(
      JSON.stringify(url.endsWith('/api/show') ? { capabilities: ['completion', 'vision'] } : { models: [{ name: 'llama3' }] })
    )) as unknown as typeof fetch
);
ok('ollama: asks each model what it can do', ids(local) === 'llama3' && local[0].vision === true);
const unknownModels = await listModels('ollama', undefined, 'http://h:1/', reply({ models: [{ name: 'llama3' }] }));
ok('ollama: a model it cannot ask about is left unknown', unknownModels[0].vision === undefined);
const err = async (fetchFn: typeof fetch) =>
  listModels('openai', 'bad', '', fetchFn).then(
    () => null,
    (e) => e as ProviderError
  );
const e401 = await err(reply({}, 401));
ok('401/403 means the key was rejected', e401 instanceof ProviderError && e401.rejected && (await err(reply({}, 403)))!.rejected);
ok(
  'other failures are not "rejected"',
  !(await err(reply({}, 500)))!.rejected &&
    !(await err((async () => {
      throw new Error('offline');
    }) as typeof fetch))!.rejected
);
ok('two sessions never share a routing id', sessionHeader()['x-opencode-session'] !== sessionHeader()['x-opencode-session']);

// ---- settings: no models until connected; models follow their provider ----
const dir = mkdtempSync(join(tmpdir(), 'pengy-prov-'));
const providerSettings = settings(dir);
ok('fresh install: no models, no active model', providerSettings.public().models.length === 0 && providerSettings.public().activeModel === '');
providerSettings.setKey('opencode-go', 'KEY-1');
providerSettings.setProviderModels('opencode-go', [{ id: 'glm-5.3', variants: ['low', 'high', 'max'] }, { id: 'deepseek-v4-pro' }]);
ok(
  'connecting adds the provider models and picks one',
  providerSettings.public().models.length === 2 && providerSettings.public().activeModel === 'opencode-go:glm-5.3'
);
ok(
  'variants are stored with their model',
  (providerSettings.public().models.find((model) => model.id === 'glm-5.3')!.variants ?? []).join() === 'low,high,max'
);
providerSettings.setKey('anthropic', 'KEY-2');
providerSettings.setProviderModels('anthropic', [{ id: 'claude-x' }]);
providerSettings.update({ activeModel: 'anthropic:claude-x' });
ok('models from several providers coexist', providerSettings.public().models.length === 3 && providerSettings.public().activeModel === 'anthropic:claude-x');
const bad = async (action: () => unknown) => {
  try {
    await action();

    return false;
  } catch {
    return true;
  }
};

providerSettings.setVariant('opencode-go:glm-5.3', 'high');
ok(
  'a variant is chosen for one model',
  providerSettings.variantOf('opencode-go:glm-5.3') === 'high' && providerSettings.variantOf('opencode-go:deepseek-v4-pro') === ''
);
providerSettings.update({ activeModel: 'opencode-go:glm-5.3' });
ok('a variant is stored per model, not for the active one', providerSettings.public().activeVariants['opencode-go:glm-5.3'] === 'high');
providerSettings.update({ activeModel: 'anthropic:claude-x' });
providerSettings.selectModelVariant('opencode-go:glm-5.3', 'max');
ok(
  'choosing a variant atomically selects its model',
  providerSettings.public().activeModel === 'opencode-go:glm-5.3' && providerSettings.variantOf('opencode-go:glm-5.3') === 'max'
);
providerSettings.selectModelVariant('opencode-go:glm-5.3', '');
ok(
  'choosing Default atomically selects its model and clears the variant',
  providerSettings.public().activeModel === 'opencode-go:glm-5.3' && providerSettings.variantOf('opencode-go:glm-5.3') === ''
);
providerSettings.setVariant('opencode-go:glm-5.3', 'high');
ok(
  'a variant the model does not offer is refused (and rejects loudly, so the UI surfaces it)',
  (await bad(() => providerSettings.setVariant('opencode-go:glm-5.3', 'turbo'))) && providerSettings.variantOf('opencode-go:glm-5.3') === 'high'
);
ok(
  'a variant on a model without variants is refused',
  (await bad(() => providerSettings.setVariant('anthropic:claude-x', 'high'))) && providerSettings.variantOf('anthropic:claude-x') === ''
);
ok('an unknown model is refused too', await bad(() => providerSettings.setVariant('ghost:x', 'high')));
providerSettings.setVariant('opencode-go:glm-5.3', 'max');
providerSettings.setProviderModels('opencode-go', [{ id: 'glm-5.3', variants: ['low', 'high'] }]);
ok('a variant that vanished on refresh is dropped', providerSettings.variantOf('opencode-go:glm-5.3') === '');
providerSettings.setVariant('opencode-go:glm-5.3', 'high');
providerSettings.setVariant('opencode-go:glm-5.3', '');
ok('setting "" clears the variant', providerSettings.variantOf('opencode-go:glm-5.3') === '');
providerSettings.setVariant('opencode-go:glm-5.3', 'high');
providerSettings.setProviderModels('opencode-go', [{ id: 'only-one' }]);
ok(
  'refreshing replaces only that provider',
  providerSettings
    .public()
    .models.map((model) => model.id)
    .sort()
    .join() === 'claude-x,only-one'
);
ok(
  'removing the model removes its variant',
  providerSettings.variantOf('opencode-go:glm-5.3') === '' && JSON.stringify(providerSettings.public().activeVariants) === '{}'
);
providerSettings.clearKey('anthropic');
ok(
  'disconnecting removes its models and moves the active model',
  providerSettings
    .public()
    .models.map((model) => model.provider)
    .join() === 'opencode-go' && providerSettings.public().activeModel === 'opencode-go:only-one'
);
// A variable, not a literal: the patch carries `models`, which SettingsPatch has no room for.
const forgedPatch = { models: [...providerSettings.public().models, { provider: 'openai', id: 'sneaky' }], activeModel: 'openai:sneaky' };
providerSettings.update(forgedPatch);
ok(
  'the renderer cannot add a model: the provider list is the only source',
  !providerSettings.public().models.some((model) => model.provider === 'openai') && providerSettings.public().activeModel === 'opencode-go:only-one'
);
providerSettings.setProviderModels('ollama', [{ id: 'llama3' }]);
ok(
  'ollama needs no key',
  providerSettings.public().models.some((model) => model.provider === 'ollama')
);
ok(
  'connected providers to refresh: those with keys, plus Ollama while it has models',
  providerSettings.connectedProviders().sort().join() === 'ollama,opencode-go'
);

// ---- custom providers: name + OpenAI-compatible base URL + key ----
ok(
  'a custom provider needs a name, an http(s) URL and a key',
  (await bad(() => providerSettings.addCustomProvider('', 'https://x/v1', 'K'))) &&
    (await bad(() => providerSettings.addCustomProvider('X', 'ftp://x/v1', 'K'))) &&
    (await bad(() => providerSettings.addCustomProvider('X', 'https://x/v1', ' ')))
);
const cu = providerSettings.addCustomProvider('Work gateway', 'https://gw.example.com/v1/', 'KEY-C');
ok(
  'addCustomProvider stores it (trailing slash stripped) with its own key',
  providerSettings.customProvider(cu.id)!.baseUrl === 'https://gw.example.com/v1' &&
    providerSettings.getKey(cu.id) === 'KEY-C' &&
    providerSettings.public().customProviders.length === 1
);
providerSettings.setProviderModels(cu.id, [{ id: 'gateway-model' }]);
providerSettings.update({ activeModel: `${cu.id}:gateway-model` });
ok(
  'a custom provider participates like any other',
  providerSettings.public().models.some((model) => model.provider === cu.id) &&
    providerSettings.public().keys[cu.id] === true &&
    providerSettings.connectedProviders().includes(cu.id)
);
const s3 = settings(dir);
ok('custom providers survive restart', s3.customProvider(cu.id)?.name === 'Work gateway' && s3.getKey(cu.id) === 'KEY-C');
s3.clearKey(cu.id);
ok(
  'a custom provider without its key loses its models, but stays listed',
  !s3.public().models.some((model) => model.provider === cu.id) && s3.customProvider(cu.id) !== undefined
);
ok(
  'removing a custom provider drops it, its key and its models',
  s3.removeCustomProvider(cu.id).models.every((model) => model.provider !== cu.id) && s3.customProvider(cu.id) === undefined && s3.getKey(cu.id) === undefined
);

// ---- refreshStoredModels: every load re-asks the providers; failures keep the stored list ----
const s4 = settings();
s4.setKey('opencode-go', 'KEY-R');
s4.setProviderModels('opencode-go', [{ id: 'old' }]);
const seen: string[] = [];
const probing = ((url: string) => {
  seen.push(String(url));

  return new Response(JSON.stringify(modelList([{ id: 'fresh' }])), { status: 200 });
}) as unknown as typeof fetch;
ok(
  'a successful refresh replaces the stored list',
  (await refreshStoredModels(s4, probing)) &&
    s4.public().models.some((model) => model.id === 'fresh') &&
    !s4.public().models.some((model) => model.id === 'old')
);
ok(
  'the refresh hit the right endpoints',
  seen.some((url) => url === `${OPENCODE_URL['opencode-go']}/models`)
);
const failing = (() => {
  throw new Error('offline');
}) as typeof fetch;
ok('an unreachable provider keeps its stored list', !(await refreshStoredModels(s4, failing)) && s4.public().models.some((model) => model.id === 'fresh'));
const empty = (() => new Response(JSON.stringify(modelList([])), { status: 200 })) as unknown as typeof fetch;
ok('an empty reply keeps the stored list too', !(await refreshStoredModels(s4, empty)) && s4.public().models.length === 1);
s4.clearKey('opencode-go');
ok('a disconnected provider is not refreshed at all', !(await refreshStoredModels(s4, failing)) && s4.public().models.length === 0);
const s2 = settings(dir);
ok('state survives restart', s2.public().models.length === 2 && s2.public().keys['opencode-go'] === true && s2.getKey('opencode-go') === 'KEY-1');
ok('public settings never contain keys', !JSON.stringify(s2.public()).includes('KEY-'));
s2.clearKey('opencode-go');
ok(
  'disconnecting the last key leaves only keyless providers',
  s2.public().models.every((model) => model.provider === 'ollama')
);

// ---- model construction for the OpenCode gateways ----
const resolveSettings = settings();
let msg = '';
try {
  await resolveModel('opencode-go:glm-5.3', resolveSettings);
} catch (e) {
  msg = (e as Error).message;
}

ok('without a key, the error says what to do', /Not connected to OpenCode Go\. Sign in or add an API key/.test(msg));
resolveSettings.setKey('opencode-go', 'KEY-3');
const resolved = await resolveModel('opencode-go:glm-5.3', resolveSettings);
const cfg = (resolved as unknown as Resolved)._defaultConfig;
ok(
  'with a key: OpenAI-compatible, Go gateway URL, the key, and a ses_ routing header',
  cfg.modelProvider === 'openai' &&
    cfg.model === 'glm-5.3' &&
    cfg.apiKey === 'KEY-3' &&
    cfg.configuration.baseURL === OPENCODE_URL['opencode-go'] &&
    /^ses_/.test(cfg.configuration.defaultHeaders['x-opencode-session'])
);
resolveSettings.setKey('opencode', 'KEY-4');
ok(
  'Zen uses its own gateway',
  ((await resolveModel('opencode:big-pickle', resolveSettings)) as unknown as Resolved)._defaultConfig.configuration.baseURL === OPENCODE_URL['opencode']
);
// ---- variants reach the model kwargs through the per-provider adapter ----
ok(
  'without a chosen variant, no variant kwarg is set',
  ((await resolveModel('opencode-go:glm-5.3', resolveSettings)) as unknown as Resolved)._defaultConfig.reasoningEffort === undefined
);
resolveSettings.setProviderModels('opencode-go', [{ id: 'glm-5.3', variants: ['low', 'high', 'max'] }]);
resolveSettings.setVariant('opencode-go:glm-5.3', 'max');
ok(
  'a chosen variant becomes the reasoning_effort kwarg (xhigh/max pass through)',
  ((await resolveModel('opencode-go:glm-5.3', resolveSettings)) as unknown as Resolved)._defaultConfig.reasoningEffort === 'max'
);
ok(
  'the same model without a variant still resolves clean',
  ((await resolveModel('opencode:big-pickle', resolveSettings)) as unknown as Resolved)._defaultConfig.reasoningEffort === undefined
);
await checkCustomProviders({ ok, settings: resolveSettings, resolveModel, listCustomModels });
console.log(`\n${failures} checks passed`);
process.exit(0);
