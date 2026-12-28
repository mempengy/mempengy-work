import { bootCore } from '@mempengy/server/boot-core';
import { createNodePlatform, EventHub } from '@mempengy/core/platform';
import { RemoteManager } from '@mempengy/core/remote/manager';
import { RemoteHosts } from '@mempengy/core/remote/hosts';
import { SecretStore } from '@mempengy/core/settings/secrets';
import { placeForCall } from '@mempengy/shared/place-rpc';
import type { WorkspaceTree, ThreadRow } from '@mempengy/shared/ipc';
import type { Attachment } from '@mempengy/shared/attachments';
import { createServer } from 'node:http';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DesktopKeys } from '@mempengy/server/byok';
import { TurnKeys } from '@mempengy/server/turn-keys';
import { requestIdentity, serverUser } from '@mempengy/server/identity';
import { loadManagedModels } from '@mempengy/server/managed-models';
import { signInWithBrowser } from '@mempengy/core/remote/pair';
import { startHttpServer } from '@mempengy/server/http-server';

import { storageRegistry } from '@mempengy/core/storage';
import { ConnectorSignIn } from '@mempengy/core/agent/mcp-reauth';
import { McpManager } from '@mempengy/core/agent/mcp';
import { OAuthCallbackHub } from '@mempengy/core/agent/mcp-auth';
import { setTimeout as delay } from 'node:timers/promises';
import { runInThread } from '@mempengy/core/agent/providers/thread-context';
import { RemoteTransport } from '@mempengy/core/remote/transport';

function pairDesktop(url: string) {
  return signInWithBrowser(url, async (address) => {
    const link = new URL(address);
    const challenge = link.searchParams.get('challenge');
    const issued = await fetch(`${url}/api/pairing/code?challenge=${challenge}`, { method: 'POST', headers: { authorization: 'Bearer access-code' } });
    const { code } = (await issued.json()) as { code: string };
    const callback = new URL(link.searchParams.get('desktopCallback')!);
    callback.searchParams.set('state', link.searchParams.get('state')!);
    callback.searchParams.set('code', code);
    await fetch(callback);
  });
}

const LEND = { providerId: 'openai', key: 'secret', kind: 'apiKey' as const, model: 'desktop-openai:gpt-test' };

test('desktop browser login binds a token-server session to the initiating desktop', async () => {
  const server = await startHttpServer({
    token: 'access-code',
    events: new EventHub(),
    blobs: storageRegistry.createLazyBlobStore('memory:'),
    handlers: { 'test:ping': () => 'pong' }
  });
  try {
    const session = await pairDesktop(server.url);
    const transport = new RemoteTransport(server.url, () => session);
    assert.equal(await transport.invoke('test:ping'), 'pong');
    await assert.rejects(transport.call('test:ping', [], LEND), /HTTPS/);
    transport.close();
  } finally {
    await server.close();
  }
});

test('offering models needs a live paired session, and a key travels only over a connection the server allows', async () => {
  const keys = new DesktopKeys(new TurnKeys());
  const models = [{ id: 'claude-test', name: 'Claude' }];

  for (const [allowByok, allowByokHttp] of [
    [false, true],
    [true, false],
    [true, true]
  ]) {
    const server = await startHttpServer({
      token: 'access-code',
      events: new EventHub(),
      blobs: storageRegistry.createLazyBlobStore('memory:'),
      handlers: { 'chat:submit': () => 'sent' },
      desktopKeys: allowByok ? keys : undefined,
      allowByokHttp
    });
    const session = await pairDesktop(server.url);
    const transport = new RemoteTransport(server.url, () => session);
    const offer = (token: string, body: unknown = { providerId: 'anthropic', models }) =>
      fetch(`${server.url}/api/byok`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'x-pengy-client-id': 'test', 'content-type': 'application/json' },
        body: JSON.stringify(body)
      });
    try {
      const disconnected = await offer(session);
      assert.equal(disconnected.status, 403);
      await transport.connect();
      const unpaired = await offer('access-code');
      assert.equal(unpaired.status, 403);
      if (allowByok) {
        await transport.offerModels('anthropic', models);
        const malformed = await offer(session, { providerId: 'anthropic', models: 'not a list' });
        const unknown = await offer(session, { providerId: 'nobody', models });
        assert.deepEqual([malformed.status, unknown.status], [400, 400]);
      } else {
        const refused = await offer(session);
        assert.equal(refused.status, 403);
        await assert.rejects(transport.offerModels('anthropic', models), /Could not use your models/);
      }

      if (allowByok && allowByokHttp) {
        assert.equal(await transport.call('chat:submit', ['chat-1', 'hi'], LEND), 'sent');
      } else {
        await assert.rejects(transport.call('chat:submit', ['chat-1', 'hi'], LEND), /HTTPS/);
      }
    } finally {
      transport.close();
      await server.close();
    }
  }
});

test('a remote connector opens the browser only for the initiating client', async () => {
  const { platform, events } = createNodePlatform();
  const server = await startHttpServer({
    token: 'access-code',
    events,
    blobs: storageRegistry.createLazyBlobStore('memory:'),
    handlers: { 'mcp:signin': () => platform.openExternal('https://example.org/authorize') }
  });
  const first = new RemoteTransport(server.url, () => 'access-code');
  const second = new RemoteTransport(server.url, () => 'access-code');
  try {
    await Promise.all([first.connect(), second.connect()]);
    const opened: string[] = [];
    first.on('app:openExternal', () => opened.push('first'));
    second.on('app:openExternal', () => opened.push('second'));
    await first.invoke('mcp:signin', 'docs');
    await second.invoke('mcp:signin', 'docs');
    assert.deepEqual(opened, ['first', 'second']);
  } finally {
    first.close();
    second.close();
    await server.close();
  }
});

test('the cloud keeps the models a desktop listed, never the key, and a key lives only with the chat it was lent for', async () => {
  const observed: string[] = [];
  const turnKeys = new TurnKeys();
  const keys = new DesktopKeys(turnKeys, async (request) => {
    observed.push(`${(request as Request).url} ${(request as Request).headers.get('authorization')}`);

    // oxlint-disable-next-line id-denylist -- OpenAI's model list uses the data field.
    return Response.json({ data: [{ id: 'gpt-test' }] });
  });
  const first = serverUser('first');
  const second = serverUser('second');
  requestIdentity.run(first, () =>
    keys.accept('openai', [{ id: 'gpt-test', name: 'GPT', contextWindow: 1000, bogus: 'dropped' }, { id: 5 }, 'junk', { id: 'x'.repeat(500) }])
  );
  assert.throws(() => requestIdentity.run(first, () => keys.accept('openai', 'not a list')), /Invalid model list/);
  assert.throws(() => requestIdentity.run(first, () => keys.accept('nobody', [])), /cannot be shared/);
  assert.deepEqual(observed, [], 'the cloud asked the provider for nothing: the desktop listed the models');
  const model = 'desktop-openai:gpt-test';
  // What marks a model as one run with a shared key is the field it carries, and the providers the sharing made.
  const settings = { providers: keys.providers.map((provider) => provider.meta), models: [], activeVariants: {}, orchestrator: {}, activeModel: '' };
  const shared = requestIdentity.run(first, () => keys.publicSettings(settings as never));
  assert.deepEqual(
    shared.models.map((entry) => [entry.provider, entry.id, entry.name, entry.contextWindow, entry.source, Object.hasOwn(entry, 'bogus')]),
    [['desktop-openai', 'gpt-test', 'GPT', 1000, 'byok', false]]
  );
  assert.deepEqual(
    shared.providers.map((provider) => provider.id),
    ['desktop-openai']
  );
  assert.equal(shared.activeModel, '', "which model is chosen is the app's to say, not the cloud's");
  assert.deepEqual(
    requestIdentity.run(second, () => keys.publicSettings(settings as never).models),
    [],
    'another session lists nothing'
  );
  // A provider that merely has the prefix in its name is not one of the adapters.
  assert.equal(
    requestIdentity.run(first, () => keys.select({ activeModel: 'desktop-lookalike:model' })),
    false
  );
  assert.ok(requestIdentity.run(first, () => keys.select({ activeModel: model })));
  assert.throws(() => requestIdentity.run(second, () => keys.select({ activeModel: model })), /Reconnect/);
  assert.throws(() => requestIdentity.run(first, () => keys.select({ activeModel: 'desktop-openai:unknown' })), /Reconnect/);

  // A request takes the key of the chat it is made for, so a chat with none, or another chat's, gets nothing.
  const send = keys.turnFetch('openai');
  const modelRequest = () => send(new Request('https://api.openai.com/v1/chat/completions'));
  turnKeys.grant('chat-1', { providerId: 'openai', key: 'turn-key', kind: 'apiKey', model });
  observed.length = 0;
  await runInThread('chat-1', modelRequest);
  assert.deepEqual(observed, ['https://api.openai.com/v1/chat/completions Bearer turn-key']);
  await assert.rejects(runInThread('chat-2', modelRequest), /your own model key/);
  await assert.rejects(modelRequest(), /your own model key/, 'a request made outside any chat has no key');
  await assert.rejects(
    runInThread('chat-1', () => send(new Request('https://example.com/v1/chat/completions'))),
    /destination/
  );
  turnKeys.release('chat-1');
  await assert.rejects(runInThread('chat-1', modelRequest), /your own model key/);

  keys.remove('first');
  assert.throws(() => requestIdentity.run(first, () => keys.select({ activeModel: model })), /Reconnect/);
});

test('authorizer access is scoped to verified identity and explicitly granted tokens', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'mempengy-identity-'));
  try {
    const file = join(directory, 'providers.yml');
    await writeFile(
      join(directory, 'hook.mjs'),
      `export default () => ({ authorize: async ({user}) => ({
      allowed: user.email === 'allowed@example.org' && user.credentials?.accessToken === 'access' && !user.credentials?.refreshToken,
      headers: {}, cacheTtlSeconds: 60
    }) });`
    );
    await writeFile(
      file,
      `version: 1
modelAuthorizers:
  hook:
    module: ./hook.mjs
    userCredentials: { accessToken: true }
providers:
  - id: managed
    name: Managed
    protocol: openai-compatible
    baseUrl: https://models.example.org/v1
    authorizer: hook
    models:
      - { id: model, model: upstream, name: Model }
`
    );
    const [provider] = await loadManagedModels(file);
    const user = { ...serverUser('first'), email: 'allowed@example.org', credentials: { accessToken: 'access', refreshToken: 'refresh' } };
    const visible = await requestIdentity.run(user, () => provider.listModels());
    assert.equal(visible.length, 1);
    const hidden = await requestIdentity.run({ ...user, sessionGeneration: 'second', email: 'other@example.org' }, () => provider.listModels());
    assert.equal(hidden.length, 0);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('a connector waits only for its own sign-in and stops waiting when the chat is cancelled', async () => {
  const signIns = new ConnectorSignIn();
  const controller = new AbortController();
  const pending = runInThread('chat', () => signIns.wait('docs'), controller.signal);
  assert.deepEqual(signIns.waitingFor('chat'), ['docs']);
  assert.deepEqual(signIns.waitingFor('other'), []);
  signIns.finish('other');
  signIns.finish('docs');
  await pending;
  assert.deepEqual(signIns.waitingFor('chat'), []);
  const cancelled = runInThread('chat', () => signIns.wait('docs'), controller.signal);
  controller.abort();
  await assert.rejects(cancelled, /cancelled/);
});

test('an expired HTTP connector retries only the interrupted tool after HTTPS OAuth sign-in', { timeout: 15000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'pengy-mcp-reauth-'));
  const hub = new OAuthCallbackHub();
  const calls: string[] = [];
  let origin = '';
  const service = createServer(async (request, response) => {
    const reply = (body: unknown) => {
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify(body));
    };

    if (request.url?.startsWith('/.well-known/oauth-protected-resource')) {
      return reply({ resource: `${origin}/mcp`, authorization_servers: [origin] });
    }

    if (request.url?.startsWith('/.well-known/oauth-authorization-server')) {
      return reply({
        issuer: origin,
        authorization_endpoint: `${origin}/authorize`,
        token_endpoint: `${origin}/token`,
        response_types_supported: ['code'],
        code_challenge_methods_supported: ['S256'],
        token_endpoint_auth_methods_supported: ['none']
      });
    }

    if (request.url === '/token') {
      return reply({ access_token: 'fresh', token_type: 'Bearer' });
    }

    if (request.method !== 'POST' || request.url !== '/mcp') {
      response.writeHead(405).end();

      return;
    }

    let body = '';
    for await (const chunk of request) {
      body += chunk;
    }

    const message = JSON.parse(body);
    if (message.id === undefined) {
      response.writeHead(202).end();

      return;
    }

    const result = (value: unknown) => reply({ jsonrpc: '2.0', id: message.id, result: value });
    if (message.method === 'initialize') {
      return result({ protocolVersion: message.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'docs', version: '1' } });
    }

    if (message.method === 'tools/list') {
      return result({ tools: [{ name: 'read', description: 'Read a document', inputSchema: { type: 'object', properties: { name: { type: 'string' } } } }] });
    }

    if (message.method === 'tools/call') {
      const name = message.params.arguments.name;
      if (name === 'second' && request.headers.authorization !== 'Bearer fresh') {
        response.writeHead(401, { 'www-authenticate': `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp"` }).end();

        return;
      }

      calls.push(name);

      return result({ content: [{ type: 'text', text: name }] });
    }

    response.writeHead(404).end();
  });
  await new Promise<void>((resolve) => service.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${(service.address() as { port: number }).port}`;
  const config = join(directory, 'mcp.json');
  await writeFile(config, JSON.stringify({ mcpServers: { docs: { url: `${origin}/mcp`, auth: { type: 'oauth', clientId: 'test' } } } }));
  const manager = new McpManager(config, {
    callbackUrl: 'https://cloud.example/oauth/connectors/callback',
    callbackHub: hub,
    open: (url) => {
      const authorization = new URL(url);
      const callback = new URL(authorization.searchParams.get('redirect_uri')!);
      callback.searchParams.set('state', authorization.searchParams.get('state')!);
      callback.searchParams.set('code', 'signed-in');
      hub.handleCallback(callback);
    }
  });
  const release = manager.hold();
  const controller = new AbortController();
  try {
    const [tool] = await manager.tools();
    assert.ok(tool, JSON.stringify(manager.status));
    await tool.invoke({ name: 'first' });
    const pending = runInThread('chat', () => tool.invoke({ name: 'second' }), controller.signal);
    for (let attempt = 0; attempt < 100 && !manager.waitingFor('chat').length; attempt++) {
      await delay(20);
    }

    assert.deepEqual(manager.waitingFor('chat'), ['docs']);
    await manager.signIn('docs');
    await pending;
    assert.deepEqual(calls, ['first', 'second']);
  } finally {
    controller.abort();
    release();
    await manager.close();
    service.closeAllConnections();
    service.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test('desktop routing creates a cloud project, reopens its chat and reads its attachment through the real core', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'pengy-place-'));
  const { platform, events } = createNodePlatform({ appVersion: 'test' });
  const core = await bootCore({ dataDir: join(directory, 'server'), platform, events });
  const server = await startHttpServer({ token: 'cloud', events, blobs: core.blobs, handlers: core.handlers });
  const hosts = new RemoteHosts(
    join(directory, 'hosts.json'),
    new SecretStore(join(directory, 'credentials'), {
      available: () => true,
      encrypt: (value) => value,
      decrypt: (value) => value
    })
  );
  const host = hosts.add(server.url, { auth: 'token', mode: 'server', name: 'Cloud', version: '1', capabilities: core.capabilities }, 'cloud');
  const manager = new RemoteManager(
    hosts,
    () => undefined,
    () => undefined
  );
  try {
    const [library] = await manager.libraries();
    assert.ok('tree' in library);
    const createdWorkspace = (await manager.invokeScoped(host.id, 'workspaces:create', ['Remote workspace'])) as WorkspaceTree & { createdId: string };
    const workspace = createdWorkspace.createdId;
    assert.equal(createdWorkspace.workspaces.find((item) => item.id === workspace)?.name, 'Remote workspace');
    const tree = (await manager.invokeScoped(host.id, 'projects:create', [workspace, 'Remote project', '', null, 'work'])) as WorkspaceTree & {
      createdId: string;
    };
    const project = tree.projects.find((item) => item.id === tree.createdId)!;
    assert.equal(project.name, 'Remote project');
    const second = (await manager.invokeScoped(host.id, 'projects:create', [workspace, 'Other project', '', null, 'work'])) as WorkspaceTree & {
      createdId: string;
    };
    const other = second.projects.find((item) => item.id === second.createdId)!;
    const target = { kind: 'project', projectId: project.id };
    await manager.invokeScoped(host.id, 'projects:activate', [project.id]);
    await manager.invokeScoped(host.id, 'instructions:project', [target]);
    await manager.invokeScoped(host.id, 'projects:activate', [other.id]);
    await manager.invokeScoped(host.id, 'instructions:saveProject', ['Pinned instructions', target]);
    assert.equal(await readFile(join(project.folderPath!, 'AGENTS.md'), 'utf8'), 'Pinned instructions\n');
    await assert.rejects(readFile(join(other.folderPath!, 'AGENTS.md'), 'utf8'), { code: 'ENOENT' });
    await assert.rejects(manager.invokeScoped(host.id, 'instructions:saveProject', ['Missing target']));
    const args = ['Remote chat', project.id, workspace, 'work'];
    assert.equal(placeForCall('threads:create', args), host.id);
    const thread = (await manager.invokeScoped(host.id, 'threads:create', args)) as ThreadRow;
    const attachment = (await manager.invokeScoped(host.id, 'attachments:add', ['notes.txt', 'text/plain', new TextEncoder().encode('hello')])) as Attachment;
    assert.equal(placeForCall('attachments:data', [attachment.id]), host.id);
    assert.ok(await manager.invokeScoped(host.id, 'attachments:data', [attachment.id]));
    const [reopened] = await manager.libraries();
    assert.ok('threads' in reopened);
    assert.equal(reopened.threads.find((item) => item.id === thread.id)?.projectId, project.id);
    await manager.invokeScoped(host.id, 'chat:snapshot', [thread.id]);
    await manager.invokeScoped(host.id, 'artifacts:new', [thread.id, 'doc']);
    const documents = (await manager.invokeScoped(host.id, 'artifacts:list', [thread.id])) as unknown[];
    assert.equal(documents.length, 1);
  } finally {
    manager.close();
    await server.close();
    await core.shutdown();
    await rm(directory, { recursive: true, force: true });
  }
});

test('managed streaming requests use the configured model, tool schema and authorizer credentials', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'pengy-stream-'));
  const observed: { model: string; stream: boolean; tools: unknown[]; authorization?: string }[] = [];
  const upstream = createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) {
      body += chunk;
    }

    observed.push({ ...JSON.parse(body), authorization: request.headers.authorization });
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    const chunk = {
      id: 'test',
      object: 'chat.completion.chunk',
      created: 1,
      model: 'upstream',
      choices: [{ index: 0, delta: { role: 'assistant', content: 'hello' }, finish_reason: 'stop' }]
    };
    response.write(`data: ${JSON.stringify(chunk)}\n\n`);
    response.end('data: [DONE]\n\n');
  });
  await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  try {
    const port = (upstream.address() as { port: number }).port;
    const file = join(directory, 'providers.yml');
    await writeFile(
      join(directory, 'hook.mjs'),
      `export default () => ({ authorize: async ({ user }) => ({
      allowed: true, headers: { authorization: 'Bearer ' + user.id }, cacheTtlSeconds: 0
    }) })`
    );
    await writeFile(
      file,
      `version: 1
modelAuthorizers:
  hook: { module: ./hook.mjs }
providers:
  - id: managed
    name: Managed
    protocol: openai-compatible
    baseUrl: http://127.0.0.1:${port}/v1
    headers: { Authorization: static }
    authorizer: hook
    models:
      - { id: model, model: upstream, name: Model }
`
    );
    const [provider] = await loadManagedModels(file);
    const model = (await provider.createChatModel('model', '', {})) as unknown as {
      bindTools(tools: unknown[]): { stream(input: string): Promise<AsyncIterable<{ content: unknown }>> };
    };
    const chat = model.bindTools([{ type: 'function', function: { name: 'lookup', parameters: { type: 'object', properties: {} } } }]);
    for (const id of ['alice', 'bob']) {
      await requestIdentity.run({ ...serverUser(id), id }, async () => {
        const stream = await chat.stream('hello');
        let text = '';
        for await (const chunk of stream) {
          text += chunk.content;
        }

        assert.equal(text, 'hello');
      });
    }

    assert.deepEqual(
      observed.map((item) => item.authorization),
      ['Bearer alice', 'Bearer bob']
    );
    assert.ok(observed.every((item) => item.model === 'upstream' && item.stream && item.tools.length === 1));
  } finally {
    upstream.close();
    await rm(directory, { recursive: true, force: true });
  }
});
