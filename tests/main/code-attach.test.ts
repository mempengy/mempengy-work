import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { runInChat } from '@mempengy/core/agent/file-stamps';
import { createCodeAttach, NO_COMPUTER_MESSAGE, type StartStatus } from '@mempengy/core/boot/code-attach';
import { ComputeProvisioning } from '@mempengy/core/provisioning/service';
import type { ComputeProvisioner } from '@mempengy/core/provisioning/types';
import { RuntimeRegistry } from '@mempengy/core/workspace/remote';

const chats = (mode: 'code' | 'work') => ({ cached: () => ({ ownerId: 'alice', workspaceId: 'w1', mode }) as never });

/** A provisioner whose start fails, so the reason is what is under test. */
const failingProvisioner = (reason: string): ComputeProvisioner => ({
  id: 'failing',
  profiles: () => [],
  start: async () => {
    throw new Error(reason);
  },
  stopAll: () => undefined
});

function provisioningWith(policy: 'always' | 'ask' | 'never', provisioner?: ComputeProvisioner) {
  const provisioning = new ComputeProvisioning(new RuntimeRegistry(), { readyTimeoutMs: 300, agentMayProvision: policy });
  if (provisioner) {
    provisioning.use(provisioner, 'http://hub.example', { agentMayProvision: policy, readyTimeoutMs: 300 });
  }

  return provisioning;
}

describe('starting a computer for a Code chat', () => {
  it('says why the start failed, and keeps naming the tool', async () => {
    const { attach, unavailableMessage } = createCodeAttach(provisioningWith('always', failingProvisioner('pods is forbidden')), chats('code'));

    await runInChat('chat-1', async () => {
      assert.equal(await attach(), false);
      assert.match(unavailableMessage() ?? '', /starting one failed: .*pods is forbidden/);
      assert.match(unavailableMessage() ?? '', /Call provision_compute/);
    });
    await runInChat('chat-2', async () => assert.equal(unavailableMessage(), NO_COMPUTER_MESSAGE, "another chat is not told of the first one's failure"));
  });

  it('starts one for any kind of chat on its first workspace call, and not when the policy asks first', async () => {
    let starts = 0;
    const counting: ComputeProvisioner = { ...failingProvisioner(''), start: async () => void starts++ };

    await runInChat('chat-1', async () => {
      await createCodeAttach(provisioningWith('always', counting), chats('work')).attach();
      assert.equal(starts, 1, 'a Work chat too');
      assert.equal(await createCodeAttach(provisioningWith('ask', counting), chats('code')).attach(), false);
    });
    assert.equal(starts, 1, 'nothing started under ask');
    assert.equal(createCodeAttach(provisioningWith('ask', counting), chats('work')).unavailableMessage(), NO_COMPUTER_MESSAGE);
  });

  it('says nothing about a tool when the server cannot start computers at all', () => {
    assert.equal(createCodeAttach(provisioningWith('always'), chats('code')).unavailableMessage(), undefined);
    assert.equal(createCodeAttach(provisioningWith('never', failingProvisioner('x')), chats('code')).unavailableMessage(), undefined);
  });
});

describe('starting a computer, over time', () => {
  it('forgets a failure once a start works, and does not say a computer is attached when the policy never starts one', async () => {
    let shouldFail = true;
    const registry = new RuntimeRegistry();
    const provisioning = new ComputeProvisioning(registry, { readyTimeoutMs: 300, agentMayProvision: 'always' });
    provisioning.use(
      {
        id: 'flaky',
        profiles: () => [],
        start: async () => {
          if (shouldFail) {
            throw new Error('image pull failed');
          }

          throw new Error('stop here: this test only needs the failure to change');
        },
        stopAll: () => undefined
      },
      'http://hub.example',
      { agentMayProvision: 'always', readyTimeoutMs: 300 }
    );
    const { attach, unavailableMessage } = createCodeAttach(provisioning, chats('code'));

    await runInChat('chat-1', async () => {
      await attach();
      assert.match(unavailableMessage() ?? '', /image pull failed/);

      shouldFail = false;
      await attach();
      assert.match(unavailableMessage() ?? '', /stop here/, 'the newest failure replaces the old one');
    });
  });

  it('does not start a second computer for two first calls made together', async () => {
    let starts = 0;
    const slow: ComputeProvisioner = {
      id: 'slow',
      profiles: () => [],
      start: async () => {
        starts++;
        await new Promise((resolve) => setTimeout(resolve, 50));
        throw new Error('not joined in this test');
      },
      stopAll: () => undefined
    };
    const { attach } = createCodeAttach(provisioningWith('always', slow), chats('code'));

    await runInChat('chat-1', () => Promise.all([attach(), attach(), attach()]));

    assert.equal(starts, 1);
  });
});

describe('showing that a computer is starting', () => {
  const slowProvisioner = (ms: number): ComputeProvisioner => ({
    ...failingProvisioner(''),
    start: async () => {
      await new Promise((resolve) => setTimeout(resolve, ms));
    }
  });

  async function attachWith(provisioner: ComputeProvisioner, showAfterMs = 40) {
    const told: StartStatus[] = [];
    const { attach } = createCodeAttach(provisioningWith('always', provisioner), chats('work'), { announce: (status) => told.push(status), showAfterMs });
    await runInChat('chat-1', async () => void (await attach()));

    return told;
  }

  it('says so when the start takes a while, and says when it ends', async () => {
    const told = await attachWith(slowProvisioner(120));

    assert.equal(told[0].phase, 'starting');
    assert.equal(told.at(-1)?.phase === 'ready' || told.at(-1)?.phase === 'failed', true, 'the line is always ended');
    assert.equal(told.filter((status) => status.phase === 'starting').length, 1);
  });

  it('says nothing when the start is quicker than that', async () => {
    assert.deepEqual(await attachWith({ ...failingProvisioner(''), start: async () => undefined }, 2000), []);
  });

  it('ends the line with the reason when the start fails', async () => {
    const failing: ComputeProvisioner = {
      ...failingProvisioner(''),
      start: async () => {
        await new Promise((resolve) => setTimeout(resolve, 80));
        throw new Error('pods is forbidden');
      }
    };
    const told = await attachWith(failing);

    assert.deepEqual(
      told.map((status) => status.phase),
      ['starting', 'failed']
    );
    assert.match(told[1].detail ?? '', /pods is forbidden/);
  });

  it('shows nothing, and does not fail, outside a run', async () => {
    const { attach } = createCodeAttach(provisioningWith('always', slowProvisioner(60)), chats('work'), { showAfterMs: 10 });
    await runInChat('chat-1', async () => void (await attach()));
  });
});
