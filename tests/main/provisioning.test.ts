import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { storageRegistry } from '@mempengy/core/storage';
import { EventHub } from '@mempengy/core/platform';
import { startHttpServer } from '@mempengy/server/http-server';
import { runInChat } from '@mempengy/core/agent/file-stamps';
import { describeProvision } from '@mempengy/core/agent/tools/provision-tools';
import { ProcessProvisioner } from '@mempengy/core/provisioning/process-provisioner';
import { ComputeProvisioning } from '@mempengy/core/provisioning/service';
import type { ComputeProvisioner, ProvisionStart } from '@mempengy/core/provisioning/types';
import { createLocalWorkspace, routeWorkspace } from '@mempengy/core/workspace';
import { RuntimeRegistry } from '@mempengy/core/workspace/remote';
import { UNSANDBOXED } from '../support/workspace-suite';

/** A provisioner that records what it is asked and does not start anything: the computer never joins unless the test does it. */
function recordingProvisioner(onStart: (request: ProvisionStart) => void = () => undefined): ComputeProvisioner & { starts: ProvisionStart[] } {
  const starts: ProvisionStart[] = [];

  return {
    id: 'recording',
    starts,
    profiles: () => [{ id: 'small', label: 'Small' }],
    start: async (request) => {
      starts.push(request);
      onStart(request);
    },
    stopAll: () => undefined
  };
}

describe('starting a computer on demand', () => {
  it('starts one for two calls at once, and reuses it afterwards', async () => {
    const registry = new RuntimeRegistry();
    const provisioning = new ComputeProvisioning(registry, { readyTimeoutMs: 2000 });
    const provisioner = recordingProvisioner(async (request) => {
      await sleep(150);
      const joined = await registry.redeemJoinToken(request.joinToken);
      // The computer connects, as a process would after joining.
      const { ComputeRuntime, createLinkPair } = await import('@mempengy/core/workspace/remote');
      const { createComputeRuntime } = await import('@mempengy/core/workspace/remote');
      const compute = createComputeRuntime({ dataDir: mkdtempSync(join(tmpdir(), 'prov-')), runtimeId: joined!.runtimeId });
      const record = (await registry.authenticate(joined!.credential))!;
      const [control, other] = createLinkPair();
      registry.accept(record, control);
      compute.runtime.attach(other);
      void ComputeRuntime;
    });
    provisioning.use(provisioner, 'http://hub.example', {});

    const [first, second] = await Promise.all([
      provisioning.provision({ ownerId: 'alice', workspaceId: 'w1', startedBy: 'model' }),
      provisioning.provision({ ownerId: 'alice', workspaceId: 'w1', startedBy: 'harness' })
    ]);
    const third = await provisioning.provision({ ownerId: 'alice', workspaceId: 'w1', startedBy: 'model' });

    assert.equal(provisioner.starts.length, 1, 'one start for all of them');
    assert.deepEqual([first.status, second.status, third.status], ['ready', 'ready', 'ready']);
    assert.equal(third.status === 'ready' && third.wasStarted, false);
    assert.match(describeProvision(third), /already attached/);
    assert.equal(provisioner.starts[0].hubUrl, 'http://hub.example');
    registry.revokeAll();
  });

  it('says why it cannot, in a typed failure the model can act on', async () => {
    const registry = new RuntimeRegistry();
    const provisioning = new ComputeProvisioning(registry, { readyTimeoutMs: 300, maxRuntimesPerUser: 1 });
    const ask = (request: { profile?: string } = {}) => provisioning.provision({ ownerId: 'alice', workspaceId: '', ...request, startedBy: 'model' });

    assert.equal(provisioning.isAvailable(), false);
    assert.deepEqual(await ask().then((result) => (result.status === 'failed' ? result.code : result.status)), 'not_configured');

    provisioning.use(recordingProvisioner(), 'http://hub.example', { agentMayProvision: 'never' });
    assert.equal(provisioning.isAvailable(), false);
    assert.equal(await ask().then((result) => (result.status === 'failed' ? result.code : 'ready')), 'not_permitted');

    provisioning.use(recordingProvisioner(), 'http://hub.example', { agentMayProvision: 'always' });
    assert.equal(await ask({ profile: 'huge' }).then((result) => (result.status === 'failed' ? result.code : 'ready')), 'unknown_profile');
    assert.equal(await ask().then((result) => (result.status === 'failed' ? result.code : 'ready')), 'timeout', 'started, never joined');

    await registry.issue('alice', 'laptop');
    // A computer that is joined but off is not replaced by a second one.
    assert.equal(await ask().then((result) => (result.status === 'failed' ? result.code : 'ready')), 'offline');
    assert.equal(
      await ask({}).then((result) => (result.status === 'failed' ? result.message : '')),
      'A computer is attached to this project but is not connected right now. It reconnects by itself; try again in a moment, or ask the user to start it.'
    );
    await registry.issue('bob', 'one', 'w9');
    const quota = await provisioning.provision({ ownerId: 'bob', workspaceId: 'other', startedBy: 'model' });
    assert.equal(quota.status === 'failed' && quota.code, 'over_quota');
    registry.revokeAll();
  });

  it('starts a real process that joins with a one-use token it was not given on its command line', async () => {
    const registry = new RuntimeRegistry();
    const server = await startHttpServer({
      token: 'master',
      blobs: storageRegistry.createLazyBlobStore('memory:'),
      events: new EventHub(),
      handlers: {},
      compute: registry
    });
    const dataRoot = mkdtempSync(join(tmpdir(), 'prov-data-'));
    const provisioning = new ComputeProvisioning(registry, { readyTimeoutMs: 40_000, agentMayProvision: 'always' });
    const provisioner = new ProcessProvisioner({
      command: [process.execPath, '--import', 'tsx', join(import.meta.dirname, '../../apps/server/src/index.ts')],
      dataRoot,
      environment: { PATH: process.env.PATH ?? '', HOME: dataRoot }
    });
    provisioning.use(provisioner, server.url);
    // A server that runs no commands itself: a Code chat's first call starts the computer, then runs on it.
    const local = createLocalWorkspace({ sandbox: undefined as never, jobs: undefined as never, search: undefined as never, snapshots: undefined as never });
    const workspace = routeWorkspace(local, () => registry.runtimeFor('alice', 'w1')?.workspace, {
      hasLocalCompute: false,
      attach: async () => {
        const started = await provisioning.provision({ ownerId: 'alice', workspaceId: 'w1', startedBy: 'harness' });

        return started.status === 'ready';
      },
      unavailableMessage: () => 'No computer is attached to this project. Call provision_compute, then try again.'
    });
    const folder = mkdtempSync(join(tmpdir(), 'prov-work-'));
    try {
      const result = await runInChat('alice-chat', () =>
        workspace.exec.execute({ command: 'echo from-the-new-computer', cwd: folder, env: {} }, folder, UNSANDBOXED)
      );

      assert.equal(result.exitCode, 0, result.output);
      assert.match(result.output, /from-the-new-computer/);
      assert.equal(registry.list('alice').length, 1);
      const again = await provisioning.provision({ ownerId: 'alice', workspaceId: 'w1', startedBy: 'model' });
      assert.equal(again.status === 'ready' && again.wasStarted, false, 'the model finds the one that is there');
    } finally {
      provisioner.stopAll();
      registry.revokeAll();
      await server.close();
    }
  });

  it('fails a call with the tool named when the server can start a computer but the chat has not', async () => {
    const registry = new RuntimeRegistry();
    const local = createLocalWorkspace({ sandbox: undefined as never, jobs: undefined as never, search: undefined as never, snapshots: undefined as never });
    const workspace = routeWorkspace(local, () => undefined, {
      hasLocalCompute: false,
      attach: async () => false,
      unavailableMessage: () => 'No computer is attached to this project. Call provision_compute, then try again.'
    });
    const folder = mkdtempSync(join(tmpdir(), 'prov-work-'));

    await assert.rejects(workspace.exec.execute({ command: 'true', cwd: folder, env: {} }, folder, UNSANDBOXED), /Call provision_compute, then try again/);
    await assert.rejects(workspace.files({ root: folder } as never).ls('/'), /Call provision_compute/);
    registry.revokeAll();
  });
});
