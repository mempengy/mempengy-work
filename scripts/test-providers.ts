// Connecting providers: model listing per provider (mocked fetch), settings behaviour, OpenCode gateway setup.
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  CustomOpenAIProvider,
  ProviderError,
  ProviderRegistry,
  OPENCODE_URL,
  createBuiltinProviders,
  createStripMessageNamesFetch,
  sessionHeader
} from '../src/main/agent/providers';
import { Settings } from '../src/main/settings';

let n = 0;
const ok = (name: string, cond: unknown) => {
  assert.ok(cond, name);
  n++;

  return console.log('  ok', name);
};

const cipher = {
  available: () => true,
  encrypt: (s: string) => Buffer.from(s).toString('base64'),
  decrypt: (b: string) => Buffer.from(b, 'base64').toString()
};

const meta = () => createBuiltinProviders().map((p) => p.meta);
const settings = (dir = mkdtempSync(join(tmpdir(), 'pengy-prov-'))) => new Settings(dir, cipher, undefined, meta);
const listModels = (provider: string, apiKey: string | undefined, baseUrl: string, f: typeof fetch) =>
  new ProviderRegistry(settings()).listModels(provider, { apiKey, baseUrl, fetch: f });
const listCustomModels = (baseUrl: string, apiKey: string, f: typeof fetch) =>
  new CustomOpenAIProvider({ id: 'custom-x', name: 'X', baseUrl }).listModels({ apiKey, fetch: f });
const refreshStoredModels = (s: Settings, f: typeof fetch) => new ProviderRegistry(s, { fetch: f }).refreshStoredModels();
const resolveModel = (id: string, s: Settings) => new ProviderRegistry(s).resolveModel(id);

// ---- listModels: right URL, right auth header, right parsing ----
const calls: { url: string; headers: Record<string, string> }[] = [];
const reply = (body: unknown, status = 200) =>
  (async (url: any, init: any) => {
    calls.push({ url: String(url), headers: init?.headers ?? {} });

    return new Response(JSON.stringify(body), { status });
  }) as typeof fetch;
const last = () => calls.at(-1)!;

const ids = (ms: { id: string; variants?: string[] }[]) => ms.map((m) => m.id).join();

ok(
  'anthropic: x-api-key + version header',
  ids(await listModels('anthropic', 'K', '', reply({ data: [{ id: 'b' }, { id: 'a' }] }))) === 'a,b' &&
    last().headers['x-api-key'] === 'K' &&
    !!last().headers['anthropic-version']
);
ok(
  'openai: bearer, embeddings/audio filtered',
  ids(await listModels('openai', 'K', '', reply({ data: [{ id: 'gpt-x' }, { id: 'text-embedding-3' }, { id: 'whisper-1' }] }))) === 'gpt-x' &&
    last().headers['authorization'] === 'Bearer K'
);
const g = await listModels(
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
  ids(g) === 'gemini-a' && last().headers['x-goog-api-key'] === 'K' && !last().url.includes('K')
);
ok(
  'openrouter: bearer',
  ids(await listModels('openrouter', 'K', '', reply({ data: [{ id: 'x/y' }] }))) === 'x/y' && last().url === 'https://openrouter.ai/api/v1/models'
);
const oc = await listModels('opencode-go', 'K', '', reply({ data: [{ id: 'glm-5.3' }, { id: 'glm-5.3' }] }));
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
  reply({
    data: [{ id: 'glm-5.3', capabilities: { reasoning: { effort: ['max', 'low', 'high'] } } }, { id: 'plain', capabilities: {} }, { id: 'bare' }]
  })
);
ok('opencode-go: reasoning effort levels become variants, sorted canonically', (gv.find((m) => m.id === 'glm-5.3')!.variants ?? []).join() === 'low,high,max');
ok(
  'opencode-go: models without effort levels get no variants',
  !('variants' in gv.find((m) => m.id === 'plain')!) && !('variants' in gv.find((m) => m.id === 'bare')!)
);
ok(
  'effort ids outside the canon sort alphabetically',
  (await listModels('opencode-go', 'K', '', reply({ data: [{ id: 'm', capabilities: { reasoning: { effort: ['turbo', 'high'] } } }] })))
    .at(0)!
    .variants!.join() === 'high,turbo'
);
await listModels('opencode', 'K', '', reply({ data: [] }));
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
ok(
  'ollama: a model it cannot ask about is left unknown',
  (await listModels('ollama', undefined, 'http://h:1/', reply({ models: [{ name: 'llama3' }] })))[0].vision === undefined
);
const err = async (f: typeof fetch) =>
  listModels('openai', 'bad', '', f).then(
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
    }) as any))!.rejected
);
ok('two sessions never share a routing id', sessionHeader()['x-opencode-session'] !== sessionHeader()['x-opencode-session']);

// ---- settings: no models until connected; models follow their provider ----
const dir = mkdtempSync(join(tmpdir(), 'pengy-prov-'));
const s = settings(dir);
ok('fresh install: no models, no active model', s.public().models.length === 0 && s.public().activeModel === '');
s.setKey('opencode-go', 'KEY-1');
s.setProviderModels('opencode-go', [{ id: 'glm-5.3', variants: ['low', 'high', 'max'] }, { id: 'deepseek-v4-pro' }]);
ok('connecting adds the provider models and picks one', s.public().models.length === 2 && s.public().activeModel === 'opencode-go:glm-5.3');
ok('variants are stored with their model', (s.public().models.find((m) => m.id === 'glm-5.3')!.variants ?? []).join() === 'low,high,max');
s.setKey('anthropic', 'KEY-2');
s.setProviderModels('anthropic', [{ id: 'claude-x' }]);
s.update({ activeModel: 'anthropic:claude-x' });
ok('models from several providers coexist', s.public().models.length === 3 && s.public().activeModel === 'anthropic:claude-x');
const bad = async (f: () => unknown) => {
  try {
    await f();

    return false;
  } catch {
    return true;
  }
};

s.setVariant('opencode-go:glm-5.3', 'high');
ok('a variant is chosen for one model', s.variantOf('opencode-go:glm-5.3') === 'high' && s.variantOf('opencode-go:deepseek-v4-pro') === '');
s.update({ activeModel: 'opencode-go:glm-5.3' });
ok('a variant is stored per model, not for the active one', s.public().activeVariants['opencode-go:glm-5.3'] === 'high');
s.update({ activeModel: 'anthropic:claude-x' });
s.selectModelVariant('opencode-go:glm-5.3', 'max');
ok('choosing a variant atomically selects its model', s.public().activeModel === 'opencode-go:glm-5.3' && s.variantOf('opencode-go:glm-5.3') === 'max');
s.selectModelVariant('opencode-go:glm-5.3', '');
ok(
  'choosing Default atomically selects its model and clears the variant',
  s.public().activeModel === 'opencode-go:glm-5.3' && s.variantOf('opencode-go:glm-5.3') === ''
);
s.setVariant('opencode-go:glm-5.3', 'high');
ok(
  'a variant the model does not offer is refused (and rejects loudly, so the UI surfaces it)',
  (await bad(() => s.setVariant('opencode-go:glm-5.3', 'turbo'))) && s.variantOf('opencode-go:glm-5.3') === 'high'
);
ok(
  'a variant on a model without variants is refused',
  (await bad(() => s.setVariant('anthropic:claude-x', 'high'))) && s.variantOf('anthropic:claude-x') === ''
);
ok('an unknown model is refused too', await bad(() => s.setVariant('ghost:x', 'high')));
s.setVariant('opencode-go:glm-5.3', 'max');
s.setProviderModels('opencode-go', [{ id: 'glm-5.3', variants: ['low', 'high'] }]);
ok('a variant that vanished on refresh is dropped', s.variantOf('opencode-go:glm-5.3') === '');
s.setVariant('opencode-go:glm-5.3', 'high');
s.setVariant('opencode-go:glm-5.3', '');
ok('setting "" clears the variant', s.variantOf('opencode-go:glm-5.3') === '');
s.setVariant('opencode-go:glm-5.3', 'high');
s.setProviderModels('opencode-go', [{ id: 'only-one' }]);
ok(
  'refreshing replaces only that provider',
  s
    .public()
    .models.map((m) => m.id)
    .sort()
    .join() === 'claude-x,only-one'
);
ok('removing the model removes its variant', s.variantOf('opencode-go:glm-5.3') === '' && JSON.stringify(s.public().activeVariants) === '{}');
s.clearKey('anthropic');
ok(
  'disconnecting removes its models and moves the active model',
  s
    .public()
    .models.map((m) => m.provider)
    .join() === 'opencode-go' && s.public().activeModel === 'opencode-go:only-one'
);
s.update({ models: [...s.public().models, { provider: 'openai', id: 'sneaky' }] as any, activeModel: 'openai:sneaky' });
ok(
  'the renderer cannot add a model: the provider list is the only source',
  !s.public().models.some((m) => m.provider === 'openai') && s.public().activeModel === 'opencode-go:only-one'
);
s.setProviderModels('ollama', [{ id: 'llama3' }]);
ok(
  'ollama needs no key',
  s.public().models.some((m) => m.provider === 'ollama')
);
ok('connected providers to refresh: those with keys, plus Ollama while it has models', s.connectedProviders().sort().join() === 'ollama,opencode-go');

// ---- custom providers: name + OpenAI-compatible base URL + key ----
ok(
  'a custom provider needs a name, an http(s) URL and a key',
  (await bad(() => s.addCustomProvider('', 'https://x/v1', 'K'))) &&
    (await bad(() => s.addCustomProvider('X', 'ftp://x/v1', 'K'))) &&
    (await bad(() => s.addCustomProvider('X', 'https://x/v1', ' ')))
);
const cu = s.addCustomProvider('Work gateway', 'https://gw.example.com/v1/', 'KEY-C');
ok(
  'addCustomProvider stores it (trailing slash stripped) with its own key',
  s.customProvider(cu.id)!.baseUrl === 'https://gw.example.com/v1' && s.getKey(cu.id) === 'KEY-C' && s.public().customProviders.length === 1
);
s.setProviderModels(cu.id, [{ id: 'gateway-model' }]);
s.update({ activeModel: `${cu.id}:gateway-model` });
ok(
  'a custom provider participates like any other',
  s.public().models.some((m) => m.provider === cu.id) && s.public().keys[cu.id] === true && s.connectedProviders().includes(cu.id)
);
const s3 = settings(dir);
ok('custom providers survive restart', s3.customProvider(cu.id)?.name === 'Work gateway' && s3.getKey(cu.id) === 'KEY-C');
s3.clearKey(cu.id as any);
ok(
  'a custom provider without its key loses its models, but stays listed',
  !s3.public().models.some((m) => m.provider === cu.id) && s3.customProvider(cu.id) !== undefined
);
ok(
  'removing a custom provider drops it, its key and its models',
  s3.removeCustomProvider(cu.id).models.every((m) => m.provider !== cu.id) && s3.customProvider(cu.id) === undefined && s3.getKey(cu.id) === undefined
);

// ---- refreshStoredModels: every load re-asks the providers; failures keep the stored list ----
const s4 = settings();
s4.setKey('opencode-go', 'KEY-R');
s4.setProviderModels('opencode-go', [{ id: 'old' }]);
const seen: string[] = [];
const probing = ((u: any) => {
  seen.push(String(u));

  return new Response(JSON.stringify({ data: [{ id: 'fresh' }] }), { status: 200 });
}) as any;
ok(
  'a successful refresh replaces the stored list',
  (await refreshStoredModels(s4, probing)) && s4.public().models.some((m) => m.id === 'fresh') && !s4.public().models.some((m) => m.id === 'old')
);
ok(
  'the refresh hit the right endpoints',
  seen.some((u) => u === `${OPENCODE_URL['opencode-go']}/models`)
);
const failing = (() => {
  throw new Error('offline');
}) as any;
ok('an unreachable provider keeps its stored list', !(await refreshStoredModels(s4, failing)) && s4.public().models.some((m) => m.id === 'fresh'));
const empty = (() => new Response(JSON.stringify({ data: [] }), { status: 200 })) as any;
ok('an empty reply keeps the stored list too', !(await refreshStoredModels(s4, empty)) && s4.public().models.length === 1);
s4.clearKey('opencode-go');
ok('a disconnected provider is not refreshed at all', !(await refreshStoredModels(s4, failing)) && s4.public().models.length === 0);
const s2 = settings(dir);
ok('state survives restart', s2.public().models.length === 2 && s2.public().keys['opencode-go'] === true && s2.getKey('opencode-go') === 'KEY-1');
ok('public settings never contain keys', !JSON.stringify(s2.public()).includes('KEY-'));
s2.clearKey('opencode-go');
ok(
  'disconnecting the last key leaves only keyless providers',
  s2.public().models.every((m) => m.provider === 'ollama')
);

// ---- model construction for the OpenCode gateways ----
const t = settings();
let msg = '';
try {
  await resolveModel('opencode-go:glm-5.3', t);
} catch (e: any) {
  msg = e.message;
}

ok('without a key, the error says what to do', /Not connected to OpenCode Go\. Sign in or add an API key/.test(msg));
t.setKey('opencode-go', 'KEY-3');
const m = await resolveModel('opencode-go:glm-5.3', t);
const cfg = (m as any)._defaultConfig;
ok(
  'with a key: OpenAI-compatible, Go gateway URL, the key, and a ses_ routing header',
  cfg.modelProvider === 'openai' &&
    cfg.model === 'glm-5.3' &&
    cfg.apiKey === 'KEY-3' &&
    cfg.configuration.baseURL === OPENCODE_URL['opencode-go'] &&
    /^ses_/.test(cfg.configuration.defaultHeaders['x-opencode-session'])
);
t.setKey('opencode', 'KEY-4');
ok('Zen uses its own gateway', ((await resolveModel('opencode:big-pickle', t)) as any)._defaultConfig.configuration.baseURL === OPENCODE_URL['opencode']);
// ---- variants reach the model kwargs through the per-provider adapter ----
ok('without a chosen variant, no variant kwarg is set', ((await resolveModel('opencode-go:glm-5.3', t)) as any)._defaultConfig.reasoningEffort === undefined);
t.setProviderModels('opencode-go', [{ id: 'glm-5.3', variants: ['low', 'high', 'max'] }]);
t.setVariant('opencode-go:glm-5.3', 'max');
ok(
  'a chosen variant becomes the reasoning_effort kwarg (xhigh/max pass through)',
  ((await resolveModel('opencode-go:glm-5.3', t)) as any)._defaultConfig.reasoningEffort === 'max'
);
ok(
  'the same model without a variant still resolves clean',
  ((await resolveModel('opencode:big-pickle', t)) as any)._defaultConfig.reasoningEffort === undefined
);
// ---- custom providers resolve like the gateways, minus the routing header ----
const cu2 = t.addCustomProvider('Solo', 'https://solo.example.com/v1', 'KEY-5');
t.setProviderModels(cu2.id, [{ id: 'solo-model', variants: ['low', 'high'] }]);
t.setVariant(`${cu2.id}:solo-model`, 'high');
const c1 = (await resolveModel(`${cu2.id}:solo-model`, t)) as any;
ok(
  'a custom provider resolves against its own base URL, with its own key',
  c1._defaultConfig.configuration.baseURL === 'https://solo.example.com/v1' &&
    c1._defaultConfig.apiKey === 'KEY-5' &&
    c1._defaultConfig.reasoningEffort === 'high' &&
    c1._defaultConfig.configuration.defaultHeaders === undefined
);
t.removeCustomProvider(cu2.id);
let msg2 = '';
try {
  await resolveModel(`${cu2.id}:solo-model`, t);
} catch (e: any) {
  msg2 = e.message;
}

ok('a model of a removed custom provider is unknown now', /Unknown provider/.test(msg2));
// ---- listCustomModels: GET {baseUrl}/models, bearer key, OpenAI-shaped parsing with variants ----
let curl = '';
let cinit: any;
const cresp = ((u: any, init: any) => {
  curl = String(u);
  cinit = init;

  return new Response(JSON.stringify({ data: [{ id: 'a' }, { id: 'a', capabilities: { reasoning: { effort: ['high', 'low'] } } }, { id: 'b' }] }), {
    status: 200
  });
}) as any;
const cl = await listCustomModels('https://solo.example.com/v1/', 'KEY-5', cresp);
ok(
  'listCustomModels hits {baseUrl}/models (slash stripped) with a bearer header',
  curl === 'https://solo.example.com/v1/models' && cinit.headers.authorization === 'Bearer KEY-5'
);
ok('listCustomModels dedupes and keeps variants', JSON.stringify(cl) === JSON.stringify([{ id: 'a', variants: ['low', 'high'] }, { id: 'b' }]));
const cerr = await listCustomModels('https://solo.example.com/v1', 'KEY-5', (() => {
  throw new Error('offline');
}) as any).then(
  () => null,
  (e) => e as ProviderError
);
ok('an unreachable custom endpoint reports it', cerr instanceof ProviderError && /Could not reach/.test(cerr.message));
// ---- the gateway wrapper drops message names, nothing else ----
let sent: any;
const strip = createStripMessageNamesFetch((async (_u: any, init: any) => {
  sent = init.body;

  return new Response('{}');
}) as any);
await strip('http://x', {
  method: 'POST',
  body: JSON.stringify({
    model: 'm',
    messages: [
      { role: 'tool', name: 'ls', tool_call_id: 'c', content: 'a' },
      { role: 'user', content: 'hi', name: 'bob' }
    ]
  })
});
sent = JSON.parse(sent);
ok(
  'gateway wrapper removes message names but keeps ids and content',
  sent.model === 'm' && sent.messages.every((m: any) => !('name' in m)) && sent.messages[0].tool_call_id === 'c' && sent.messages[1].content === 'hi'
);
await strip('http://x', { method: 'POST', body: 'not json' });
ok('non-JSON bodies pass through untouched', sent === 'not json');
console.log(`\n${n} checks passed`);
process.exit(0);
