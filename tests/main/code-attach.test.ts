import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { runInChat } from '@mempengy/core/agent/file-stamps';
import { createCodeAttach, NO_COMPUTER_MESSAGE } from '@mempengy/core/boot/code-attach';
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
