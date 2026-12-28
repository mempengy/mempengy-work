import { it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { storageRegistry } from '@mempengy/core/storage';
import { EventHub } from '@mempengy/core/platform';
import { startHttpServer } from '@mempengy/server/http-server';
import { KeyLender, type LocalKey } from '@mempengy/core/remote/key-lender';
import { RemoteManager } from '@mempengy/core/remote/manager';
import { RemoteHosts } from '@mempengy/core/remote/hosts';
import { SecretStore } from '@mempengy/core/settings/secrets';
import { OpenAIProvider } from '@mempengy/core/agent/providers/openai';
import { encodePlaceId } from '@mempengy/shared/place-id';
import { chatAccessFor, TurnKeys } from '@mempengy/server/turn-keys';
import type { DesktopKeys } from '@mempengy/server/byok';

const LOCAL_KEY: LocalKey = { key: 'local-secret', kind: 'apiKey' };
const MODEL = 'desktop-openai:gpt-5';

function createLender(options: { localKey?: LocalKey } = {}) {
  let localKey: LocalKey | undefined = 'localKey' in options ? options.localKey : LOCAL_KEY;
  const lender = new KeyLender(() => localKey);

  return { lender, setLocalKey: (key: LocalKey | undefined) => void (localKey = key) };
}

it('a call carries nothing until the person chooses a lent model, and then the key as it is on this computer at that moment', () => {
  const { lender, setLocalKey } = createLender();
  assert.equal(lender.lendFor('cloud'), undefined);

  lender.noteSelection('cloud', MODEL);
  assert.deepEqual(lender.lendFor('cloud'), { providerId: 'openai', key: 'local-secret', kind: 'apiKey', model: MODEL });

  setLocalKey({ key: 'changed-secret', kind: 'oauth' });
  assert.deepEqual(lender.lendFor('cloud'), { providerId: 'openai', key: 'changed-secret', kind: 'oauth', model: MODEL });
});

it('a lent model whose key is gone from this computer holds the call back instead of letting the cloud pick another model', () => {
  const { lender, setLocalKey } = createLender();
  lender.noteSelection('cloud', MODEL);
  setLocalKey(undefined);
  assert.throws(() => lender.lendFor('cloud'), /openai key is not on this computer/);
});

it('choosing a model the cloud lists itself, or none, ends the lending', () => {
  const { lender } = createLender();
  lender.noteSelection('cloud', MODEL);
  lender.noteSelection('cloud', 'openai:gpt-5');
  assert.equal(lender.lendFor('cloud'), undefined);

  lender.noteSelection('cloud', MODEL);
  lender.noteSelection('cloud', undefined);
  assert.equal(lender.lendFor('cloud'), undefined);
  lender.noteSelection('other-cloud', MODEL);
  assert.equal(lender.lendFor('cloud'), undefined, 'a choice belongs to its cloud');
});

it('a variant goes with the model it was chosen for, and is kept while the same model stays chosen', () => {
  const { lender } = createLender();
  lender.noteSelection('cloud', MODEL, 'high');
  assert.equal(lender.lendFor('cloud')?.variant, 'high');
  lender.noteSelection('cloud', MODEL);
  assert.equal(lender.lendFor('cloud')?.variant, 'high', 'choosing the model again keeps its variant');
  lender.noteVariant('cloud', 'desktop-openai:other', 'low');
  assert.equal(lender.lendFor('cloud')?.variant, 'high', "a variant of another model is not this one's");
  lender.noteVariant('cloud', MODEL, '');
  assert.equal(lender.lendFor('cloud')?.variant, undefined);
  lender.noteSelection('cloud', 'desktop-openai:other');
  assert.equal(lender.lendFor('cloud')?.variant, undefined, 'another model starts without one');
});

it("the cloud's settings show the model the person chose, since the cloud does not keep it", () => {
  const { lender } = createLender();
  const settings = {
    activeModel: 'cloud:default',
    activeVariants: { 'cloud:default': 'x' },
    orchestrator: { isOn: true },
    providers: [],
    models: [],
    theme: 'dark'
  };
  assert.deepEqual(lender.apply('cloud', settings), settings, 'nothing chosen: untouched');

  lender.noteSelection('cloud', MODEL, 'high');
  assert.deepEqual(lender.apply('cloud', settings), {
    ...settings,
    activeModel: MODEL,
    activeVariants: { 'cloud:default': 'x', [MODEL]: 'high' },
    orchestrator: { isOn: false }
  });
  assert.equal(lender.apply('cloud', 'not settings'), 'not settings');
  assert.deepEqual(lender.apply('cloud', { activeModel: 'a' }), { activeModel: 'a' }, 'something without models is not settings');
  assert.deepEqual(lender.apply('other-cloud', settings), settings);
});

it('the picker lists the provider the person lent and its models, and they leave with the cloud', () => {
  const { lender } = createLender();
  const settings = {
    activeModel: 'cloud:default',
    activeVariants: {},
    orchestrator: { isOn: true },
    providers: [{ id: 'cloud' }],
    models: [{ provider: 'cloud', id: 'default' }]
  };
  lender.noteOffered('cloud', { id: 'openai', label: 'OpenAI', supportsUsageLimits: true } as never, [
    { id: 'gpt-5', name: 'GPT-5', source: 'server' } as never
  ]);

  const shown = lender.apply('cloud', settings) as unknown as {
    providers: { id: string; source?: string; supportsUsageLimits?: boolean }[];
    models: { provider: string; id: string; source?: string }[];
  };
  assert.deepEqual(
    shown.providers.map((provider) => [provider.id, provider.source, provider.supportsUsageLimits]),
    [
      ['cloud', undefined, undefined],
      ['desktop-openai', 'byok', false]
    ]
  );
  assert.deepEqual(
    shown.models.map((model) => [model.provider, model.id, model.source]),
    [
      ['cloud', 'default', undefined],
      ['desktop-openai', 'gpt-5', 'byok']
    ],
    "the models are the cloud's plus the lent ones, marked as lent whatever the provider said"
  );
  assert.deepEqual(lender.apply('other-cloud', settings), settings, 'another cloud lists none');

  lender.forget('cloud');
  assert.deepEqual(lender.apply('cloud', settings), settings);
});

async function serverWithTurnKeys() {
  const turnKeys = new TurnKeys();
  const access = chatAccessFor(turnKeys, { lastModelOf: () => undefined, isLentModel: () => false });
  const received: string[] = [];
  const server = await startHttpServer({
    token: 'private-credential',
    events: new EventHub(),
    blobs: storageRegistry.createLazyBlobStore('memory:'),
    desktopKeys: {} as DesktopKeys,
    allowByokHttp: true,
    handlers: {
      'chat:attach': () => [],
      'chat:submit': (_sender, threadId, text) => {
        access.adopt(String(threadId));
        const lend = turnKeys.lendOf(String(threadId));
        received.push(`submit ${String(threadId)} ${String(text)} ${lend ? `${lend.model} ${lend.key} ${lend.variant ?? '-'}` : 'no key'}`);
        turnKeys.release(String(threadId));

        return 'sent';
      },
      'settings:update': (_sender, patch) => {
        received.push(`select ${(patch as { activeModel?: string }).activeModel}`);

        return { activeModel: 'cloud:default', activeVariants: {}, orchestrator: { isOn: true }, providers: [], models: [] };
      },
      'settings:get': () => ({ activeModel: 'cloud:default', activeVariants: {}, orchestrator: { isOn: true }, providers: [], models: [] }),
      'threads:list': () => []
    }
  });

  return { server, received };
}

function pairedManager(url: string, dir: string) {
  const cipher = {
    available: () => true,
    encrypt: (value: string) => Buffer.from(value).toString('base64'),
    decrypt: (value: string) => Buffer.from(value, 'base64').toString()
  };
  const hosts = new RemoteHosts(join(dir, 'hosts.json'), new SecretStore(join(dir, 'secrets.json'), cipher));
  const place = hosts.add(url, { name: 'Cloud', auth: 'token', mode: 'server', version: '1', capabilities: ['byok', 'byokHttp'] }, 'private-credential');
  const manager = new RemoteManager(
    hosts,
    () => undefined,
    () => undefined
  );
  manager.setLocalKeys((providerId) => (providerId === 'openai' ? LOCAL_KEY : undefined));

  return { manager, place };
}

it("a message carries the chosen model's key to the cloud, other calls carry none, and the settings it gets back show the choice", async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pengy-key-lender-'));
  const { server, received } = await serverWithTurnKeys();
  const { manager, place } = pairedManager(server.url, dir);
  const listed: { apiKey?: string }[] = [];
  mock.method(OpenAIProvider.prototype, 'listModels', async (context?: { apiKey?: string }) => {
    listed.push({ apiKey: context?.apiKey });

    return [{ provider: 'openai', id: 'gpt-5' }];
  });
  try {
    const threadId = encodePlaceId({ placeId: place.id, id: 'chat-1' });
    await manager.invokeScoped(place.id, 'chat:submit', [threadId, 'no choice yet']);
    assert.deepEqual(received.splice(0), ['submit chat-1 no choice yet no key']);

    await manager.shareKey(place.id, 'openai');
    assert.deepEqual(listed, [{ apiKey: 'local-secret' }], 'the models are listed here, with the key on this computer');
    assert.deepEqual(received, [], 'the cloud is told nothing');
    const shownBefore = (await manager.invokeScoped(place.id, 'settings:get', [])) as { models: { provider: string; id: string }[] };
    assert.ok(
      shownBefore.models.some((model) => model.provider === 'desktop-openai' && model.id === 'gpt-5'),
      'the picker lists the lent models'
    );
    received.length = 0;
    const settings = (await manager.invokeScoped(place.id, 'settings:update', [{ activeModel: MODEL }])) as {
      activeModel: string;
      orchestrator: { isOn: boolean };
    };
    assert.deepEqual(received.splice(0), [`select ${MODEL}`]);
    assert.equal(settings.activeModel, MODEL, 'what the person sees is what will run');
    assert.equal(settings.orchestrator.isOn, false);

    await manager.invokeScoped(place.id, 'chat:submit', [threadId, 'hello']);
    assert.deepEqual(received.splice(0), [`submit chat-1 hello ${MODEL} local-secret -`]);

    await manager.invokeScoped(place.id, 'settings:update', [{ theme: 'dark' }]);
    received.length = 0;
    await manager.invokeScoped(place.id, 'chat:submit', [threadId, 'after an unrelated change']);
    assert.deepEqual(
      received.splice(0),
      [`submit chat-1 after an unrelated change ${MODEL} local-secret -`],
      'a patch that does not name the model keeps the choice'
    );

    await manager.invokeScoped(place.id, 'threads:list', []);
    await manager.invokeScoped(place.id, 'settings:update', [{ activeModel: 'cloud:default' }]);
    received.length = 0;
    await manager.invokeScoped(place.id, 'chat:submit', [threadId, "on the cloud's own model"]);
    assert.deepEqual(received.splice(0), ["submit chat-1 on the cloud's own model no key"]);
  } finally {
    mock.restoreAll();
    manager.close();
    await server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it('the cloud refuses a key on a call that does not use a model, on a connection that is not private, and one that is malformed', async () => {
  const { server } = await serverWithTurnKeys();
  const lend = { providerId: 'openai', key: 'k', kind: 'apiKey', model: MODEL };
  const post = (body: unknown) =>
    fetch(`${server.url}/api/rpc`, {
      method: 'POST',
      headers: { authorization: 'Bearer private-credential', 'content-type': 'application/json' },
      body: JSON.stringify(body)
    });
  const statusOf = async (body: unknown) => {
    const response = await post(body);

    return response.status;
  };

  try {
    assert.equal(await statusOf({ channel: 'chat:submit', args: ['c', 'hi'], lend }), 200);
    assert.equal(await statusOf({ channel: 'threads:list', args: [], lend }), 403, 'a call that does not use a model takes no key');
    assert.equal(await statusOf({ channel: 'chat:submit', args: ['c', 'hi'], lend: { ...lend, kind: 'other' } }), 403);
    assert.equal(await statusOf({ channel: 'chat:submit', args: ['c', 'hi'], lend: { ...lend, key: '' } }), 403);
    assert.equal(await statusOf({ channel: 'chat:submit', args: ['c', 'hi'], lend: 'a string' }), 403);
    const refused = await post({ channel: 'threads:list', args: [], lend });
    assert.doesNotMatch(await refused.text(), /"k"|apiKey/, 'a refusal does not repeat what it was sent');
  } finally {
    await server.close();
  }

  const closed = await startHttpServer({
    token: 'private-credential',
    events: new EventHub(),
    blobs: storageRegistry.createLazyBlobStore('memory:'),
    desktopKeys: {} as DesktopKeys,
    handlers: { 'chat:submit': () => 'sent' }
  });
  try {
    const response = await fetch(`${closed.url}/api/rpc`, {
      method: 'POST',
      headers: { authorization: 'Bearer private-credential', 'content-type': 'application/json' },
      body: JSON.stringify({ channel: 'chat:submit', args: ['c', 'hi'], lend })
    });
    assert.equal(response.status, 403, 'over plain HTTP, a key is only taken where the server allows it');
  } finally {
    await closed.close();
  }
});
