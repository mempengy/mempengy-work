// Settings, connectors and providers as one user's own objects: read again in place, closed, and never another user's.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { BaseLanguageModel } from '@langchain/core/language_models/base';
import { McpManager } from '@mempengy/core/agent/mcp/mcp';
import { OpenAIProvider, ProviderAuthManager, ProviderRegistry, type DeviceCodeFlowConfig, type ModelProvider } from '@mempengy/core/agent/providers';
import { runAsOwner } from '@mempengy/core/ownership';
import { PluginManager } from '@mempengy/core/plugins';
import { Settings, type Cipher } from '@mempengy/core/settings';
import { SkillStore } from '@mempengy/core/skills';
import { createUsageRecorder } from '@mempengy/core/usage';
import { DatabaseUsage } from '@mempengy/core/data/database/usage';
import { chatAccessFor, carryingLend, TurnKeys } from '@mempengy/server/turn-keys';
import type { ProviderAuthState, ProviderUsage } from '@mempengy/shared/ipc';
import type { ModelLend } from '@mempengy/shared/model-lend';
import { createTestDb, migrateDatabase, wrapTestDb } from '../support/db-fixture';

const cipher: Cipher = {
  available: () => true,
  encrypt: (plainText) => Buffer.from(plainText).toString('base64'),
  decrypt: (encrypted) => Buffer.from(encrypted, 'base64').toString()
};

const scratch = (name: string) => mkdtempSync(join(tmpdir(), `pengy-${name}-`));

/** One provider object that two users' registries share, as operator-managed providers are. */
function sharedProvider(extra: Partial<ModelProvider> = {}): ModelProvider {
  return {
    meta: {
      id: 'shared',
      label: 'Shared',
      mark: 'Sh',
      auth: [{ kind: 'apiKey', hint: '' }],
      isShareable: false,
      supportsToolResultImages: false,
      supportsUsageLimits: true
    },
    listModels: async () => [],
    createChatModel: async () => ({}) as BaseLanguageModel,
    supportsModality: () => false,
    getContextWindow: () => 1,
    getUsageLimits: async (context) => ({
      providerId: 'shared',
      source: 'api',
      updatedAt: Date.now(),
      note: context.apiKey,
      windows: []
    }),
    ...extra
  };
}

function userOf(provider: ModelProvider) {
  const settings = new Settings(scratch('user'), cipher, undefined, () => [provider.meta]);
  const registry = new ProviderRegistry(settings, { providers: [provider] });

  return { settings, registry };
}

test('settings changed by another server are read again in place, and said once', () => {
  const dir = scratch('reload');
  const held = new Settings(dir, cipher);
  held.sessionModel = () => 'lent:model';
  let changes = 0;
  let writes = 0;
  held.changed.on(() => changes++);
  held.persisted.on(() => writes++);

  held.reload();
  assert.equal(changes, 0, 'nothing differs');

  const other = new Settings(dir, cipher);
  other.setInstructions('Be brief.');
  other.setDisabledSkills(['user:one']);
  other.featureSecrets('web').set('brave', 'search-key');
  other.addCustomProvider('Local', 'http://localhost:1234', 'custom-key');
  held.reload();

  assert.equal(held.instructions, 'Be brief.');
  assert.deepEqual(held.disabledSkills, ['user:one']);
  assert.equal(held.featureSecrets('web').get('brave'), 'search-key');
  assert.equal(held.customProviders.length, 1);
  assert.equal(held.getKey(held.customProviders[0].id), 'custom-key');
  assert.equal(held.activeModel, 'lent:model');
  assert.equal(changes, 1);
  assert.equal(writes, 0);

  // What this object writes next keeps what it read: its parts still hold the same state.
  held.setProfile({ userName: 'Sam' });
  assert.equal(JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8')).instructions, 'Be brief.');
});

test('a file that is half written or gone wipes nothing', () => {
  const dir = scratch('half');
  const held = new Settings(dir, cipher);
  held.setInstructions('Keep me.');
  held.featureSecrets('web').set('brave', 'search-key');
  let changes = 0;
  held.changed.on(() => changes++);

  writeFileSync(join(dir, 'settings.json'), '{"instructions": "cu');
  writeFileSync(join(dir, 'secrets.json'), '');
  held.reload();
  rmSync(join(dir, 'settings.json'));
  rmSync(join(dir, 'secrets.json'));
  held.reload();

  assert.equal(held.instructions, 'Keep me.');
  assert.equal(held.featureSecrets('web').get('brave'), 'search-key');
  assert.equal(changes, 0);
});

/** A minimal MCP server that records who initialised it. */
async function toolServer() {
  const sessions: string[] = [];
  const server = createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) {
      body += chunk;
    }

    if (request.method !== 'POST') {
      response.writeHead(405).end();

      return;
    }

    const message = JSON.parse(body);
    if (message.id === undefined) {
      response.writeHead(202).end();

      return;
    }

    if (message.method === 'initialize') {
      sessions.push(request.url!);
    }

    const result =
      message.method === 'initialize'
        ? { protocolVersion: message.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'docs', version: '1' } }
        : { tools: [{ name: 'read', description: 'Read', inputSchema: { type: 'object', properties: {} } }] };
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const close = () => {
    server.closeAllConnections();
    server.close();
  };

  return { origin, sessions, close };
}

test('a reload of connectors keeps the connections that did not change', async () => {
  const service = await toolServer();
  const file = join(scratch('mcp'), 'mcp.json');
  const write = (servers: Record<string, string>) =>
    writeFileSync(
      file,
      JSON.stringify({ mcpServers: Object.fromEntries(Object.entries(servers).map(([name, path]) => [name, { url: service.origin + path }])) })
    );
  write({ kept: '/kept', moved: '/before' });
  let revision = 1;
  const manager = new McpManager(file, { extra: () => ({ plugged: { url: `${service.origin}/plugin`, plugin: 'Plugin', revision } }) });
  const connect = async () => {
    service.sessions.length = 0;
    const tools = await manager.tools();

    return { opened: [...service.sessions].sort(), tools: tools.map((tool) => tool.name).sort() };
  };

  try {
    const first = await connect();
    assert.deepEqual(first.opened, ['/before', '/kept', '/plugin']);

    write({ kept: '/kept', moved: '/after' });
    await manager.reload();
    const moved = await connect();
    assert.deepEqual(moved.opened, ['/after']);
    assert.deepEqual(moved.tools, ['kept_read', 'moved_read', 'plugged_read']);
    assert.ok(manager.status.every((entry) => entry.ok));

    revision = 2;
    await manager.reload();
    const updated = await connect();
    assert.deepEqual(updated.opened, ['/plugin'], 'an updated plugin is started again');

    for (const broken of [() => writeFileSync(file, '{"mcpServers": {'), () => rmSync(file)]) {
      broken();
      await manager.reload();
      assert.deepEqual(await connect(), { opened: [], tools: ['kept_read', 'moved_read', 'plugged_read'] });
    }

    write({ kept: '/kept', moved: '/after' });
    await manager.reconnect();
    const reconnected = await connect();
    assert.deepEqual(reconnected.opened, ['/after', '/kept', '/plugin']);
  } finally {
    await manager.close();
    service.close();
  }
});

test('a reload of connectors reads the sign-ins another server saved', async () => {
  const dir = scratch('sign-ins');
  const file = join(dir, 'mcp.json');
  writeFileSync(file, JSON.stringify({ mcpServers: { docs: { url: 'https://example.invalid/mcp', auth: { type: 'oauth' } } } }));
  const manager = new McpManager(file, { cipher });
  assert.equal(manager.configured()[0].signedIn, false);

  writeFileSync(join(dir, 'mcp-oauth.json'), cipher.encrypt(JSON.stringify({ docs: { tokens: { access_token: 'token' } } })));
  await manager.reload();
  assert.equal(manager.configured()[0].signedIn, true);

  rmSync(join(dir, 'mcp-oauth.json'));
  await manager.reload();
  assert.equal(manager.configured()[0].signedIn, true);
});

test('two users refreshing at once through one provider object each get their own token', async () => {
  const refreshed: string[] = [];
  const provider = sharedProvider({
    refreshCredential: async (credential) => {
      refreshed.push(credential.refreshToken!);
      await new Promise((resolve) => setTimeout(resolve, 10));

      return { accessToken: `new-for-${credential.refreshToken}`, expiresAt: Date.now() + 3_600_000 };
    }
  });
  const users = ['alice', 'bob'].map((name) => {
    const user = userOf(provider);
    user.settings.setCredential('shared', { kind: 'oauth', accessToken: 'old', refreshToken: name, expiresAt: 0 });

    return user;
  });
  const [alice, bob] = users;

  const pending = Promise.all(users.map((user) => user.registry.getUsageLimits('shared', { force: true })));
  assert.ok(alice.registry.isBusy() && bob.registry.isBusy());
  const limits = await pending;

  assert.deepEqual(refreshed.sort(), ['alice', 'bob']);
  assert.deepEqual(
    limits.map((usage) => usage?.note),
    ['new-for-alice', 'new-for-bob']
  );
  assert.equal(alice.settings.getKey('shared'), 'new-for-alice');
  assert.equal(bob.settings.getKey('shared'), 'new-for-bob');
  assert.equal(alice.registry.isBusy(), false);
});

test('a closed registry is heard by nobody, and a refresh already sent still saves its token', async () => {
  let finish: (() => void) | undefined;
  const provider = sharedProvider({
    refreshCredential: () => new Promise((resolve) => (finish = () => resolve({ accessToken: 'rotated', expiresAt: 0 })))
  });
  const { settings, registry } = userOf(provider);
  settings.setCredential('shared', { kind: 'oauth', accessToken: 'old', refreshToken: 'refresh', expiresAt: 0 });
  const heard: ProviderUsage[] = [];
  registry.onUsage((usage) => heard.push(usage));

  const pending = registry.getUsageLimits('shared', { force: true });
  await new Promise((resolve) => setImmediate(resolve));
  registry.dispose();
  assert.equal(registry.isBusy(), true);
  finish!();
  await pending;

  assert.equal(settings.getKey('shared'), 'rotated');
  assert.deepEqual(heard, []);
  assert.equal(registry.isBusy(), false);
});

const flow: DeviceCodeFlowConfig = { deviceAuthorizationUrl: 'https://auth.invalid/device', tokenUrl: 'https://auth.invalid/token', clientId: 'app' };

function signingIn(provider: ModelProvider, userCode: string) {
  const user = userOf(provider);
  const auth = new ProviderAuthManager(user.settings, user.registry, {
    fetch: async (input) =>
      String(input).endsWith('/device')
        ? // oxlint-disable-next-line id-denylist -- field names of RFC 8628
          Response.json({ device_code: `device-${userCode}`, user_code: userCode, verification_uri: 'https://auth.invalid/enter', interval: 60 })
        : Response.json({ error: 'authorization_pending' }, { status: 400 })
  });
  const heard: ProviderAuthState[] = [];
  auth.onStateChange((state) => heard.push(state));

  return { auth, heard };
}

test("a sign-in belongs to one user's manager, which can be closed while it waits", async () => {
  const provider = sharedProvider({ deviceCodeFlow: flow });
  const alice = signingIn(provider, 'ALICE-CODE');
  const bob = signingIn(provider, 'BOB-CODE');

  await alice.auth.startDeviceAuth('shared');
  assert.equal(alice.auth.isBusy(), true);
  assert.equal(bob.auth.isBusy(), false);
  assert.equal(bob.auth.getState('shared').status, 'idle');

  await bob.auth.startDeviceAuth('shared');
  bob.auth.cancel();
  assert.equal(alice.auth.getState('shared').status, 'pending');
  assert.doesNotMatch(JSON.stringify(alice.heard), /BOB-CODE/);
  assert.doesNotMatch(JSON.stringify(bob.heard), /ALICE-CODE/);

  alice.auth.dispose();
  assert.equal(alice.auth.isBusy(), false);
  await assert.rejects(alice.auth.startDeviceAuth('shared'));
});

test('a sign-in still starting when the manager is closed does not begin', async () => {
  const alice = signingIn(sharedProvider({ deviceCodeFlow: flow }), 'LATE-CODE');
  const starting = alice.auth.startDeviceAuth('shared');
  assert.equal(alice.auth.isBusy(), true);
  alice.auth.dispose();
  await assert.rejects(starting);
  assert.equal(alice.auth.isBusy(), false);
  assert.equal(alice.auth.getState('shared').status, 'idle');
});

test('a provider object that every user shares remembers nobody’s limits', async () => {
  const provider = new OpenAIProvider({ isShared: true });
  const heard: ProviderUsage[] = [];
  await provider.listModels({
    apiKey: 'alice-key',
    fetch: async () => Response.json({}, { headers: { 'x-ratelimit-limit-tokens': '100', 'x-ratelimit-remaining-tokens': '1' } }),
    onUsage: (usage) => heard.push(usage)
  });

  assert.equal(heard.length, 1, 'the caller is told');
  const remembered = await provider.getUsageLimits();
  assert.deepEqual(remembered?.windows, []);
});

test("each user's view of the skills has their own switches over one folder", () => {
  const unused = { getWorkspace: () => null, getDisabled: () => [], setDisabled: () => assert.fail('not a user') };
  const skills = new SkillStore(join(scratch('skills'), 'skills'), unused);
  const viewFor = () => {
    let disabled: string[] = [];

    return skills.forUser({ getWorkspace: () => null, getDisabled: () => disabled, setDisabled: (ids) => (disabled = ids) });
  };

  const alice = viewFor();
  const bob = viewFor();
  let changes = 0;
  skills.changed.on(() => changes++);

  alice.create('notes', 'Write notes', 'Steps.');
  alice.toggle('user:notes', false);

  assert.equal(alice.list()[0].enabled, false);
  assert.equal(bob.list()[0].enabled, true);
  assert.equal(skills.list()[0].enabled, true);
  assert.equal(bob.changed, skills.changed);
  assert.equal(changes, 2);
});

test('a plugin one user looked at cannot be seen, confirmed or discarded by another', async () => {
  const dir = scratch('plugins');
  const market = { name: 'market', source: { type: 'github', repo: 'owner/market' }, addedAt: 1, updatedAt: 1 };
  writeFileSync(join(dir, 'state.json'), JSON.stringify({ marketplaces: [market], installed: [] }));
  const plugins = new PluginManager(dir);
  const skill = join(dir, 'marketplaces', 'market', 'repo', 'tool', 'skills', 'do');
  mkdirSync(skill, { recursive: true });
  writeFileSync(join(skill, 'SKILL.md'), '---\nname: do\ndescription: "Do it"\n---\n');
  writeFileSync(join(dir, 'marketplaces', 'market', 'marketplace.json'), JSON.stringify({ name: 'market', plugins: [{ name: 'tool', source: './tool' }] }));

  const preview = await runAsOwner('alice', () => plugins.inspect('tool@market'));
  await runAsOwner('bob', async () => {
    assert.equal(plugins.stagedPreview('tool@market'), null);
    await assert.rejects(plugins.install('tool@market', preview.fingerprint));
    plugins.discard('tool@market');
  });
  await runAsOwner('alice', async () => {
    assert.deepEqual(plugins.stagedPreview('tool@market'), preview);
    await plugins.install('tool@market', preview.fingerprint);
  });
  assert.ok(existsSync(join(dir, 'installed', 'market__tool', 'skills', 'do', 'SKILL.md')));
  plugins.dispose();
});

const lendOf = (key: string): ModelLend => ({ providerId: 'openai', key, kind: 'apiKey', model: 'desktop-openai:gpt-5' });

test("a user cannot attach a key to another user's chat, or run on the key it holds", async () => {
  const keys = new TurnKeys();
  const access = chatAccessFor(keys, { lastModelOf: () => 'desktop-openai:gpt-5', isLentModel: () => true });
  const asLender = (ownerId: string, key: string) => runAsOwner(ownerId, () => carryingLend(lendOf(key), () => access.adopt('alices-chat')));

  await asLender('alice', 'alice-key');
  await runAsOwner('bob', async () => {
    assert.equal(keys.keyOf('alices-chat', 'openai'), undefined);
    assert.equal(keys.modelOf('alices-chat'), undefined);
  });

  await asLender('bob', 'bob-key');
  assert.equal(
    runAsOwner('alice', () => keys.keyOf('alices-chat', 'openai')?.key),
    'alice-key'
  );
  assert.equal(keys.keyOf('alices-chat', 'openai'), undefined, 'work nobody is acting for takes no signed-in user’s key');

  keys.release('alices-chat');
  await asLender('bob', 'bob-key');
  assert.equal(
    runAsOwner('alice', () => keys.lendOf('alices-chat')),
    undefined
  );
});

test('a usage row is the owner the recorder was made for, or else whoever is acting', async () => {
  const db = createTestDb();
  migrateDatabase(db);
  const usage = new DatabaseUsage(wrapTestDb(db));
  const finish = async (recorder: ReturnType<typeof createUsageRecorder>, runId: string) => {
    await recorder.handleChatModelStart!({} as never, [], runId, undefined, undefined, undefined, { thread_id: runId });
    await recorder.handleLLMEnd!({ generations: [] }, runId);
  };

  await finish(createUsageRecorder(usage, 'openai', 'gpt', 'alice'), 'bound-with-nobody-acting');
  await runAsOwner('bob', () => finish(createUsageRecorder(usage, 'openai', 'gpt', 'alice'), 'bound-while-bob-acts'));
  await runAsOwner('bob', () => finish(createUsageRecorder(usage, 'openai', 'gpt'), 'unbound'));

  const callsOf = (ownerId: string) =>
    runAsOwner(ownerId, async () => {
      const report = await usage.daily(1, { timeZone: 'UTC' });

      return report.models.reduce((calls, model) => calls + model.calls, 0);
    });
  assert.deepEqual([await callsOf('alice'), await callsOf('bob'), await callsOf('local')], [2, 1, 0]);
});
