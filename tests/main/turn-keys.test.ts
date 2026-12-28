import { it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { runInThread } from '@mempengy/core/agent/providers/thread-context';
import { chatAccessFor, carryingLend, NO_LENT_KEY, TurnKeys } from '@mempengy/server/turn-keys';
import type { ModelLend } from '@mempengy/shared/model-lend';

const LEND: ModelLend = { providerId: 'openai', key: 'sentinel-key-value', kind: 'oauth', model: 'desktop-openai:gpt-5', variant: 'high' };

function setup(lastModel?: string) {
  const keys = new TurnKeys();
  const access = chatAccessFor(keys, { lastModelOf: () => lastModel, isLentModel: (model) => model.startsWith('desktop-') });

  return { keys, access };
}

it("holds a key per chat, hands it only to the provider it belongs to, and gives the chat's model and variant", () => {
  const { keys } = setup();
  keys.grant('chat-1', LEND);
  assert.deepEqual(keys.keyOf('chat-1', 'openai'), { key: 'sentinel-key-value', kind: 'oauth' });
  assert.equal(keys.keyOf('chat-1', 'anthropic'), undefined);
  assert.equal(keys.keyOf('chat-2', 'openai'), undefined);
  assert.equal(keys.keyOf(undefined, 'openai'), undefined);
  assert.equal(keys.modelOf('chat-1'), 'desktop-openai:gpt-5');
  assert.equal(keys.variantOf('chat-1', 'desktop-openai:gpt-5'), 'high');
  assert.equal(keys.variantOf('chat-1', 'desktop-openai:other'), undefined);

  keys.release('chat-1');
  assert.equal(keys.lendOf('chat-1'), undefined);
  keys.grant('chat-2', LEND);
  keys.clear();
  assert.equal(keys.lendOf('chat-2'), undefined);
});

it('takes the key of the request being handled, and only while that request is the one asking', async () => {
  const { keys, access } = setup();
  await carryingLend(LEND, () => access.adopt('chat-1'));
  assert.equal(keys.lendOf('chat-1')?.key, 'sentinel-key-value');

  // Work the request started goes on in its context after it has answered: it must not take the key again.
  keys.release('chat-1');
  let later: (() => void) | undefined;
  await carryingLend(LEND, () => {
    later = () => access.adopt('chat-1');
  });
  later?.();
  assert.equal(keys.lendOf('chat-1'), undefined);
});

it('keeps what a chat holds when work with no request starts it', () => {
  const { keys, access } = setup();
  keys.grant('chat-1', LEND);
  access.adopt('chat-1');
  assert.equal(keys.lendOf('chat-1')?.key, 'sentinel-key-value');
});

it("lets a chat started from inside another chat's turn use that turn's key", () => {
  const { keys, access } = setup();
  keys.grant('lead', LEND);
  runInThread('lead', () => access.adopt('worker'));
  assert.equal(keys.lendOf('worker')?.key, 'sentinel-key-value');
  runInThread('lead', () => access.adopt('lead'));
  runInThread('nobody-lent', () => access.adopt('other'));
  assert.equal(keys.lendOf('other'), undefined);
});

it('refuses work nobody sent a key for only in a chat that last ran on a lent model', async () => {
  const lent = setup('desktop-openai:gpt-5');
  assert.equal(lent.access.refusal('chat-1'), NO_LENT_KEY);
  lent.keys.grant('chat-1', LEND);
  assert.equal(lent.access.refusal('chat-1'), undefined, 'it holds a key');
  lent.keys.release('chat-1');
  assert.equal(await carryingLend(undefined, () => lent.access.refusal('chat-1')), undefined, "a person who is not lending now chose the server's model");

  assert.equal(setup('openai:gpt-5').access.refusal('chat-1'), undefined);
  assert.equal(setup(undefined).access.refusal('chat-1'), undefined);
});

it('says nothing about a key in what it logs, with debugging on', async () => {
  const log = mock.method(console, 'log', () => undefined);
  const previous = process.env.PENGY_DEBUG_BYOK;
  process.env.PENGY_DEBUG_BYOK = 'true';
  try {
    const { keys, access } = setup();
    await carryingLend(LEND, () => access.adopt('chat-1'));
    keys.release('chat-1');
    assert.ok(log.mock.callCount() >= 2, 'the key was held and let go, and the log says so');
    for (const call of log.mock.calls) {
      assert.doesNotMatch(String(call.arguments[0]), /sentinel-key-value/);
      assert.doesNotMatch(String(call.arguments[0]), /chat-1/, 'a chat is named by a short hash');
    }
  } finally {
    if (previous === undefined) {
      delete process.env.PENGY_DEBUG_BYOK;
    } else {
      process.env.PENGY_DEBUG_BYOK = previous;
    }

    mock.restoreAll();
  }
});
