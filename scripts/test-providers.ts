// Connecting providers: model listing per provider (mocked fetch), settings behaviour, OpenCode gateway setup.
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ProviderError, OPENCODE_URL, listModels, sessionHeader, stripMessageNames } from '../src/main/agent/providers'
import { resolveModel } from '../src/main/agent/models'
import { Settings } from '../src/main/settings'

let n = 0
const ok = (name: string, cond: unknown) => (assert.ok(cond, name), n++, console.log('  ok', name))
const cipher = { available: () => true, encrypt: (s: string) => Buffer.from(s).toString('base64'), decrypt: (b: string) => Buffer.from(b, 'base64').toString() }

// ---- listModels: right URL, right auth header, right parsing ----
const calls: { url: string; headers: Record<string, string> }[] = []
const reply = (body: unknown, status = 200) => (async (url: any, init: any) => (calls.push({ url: String(url), headers: init?.headers ?? {} }), new Response(JSON.stringify(body), { status }))) as typeof fetch
const last = () => calls.at(-1)!

const ids = (ms: { id: string; variants?: string[] }[]) => ms.map((m) => m.id).join()

ok('anthropic: x-api-key + version header', ids(await listModels('anthropic', 'K', '', reply({ data: [{ id: 'b' }, { id: 'a' }] }))) === 'a,b' && last().headers['x-api-key'] === 'K' && !!last().headers['anthropic-version'])
ok('openai: bearer, embeddings/audio filtered', ids(await listModels('openai', 'K', '', reply({ data: [{ id: 'gpt-x' }, { id: 'text-embedding-3' }, { id: 'whisper-1' }] }))) === 'gpt-x' && last().headers['authorization'] === 'Bearer K')
const g = await listModels('google', 'K', '', reply({ models: [{ name: 'models/gemini-a', supportedGenerationMethods: ['generateContent'] }, { name: 'models/embed', supportedGenerationMethods: ['embedContent'] }] }))
ok('google: key in a header, not the URL; only chat-capable models', ids(g) === 'gemini-a' && last().headers['x-goog-api-key'] === 'K' && !last().url.includes('K'))
ok('openrouter: bearer', ids(await listModels('openrouter', 'K', '', reply({ data: [{ id: 'x/y' }] }))) === 'x/y' && last().url === 'https://openrouter.ai/api/v1/models')
const oc = await listModels('opencode-go', 'K', '', reply({ data: [{ id: 'glm-5.3' }, { id: 'glm-5.3' }] }))
ok('opencode-go: its own gateway, bearer key, ses_ routing header, deduped', ids(oc) === 'glm-5.3' && last().url === OPENCODE_URL['opencode-go'] + '/models' && last().headers['authorization'] === 'Bearer K' && /^ses_[0-9a-f]{12}[0-9A-Za-z]{14}$/.test(last().headers['x-opencode-session']))
const gv = await listModels('opencode-go', 'K', '', reply({
  data: [
    { id: 'glm-5.3', capabilities: { reasoning: { effort: ['max', 'low', 'high'] } } },
    { id: 'plain', capabilities: {} },
    { id: 'bare' }
  ]
}))
ok('opencode-go: reasoning effort levels become variants, sorted canonically', (gv.find((m) => m.id === 'glm-5.3')!.variants ?? []).join() === 'low,high,max')
ok('opencode-go: models without effort levels get no variants', !('variants' in gv.find((m) => m.id === 'plain')!) && !('variants' in gv.find((m) => m.id === 'bare')!))
ok('effort ids outside the canon sort alphabetically', (await listModels('opencode-go', 'K', '', reply({ data: [{ id: 'm', capabilities: { reasoning: { effort: ['turbo', 'high'] } } }] }))).at(0)!.variants!.join() === 'high,turbo')
await listModels('opencode', 'K', '', reply({ data: [] }))
ok('opencode (Zen): the other gateway', last().url === OPENCODE_URL['opencode'] + '/models')
ok('ollama: /api/tags on the given URL, no key', ids(await listModels('ollama', undefined, 'http://h:1/', reply({ models: [{ name: 'llama3' }] }))) === 'llama3' && last().url === 'http://h:1/api/tags')
const err = async (f: typeof fetch) => listModels('openai', 'bad', '', f).then(() => null, (e) => e as ProviderError)
const e401 = await err(reply({}, 401))
ok('401/403 means the key was rejected', e401 instanceof ProviderError && e401.rejected && (await err(reply({}, 403)))!.rejected)
ok('other failures are not "rejected"', !(await err(reply({}, 500)))!.rejected && !(await err((async () => { throw new Error('offline') }) as any))!.rejected)
ok('two sessions never share a routing id', sessionHeader()['x-opencode-session'] !== sessionHeader()['x-opencode-session'])

// ---- settings: no models until connected; models follow their provider ----
const dir = mkdtempSync(join(tmpdir(), 'pengy-prov-'))
const s = new Settings(dir, cipher)
ok('fresh install: no models, no active model', s.public().models.length === 0 && s.public().activeModel === '')
s.setKey('opencode-go', 'KEY-1')
s.setProviderModels('opencode-go', [{ id: 'glm-5.3', variants: ['low', 'high', 'max'] }, { id: 'deepseek-v4-pro' }])
ok('connecting adds the provider models and picks one', s.public().models.length === 2 && s.public().activeModel === 'opencode-go:glm-5.3')
ok('variants are stored with their model', (s.public().models.find((m) => m.id === 'glm-5.3')!.variants ?? []).join() === 'low,high,max')
s.setKey('anthropic', 'KEY-2')
s.setProviderModels('anthropic', [{ id: 'claude-x' }])
s.update({ activeModel: 'anthropic:claude-x' })
ok('models from several providers coexist', s.public().models.length === 3 && s.public().activeModel === 'anthropic:claude-x')
const bad = async (f: () => unknown) => { try { await f(); return false } catch { return true } }
s.setVariant('opencode-go:glm-5.3', 'high')
ok('a variant is chosen for one model', s.variantOf('opencode-go:glm-5.3') === 'high' && s.variantOf('opencode-go:deepseek-v4-pro') === '')
s.update({ activeModel: 'opencode-go:glm-5.3' })
ok('a variant is stored per model, not for the active one', s.public().activeVariants['opencode-go:glm-5.3'] === 'high')
ok('a variant the model does not offer is refused (and rejects loudly, so the UI surfaces it)', (await bad(() => s.setVariant('opencode-go:glm-5.3', 'turbo'))) && s.variantOf('opencode-go:glm-5.3') === 'high')
ok('a variant on a model without variants is refused', (await bad(() => s.setVariant('anthropic:claude-x', 'high'))) && s.variantOf('anthropic:claude-x') === '')
ok('an unknown model is refused too', await bad(() => s.setVariant('ghost:x', 'high')))
s.setVariant('opencode-go:glm-5.3', 'max')
s.setProviderModels('opencode-go', [{ id: 'glm-5.3', variants: ['low', 'high'] }])
ok('a variant that vanished on refresh is dropped', s.variantOf('opencode-go:glm-5.3') === '')
s.setVariant('opencode-go:glm-5.3', 'high')
s.setVariant('opencode-go:glm-5.3', '')
ok('setting "" clears the variant', s.variantOf('opencode-go:glm-5.3') === '')
s.setVariant('opencode-go:glm-5.3', 'high')
s.setProviderModels('opencode-go', [{ id: 'only-one' }])
ok('refreshing replaces only that provider', s.public().models.map((m) => m.id).sort().join() === 'claude-x,only-one')
ok('removing the model removes its variant', s.variantOf('opencode-go:glm-5.3') === '' && JSON.stringify(s.public().activeVariants) === '{}')
s.clearKey('anthropic')
ok('disconnecting removes its models and moves the active model', s.public().models.map((m) => m.provider).join() === 'opencode-go' && s.public().activeModel === 'opencode-go:only-one')
s.update({ models: [...s.public().models, { provider: 'openai', id: 'sneaky' }], activeModel: 'openai:sneaky' })
ok('a model of an unconnected provider cannot be added or selected', !s.public().models.some((m) => m.provider === 'openai') && s.public().activeModel === 'opencode-go:only-one')
s.setProviderModels('ollama', [{ id: 'llama3' }])
ok('ollama needs no key', s.public().models.some((m) => m.provider === 'ollama'))
const s2 = new Settings(dir, cipher)
ok('state survives restart', s2.public().models.length === 2 && s2.public().keys['opencode-go'] === true && s2.getKey('opencode-go') === 'KEY-1')
ok('public settings never contain keys', !JSON.stringify(s2.public()).includes('KEY-'))
s2.clearKey('opencode-go')
ok('disconnecting the last key leaves only keyless providers', s2.public().models.every((m) => m.provider === 'ollama'))

// ---- model construction for the OpenCode gateways ----
const t = new Settings(mkdtempSync(join(tmpdir(), 'pengy-prov-')), cipher)
let msg = ''
try { await resolveModel('opencode-go:glm-5.3', t) } catch (e: any) { msg = e.message }
ok('without a key, the error says what to do', /No API key saved for opencode-go/.test(msg))
t.setKey('opencode-go', 'KEY-3')
const m = await resolveModel('opencode-go:glm-5.3', t)
const cfg = (m as any)._defaultConfig
ok('with a key: OpenAI-compatible, Go gateway URL, the key, and a ses_ routing header', cfg.modelProvider === 'openai' && cfg.model === 'glm-5.3' && cfg.apiKey === 'KEY-3' && cfg.configuration.baseURL === OPENCODE_URL['opencode-go'] && /^ses_/.test(cfg.configuration.defaultHeaders['x-opencode-session']))
t.setKey('opencode', 'KEY-4')
ok('Zen uses its own gateway', ((await resolveModel('opencode:big-pickle', t)) as any)._defaultConfig.configuration.baseURL === OPENCODE_URL['opencode'])
// ---- variants reach the model kwargs through the per-provider adapter ----
ok('without a chosen variant, no variant kwarg is set', (await resolveModel('opencode-go:glm-5.3', t) as any)._defaultConfig.reasoningEffort === undefined)
t.setProviderModels('opencode-go', [{ id: 'glm-5.3', variants: ['low', 'high', 'max'] }])
t.setVariant('opencode-go:glm-5.3', 'max')
ok('a chosen variant becomes the reasoning_effort kwarg (xhigh/max pass through)', (await resolveModel('opencode-go:glm-5.3', t) as any)._defaultConfig.reasoningEffort === 'max')
ok('the same model without a variant still resolves clean', (await resolveModel('opencode:big-pickle', t) as any)._defaultConfig.reasoningEffort === undefined)
// ---- the gateway wrapper drops message names, nothing else ----
let sent: any
const realFetch = globalThis.fetch
globalThis.fetch = (async (_u: any, init: any) => ((sent = init.body), new Response('{}'))) as any
await stripMessageNames('http://x', { method: 'POST', body: JSON.stringify({ model: 'm', messages: [{ role: 'tool', name: 'ls', tool_call_id: 'c', content: 'a' }, { role: 'user', content: 'hi', name: 'bob' }] }) })
sent = JSON.parse(sent)
ok('gateway wrapper removes message names but keeps ids and content', sent.model === 'm' && sent.messages.every((m: any) => !('name' in m)) && sent.messages[0].tool_call_id === 'c' && sent.messages[1].content === 'hi')
await stripMessageNames('http://x', { method: 'POST', body: 'not json' })
ok('non-JSON bodies pass through untouched', sent === 'not json')
globalThis.fetch = realFetch
console.log(`\n${n} checks passed`)
process.exit(0)
