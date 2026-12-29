// The two kinds of model key that are not the person's stored ones: a key a Desktop lends for the turn a chat runs, and a model the
// operator provides, whose authorisation is asked for each request.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import type { IncomingMessage } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LentKeys } from '@mempengy/core/container/control/lent-keys';
import { gatewayUrl, CHAT_HEADER } from '@mempengy/core/container/protocol';
import { runAsOwner } from '@mempengy/core/ownership';
import { openSettings } from '@mempengy/core/container/control/user-settings';
import { loadManagedModels, type ManagedModelProvider } from '@mempengy/server/managed-models';
import type { ModelLend } from '@mempengy/shared/model-lend';
import { joinContainer, listen, startControlPlane, testCipher } from '../support/control-plane';
import { fieldOf } from '../support/field';

const LENT: ModelLend = { providerId: 'openai', key: 'sk-lent-for-this-turn-123456', kind: 'apiKey', model: 'desktop-openai:gpt-5' };

test('a lent key is held while its chat runs, and not after, and not for long when the chat never starts', async () => {
  const keys = new LentKeys(async (_owner, chat) => (chat === 'worker' ? 'chat' : undefined), 50);
  keys.grant('alice', 'chat', LENT);
  assert.equal(await fieldOf(keys.keyOf('alice', 'chat', 'openai'), 'key'), LENT.key);
  assert.equal(await keys.keyOf('alice', 'chat', 'anthropic'), undefined);
  assert.equal(await keys.keyOf('bob', 'chat', 'openai'), undefined);
  assert.equal(await keys.keyOf('alice', 'other', 'openai'), undefined);
  keys.takeRunning('alice', ['chat']);
  // A chat this one started uses its key, and keeps it while it runs itself.
  assert.equal(await fieldOf(keys.keyOf('alice', 'worker', 'openai'), 'key'), LENT.key);
  keys.takeRunning('alice', ['worker']);
  assert.equal(await keys.keyOf('alice', 'chat', 'openai'), undefined);
  assert.equal(await fieldOf(keys.keyOf('alice', 'worker', 'openai'), 'key'), LENT.key);
  keys.takeRunning('alice', []);
  assert.equal(await keys.keyOf('alice', 'worker', 'openai'), undefined);
  keys.grant('alice', 'never', LENT);
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.equal(await keys.keyOf('alice', 'never', 'openai'), undefined);
});

test('a key lent again while its chat runs lasts as long as the chat, though no new status comes', async () => {
  const keys = new LentKeys(async (_owner, chat) => (chat === 'worker' ? 'chat' : undefined), 50);
  const keyOf = async (chat: string) => {
    const found = await keys.keyOf('alice', chat, 'openai');

    return found?.key;
  };

  keys.grant('alice', 'chat', LENT);
  keys.takeRunning('alice', ['chat', 'worker']);
  // A message sent during the turn, and a chat that asks for its first key when it was already reported as running.
  keys.grant('alice', 'chat', LENT);
  assert.equal(await keyOf('worker'), LENT.key);
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.deepEqual([await keyOf('chat'), await keyOf('worker')], [LENT.key, LENT.key]);
  keys.takeRunning('alice', []);
  assert.deepEqual([await keyOf('chat'), await keyOf('worker')], [undefined, undefined]);
});

test('a key that comes just before a turn ends is there for the next one', async () => {
  const keys = new LentKeys(undefined, 50);
  keys.grant('alice', 'chat', LENT);
  keys.takeRunning('alice', ['chat']);
  keys.grant('alice', 'chat', LENT);
  keys.takeRunning('alice', []);
  assert.equal(await fieldOf(keys.keyOf('alice', 'chat', 'openai'), 'key'), LENT.key);
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.equal(await keys.keyOf('alice', 'chat', 'openai'), undefined);
});

test('a window’s message brings the key, which serves that chat’s requests to its provider’s own host and nothing else', async () => {
  const plane = await startControlPlane('lent', {
    // The provider's real name resolves to nothing here, so a request that is let through says it could not be looked up.
    addresses: { allowedInternalHosts: ['127.0.0.1'], resolve: async () => [] }
  });
  // A stored key of the same provider is never used in the lent one's place.
  await plane.documents.update('alice', (files) => void openSettings(files, testCipher).setKey('openai', 'sk-stored-openai-key'));
  const alice = await joinContainer(plane, 'alice');
  const chat = await runAsOwner('alice', () =>
    plane.stores.threads.create({
      title: 'Chat',
      titleSource: 'user',
      workspace: null,
      model: LENT.model,
      projectId: null,
      parentId: null,
      workspaceId: null,
      mode: 'work',
      permission: null,
      sandbox: null
    })
  );
  const ask = async (target: string, chatId = chat.id) => {
    const path = new URL(gatewayUrl(plane.url, 'provider', 'desktop-openai', target)).pathname;
    const answer = await alice.request(path, { method: 'POST', headers: { [CHAT_HEADER]: chatId }, body: '{"model":"gpt-5"}' });

    return { status: answer.status, text: await answer.text() };
  };

  const real = 'https://api.openai.com/v1/responses';
  const before = await ask(real);
  assert.equal(before.status, 403);
  assert.match(before.text, /your own model key/);

  const answered = plane.answer({ ownerId: 'alice', senderId: 'window', channel: 'agent:send', args: [chat.id, 'hello', []], lend: LENT });
  answered.catch(() => undefined);
  await new Promise((resolve) => setTimeout(resolve, 100));
  const sent = await ask(real);
  assert.match(sent.text, /api\.openai\.com could not be looked up/);
  assert.equal(await fieldOf(ask('http://127.0.0.1:9/v1/responses'), 'status'), 403, 'nowhere else');
  assert.equal(await fieldOf(ask(real, 'no-such-chat'), 'status'), 403);
  assert.ok(!sent.text.includes('sk-lent'));
});

async function startManaged(database: string) {
  const calls: { url: string; headers: IncomingMessage['headers']; body: string }[] = [];
  const state = { status: 200 };
  const vendor = await listen((incoming, response) => {
    let body = '';
    incoming.on('data', (chunk) => (body += chunk));
    incoming.on('end', () => {
      calls.push({ url: incoming.url!, headers: incoming.headers, body });
      response.writeHead(state.status, { 'content-type': 'application/json' });
      response.end(state.status === 200 ? '{"usage":{"prompt_tokens":4,"completion_tokens":2}}' : '{"error":{"message":"quota of team 7"}}');
    });
  });
  const dir = await mkdtemp(join(tmpdir(), 'pengy-managed-'));
  await writeFile(
    join(dir, 'authorizer.mjs'),
    `export default () => ({ authorize: async ({ model, user }) => model.id !== 'denied' && user.id === 'alice'
      ? { allowed: true, headers: { Authorization: 'Bearer hook-token-123456' }, cacheTtlSeconds: 0 } : { allowed: false, cacheTtlSeconds: 0 } });`
  );
  await writeFile(
    join(dir, 'providers.yaml'),
    `version: 1
modelAuthorizers:
  company:
    module: ./authorizer.mjs
providers:
  - id: company
    name: Company
    protocol: openai-compatible
    baseUrl: ${vendor.url}/v1
    headers:
      X-Organization: research
    authorizer: company
    models:
      - { id: allowed, model: upstream-model, name: Allowed }
      - { id: plain, model: plain-upstream, name: Plain, capabilities: { tools: false } }
      - { id: denied, model: other, name: Denied }
`
  );
  const providers: ManagedModelProvider[] = await loadManagedModels(join(dir, 'providers.yaml'));
  await rm(dir, { recursive: true, force: true });
  const plane = await startControlPlane(database, { managedProviders: providers });
  const alice = await joinContainer(plane, 'alice');
  const bob = await joinContainer(plane, 'bob');
  const ask = async (body: object, { path = '/v1/chat/completions', method = 'POST', who = alice } = {}) => {
    const { pathname, search } = new URL(gatewayUrl(plane.url, 'provider', 'company', `${vendor.url}${path}`));
    const answer = await who.request(`${pathname}${search}`, {
      method,
      headers: { 'content-type': 'application/json', 'x-user-id': 'someone-else', authorization: who.headers.authorization },
      ...(method === 'GET' ? {} : { body: JSON.stringify(body) })
    });

    return { status: answer.status, text: await answer.text() };
  };

  return { plane, calls, state, ask, bob };
}

test('a managed model is asked with the operator’s headers, for who may use it, and recorded under its configured name', async () => {
  const { plane, calls, ask, bob } = await startManaged('lent');
  assert.equal(await fieldOf(ask({ model: 'upstream-model', messages: [] }), 'status'), 200);
  const [call] = calls;
  assert.equal(call.headers.authorization, 'Bearer hook-token-123456');
  assert.equal(call.headers['x-organization'], 'research');
  assert.equal(call.headers['x-user-id'], undefined, 'the container’s own headers do not reach the operator’s service');
  const rows = await runAsOwner('alice', () => plane.appDb.selectFrom('token_usage').selectAll().execute());
  assert.deepEqual([rows[0].provider, rows[0].model, Number(rows[0].input)], ['company', 'allowed', 4]);

  for (const [body, options, message] of [
    [{ model: 'other' }, {}, /access denied/],
    [{ model: 'not-configured' }, {}, /Unknown managed model/],
    [{ model: 'plain-upstream', tools: [{ type: 'function' }] }, {}, /does not support tools/],
    [{}, {}, /names no model/],
    [{ model: 'upstream-model' }, { path: '/v1/files' }, /chat only/],
    [{ model: 'upstream-model' }, { path: '/v1/chat/completions?override=1' }, /chat only/],
    [{ model: 'upstream-model' }, { method: 'GET' }, /chat only/],
    [{ model: 'upstream-model' }, { who: bob }, /access denied/]
  ] as const) {
    const refused = await ask(body, options);
    assert.equal(refused.status, 403);
    assert.match(refused.text, message);
  }

  assert.equal(calls.length, 1);
});

test('the errors of the operator’s service are not passed on', async () => {
  const { state, ask } = await startManaged('lent');
  state.status = 429;
  const answer = await ask({ model: 'upstream-model' });
  assert.equal(answer.status, 429);
  assert.equal(answer.text, '{"error":{"message":"Managed provider request failed (429)","type":"upstream_error"}}');
});

test('a change of the settings keeps the models of the providers that are connected', async () => {
  const plane = await startControlPlane('lent');
  await plane.documents.update('alice', (files) => {
    const settings = openSettings(files, testCipher);
    settings.setKey('openai', 'sk-stored-openai-key');
    settings.setProviderModels('openai', [{ id: 'gpt-5' }]);
  });
  await plane.documents.update('alice', (files) => void openSettings(files, testCipher).setDisabledSkills(['some-skill']));
  const settings = openSettings(await plane.documents.read('alice'), testCipher);
  assert.deepEqual(
    settings.public().models.map((model) => `${model.provider}:${model.id}`),
    ['openai:gpt-5']
  );
});
