import { randomUUID } from 'node:crypto';
import { KubernetesProvisioner } from '@mempengy/core/provisioning/kubernetes-provisioner';
import { DockerProvisioner } from '@mempengy/core/provisioning/docker-provisioner';
import { startHttpServer } from '@mempengy/server/http-server';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { FakeListChatModel } from '@langchain/core/utils/testing';
import { createNodePlatform } from '@mempengy/core/platform';
import { createComputeRuntime, createLinkPair } from '@mempengy/core/workspace/remote';
import { bootCore } from '@mempengy/server/boot-core';
import { ManagedModelProvider } from '@mempengy/server/managed-models';

test('the headless server provisions compute for text and restores its settings and skills after a restart', async (context) => {
  const root = mkdtempSync(join(tmpdir(), 'compute-server-'));
  const providersFile = join(root, 'models.yaml');
  writeFileSync(
    providersFile,
    `version: 1
providers:
  - id: company
    name: Company
    protocol: openai-compatible
    baseUrl: https://example.org/v1
    models:
      - id: model
        model: upstream
        name: Example Model
`
  );
  const model = new FakeListChatModel({ responses: ['Hello from compute'] });
  context.mock.method(ManagedModelProvider.prototype, 'createChatModel', async () => model);
  const boot = () => bootCore({ dataDir: join(root, 'control'), ...createNodePlatform({ appVersion: 'test' }), providersFile, hasLocalCompute: false });
  let core = await boot();
  const image = process.env['PENGY_TEST_COMPUTE_IMAGE'];
  let starts = 0;
  let stopComputer: (() => void) | undefined;
  let closeServer: (() => Promise<void>) | undefined;
  const computers: ReturnType<typeof createComputeRuntime>[] = [];
  context.after(async () => {
    stopComputer?.();
    await closeServer?.();
    for (const { runtime } of computers) {
      runtime.stop();
    }

    await core.shutdown();
    rmSync(root, { force: true, recursive: true });
  });
  const call = (channel: string, ...args: unknown[]) => core.handlers[channel]('test', ...args);
  const provision = () =>
    core.provisioning.use(
      {
        id: 'docker',
        profiles: () => [],
        stopAll: () => undefined,
        start: async (request) => {
          const joined = await core.compute.redeemJoinToken(request.joinToken);
          const record = await core.compute.authenticate(joined!.credential);
          const computer = createComputeRuntime({
            runtimeId: joined!.runtimeId,
            dataDir: join(root, String(++starts)),
            workspaceRoot: join(root, 'workspace')
          });
          computers.push(computer);
          const [server, runtime] = createLinkPair();
          core.compute.accept(record!, server);
          computer.runtime.attach(runtime);
        }
      },
      'http://hub',
      { agentMayProvision: 'always', workspaceRoot: join(root, 'workspace') }
    );
  if (image) {
    const server = await startHttpServer({ ...core, events: createNodePlatform({ appVersion: 'test' }).events, token: randomUUID() });
    closeServer = server.close;
    const api = process.env['PENGY_TEST_KUBERNETES_URL'];
    const provisioner = api
      ? new KubernetesProvisioner({
          image,
          imagePullPolicy: 'Never',
          baseUrl: api,
          namespace: process.env['PENGY_TEST_KUBERNETES_NAMESPACE']!,
          token: ''
        })
      : new DockerProvisioner({ image, socketPath: process.env['PENGY_TEST_DOCKER_SOCKET'] });
    stopComputer = () => provisioner.stopAll();
    core.provisioning.use(provisioner, `http://${process.env['PENGY_TEST_COMPUTE_HOST'] ?? 'host.docker.internal'}:${server.port}`, {
      agentMayProvision: 'always',
      readyTimeoutMs: 15000
    });
  } else {
    provision();
  }

  await call('settings:update', { activeModel: 'company:model' });
  await call('instructions:setGlobal', 'Be concise.');
  await call('skills:create', 'example', 'Example skill', 'Read the file.', 'user');
  const { id } = (await call('threads:create', 'Example')) as { id: string };
  let answers = 0;
  const send = async (text: string) => {
    answers++;
    assert.equal(await call('chat:submit', id, text, []), 'sent');
    for (let attempt = 0; attempt < 600; attempt++) {
      const snapshot = JSON.stringify(await call('chat:snapshot', id));
      if (snapshot.split('Hello from compute').length > answers && snapshot.includes('"status":"idle"')) {
        await sleep(100);

        return;
      }

      if (snapshot.includes('"status":"error"')) {
        assert.fail(snapshot);
      }

      await sleep(30);
    }

    assert.fail(JSON.stringify(await call('chat:snapshot', id)));
  };

  await send('hello');
  assert.equal(((await call('compute:list')) as unknown[]).length, 1);
  await send('again');
  assert.equal(((await call('compute:list')) as unknown[]).length, 1);
  const [runtime] = (await call('compute:list')) as { runtimeId: string }[];
  await call('compute:remove', runtime.runtimeId);
  await closeServer?.();
  closeServer = undefined;
  await core.shutdown();
  rmSync(join(root, 'control/private/user'), { force: true, recursive: true });
  rmSync(join(root, 'control/private/config/settings.json'), { force: true });
  core = await boot();
  assert.match(JSON.stringify(await call('settings:get')), /Be concise/);
  assert.match(JSON.stringify(await call('skills:list')), /Example skill/);
  if (!image) {
    provision();
    await send('after restart');
    assert.equal(starts, 2);
  }
});
