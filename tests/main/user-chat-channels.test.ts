// A chat id comes from the window: another user naming it is refused, and nothing is left behind that would lock the owner out.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { it } from 'node:test';
import { bootCore, type CoreRuntime } from '@mempengy/server/boot-core';
import { runAsOwner } from '@mempengy/core/ownership';
import { createNodePlatform } from '@mempengy/core/platform';
import { UNSANDBOXED } from '../support/workspace-suite';
import { createComputeRuntime, createLinkPair, type RuntimeRegistry } from '@mempengy/core/workspace/remote';

const ALICE = 'hub:alice';
const BOB = 'hub:bob';

const call = <Result>(core: CoreRuntime, ownerId: string, channel: string, ...args: unknown[]) =>
  runAsOwner(ownerId, async () => (await core.handlers[channel](ownerId, ...args)) as Result);

async function startServer(dir: string) {
  const { platform, events } = createNodePlatform({ appVersion: 'test', secretKey: 'test-key' });

  return bootCore({ dataDir: dir, platform, events });
}

it('refuses another user every channel that names a chat or a job, for a chat in memory or not', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pengy-channels-'));
  let core = await startServer(dir);
  try {
    const { id } = await call<{ id: string }>(core, ALICE, 'threads:create');
    const calls: [string, ...unknown[]][] = [
      ['queue:remove', id, 'message'],
      ['queue:sendNow', id, 'message'],
      ['queue:clear', id],
      ['queue:release', id, 'message'],
      ['queue:resume', id],
      ['subagent:steer', id, 'task', 'text'],
      ['jobs:list', id],
      ['jobs:clear', id],
      ['chat:snapshot', id],
      ['threads:load', id],
      ['threads:delete', id],
      ['threads:setPlan', id, true],
      ['threads:rename', id, 'Bob was here'],
      ['threads:rewind', id, 0, false],
      ['artifacts:list', id],
      ['artifacts:holdCursor', id, 'doc', null],
      ['comments:delete', id, 1],
      ['files:tree', id],
      ['usage:chat', id],
      ['instructions:project', { kind: 'thread', threadId: id }]
    ];
    const assertAllRefused = async (state: string) => {
      for (const [channel, ...args] of calls) {
        await assert.rejects(call(core, BOB, channel, ...args), /Chat not found/, `${channel}, ${state}`);
      }
    };

    // Restarted, the chat is on disk only: the first to name it must not be able to take it.
    await core.shutdown();
    core = await startServer(dir);
    await assertAllRefused('before anyone has opened it');
    await call(core, ALICE, 'chat:snapshot', id);
    await assertAllRefused('while its owner has it open');
    await call(core, ALICE, 'queue:clear', id);
    await call(core, ALICE, 'queue:resume', id);

    const registry = core.compute as RuntimeRegistry;
    const { runtimeId, credential } = await registry.issue(ALICE, 'laptop');
    const compute = createComputeRuntime({ dataDir: mkdtempSync(join(tmpdir(), 'pengy-channels-compute-')), runtimeId });
    try {
      const [near, far] = createLinkPair();
      registry.accept((await registry.authenticate(credential))!, near);
      compute.runtime.attach(far);
      const folder = mkdtempSync(join(tmpdir(), 'pengy-channels-folder-'));
      const job = await registry.runtimeFor(ALICE)!.workspace.jobs.start(id, folder, 'sleep 20', { sandbox: UNSANDBOXED });
      let jobs: unknown[] = [];
      for (let i = 0; i < 100 && !jobs.length; i++) {
        await new Promise((resolve) => setTimeout(resolve, 25));
        jobs = await call<unknown[]>(core, ALICE, 'jobs:list', id);
      }

      for (const channel of ['jobs:output', 'jobs:kill']) {
        await assert.rejects(call(core, BOB, channel, job.id), /Chat not found/, channel);
      }

      await call(core, ALICE, 'jobs:kill', job.id);
    } finally {
      compute.runtime.stop();
      compute.jobs.killAll();
    }
  } finally {
    await core.shutdown();
    rmSync(dir, { recursive: true, force: true });
  }
});
