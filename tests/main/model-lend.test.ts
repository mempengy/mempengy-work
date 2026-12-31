import { it } from 'node:test';
import assert from 'node:assert/strict';
import { lentProviderOf, parseModelLend } from '@mempengy/shared/model-lend';
import { routingOf } from '@mempengy/shared/place-rpc';
import { channelOf } from '@mempengy/shared/contrib';
import { coreRouting } from '@mempengy/shared/ipc/routing';
import { ChatLends } from '@mempengy/core/chat-lends';
import { runInThread } from '@mempengy/core/agent/providers/thread-context';
import { createContainerModels } from '@mempengy/core/container/runtime/models';
import { KeyLender } from '@mempengy/core/remote/key-lender';

const lend = { providerId: 'openai', key: 'k', kind: 'apiKey', model: 'desktop-openai:gpt-5' };

it('reads a lend of the right shape and nothing else', () => {
  assert.deepEqual(parseModelLend(lend), lend);
  assert.deepEqual(
    parseModelLend({ ...lend, variant: 'high', modalities: { input: ['text', 'image', 'pdf'], output: ['text'] }, contextWindow: 200_000, extra: 'dropped' }),
    {
      ...lend,
      variant: 'high',
      modalities: { input: ['text', 'image', 'pdf'], output: ['text'] },
      contextWindow: 200_000
    }
  );
  assert.equal(parseModelLend(undefined), undefined);
  assert.equal(parseModelLend(null), undefined);
});

it('refuses a lend that is incomplete, mistyped or too large', () => {
  for (const bad of [
    'text',
    7,
    [],
    { ...lend, providerId: '' },
    { ...lend, key: 1 },
    { ...lend, kind: 'token' },
    { ...lend, model: undefined },
    { ...lend, variant: '' },
    { ...lend, modalities: 'image' },
    { ...lend, modalities: { input: ['smell'] } },
    { ...lend, modalities: { input: ['text'], output: ['invalid'] } },
    { ...lend, contextWindow: 0 },
    { ...lend, contextWindow: 12.5 },
    { ...lend, key: 'x'.repeat(20_000) }
  ]) {
    assert.throws(() => parseModelLend(bad), /Invalid model lend/);
  }
});

it('names the provider a lent model belongs to', () => {
  assert.equal(lentProviderOf('desktop-openai:gpt-5'), 'openai');
  assert.equal(lentProviderOf('desktop-opencode-go:model:with:colons'), 'opencode-go');
  assert.equal(lentProviderOf('openai:gpt-5'), undefined);
  assert.equal(lentProviderOf('desktop-'), undefined);
  assert.equal(lentProviderOf(undefined), undefined);
  assert.equal(lentProviderOf(42), undefined);
});

it('marks exactly the calls that can start model work, so a key travels with them and nothing else', () => {
  const marked = Object.entries(coreRouting)
    .filter(([, routing]) => routing.usesModel)
    .map(([channel]) => channel)
    .sort();
  assert.deepEqual(marked, [
    'agent:answer',
    'agent:compact',
    'agent:resume',
    'agent:resumeLost',
    'agent:send',
    'chat:submit',
    'comments:add',
    'comments:ask',
    'comments:reply',
    'queue:release',
    'queue:resume',
    'queue:sendNow'
  ]);
});

it("lets a feature say which of its calls can use a model, and routes them like the core's own", () => {
  assert.equal(routingOf(channelOf('huddle', 'start'))?.usesModel, true);
  assert.equal(routingOf(channelOf('huddle', 'end'))?.usesModel, true);
  assert.equal(routingOf(channelOf('huddle', 'stop'))?.usesModel, undefined, 'stopping starts nothing');
  assert.equal(routingOf(channelOf('huddle', 'listHats'))?.usesModel, undefined);
  assert.equal(routingOf('comments:ask')?.usesModel, true);
  assert.equal(routingOf('threads:list')?.usesModel, undefined);
});

it('carries modalities and contextWindow from Desktop model listings to container lent providers', () => {
  const lender = new KeyLender(() => ({ key: 'secret-key', kind: 'apiKey' }));
  lender.noteOffered('cloud', { id: 'openrouter', label: 'OpenRouter', supportsUsageLimits: false } as never, [
    { id: 'z-ai/glm-5', name: 'GLM-5', modalities: { input: ['text', 'image', 'pdf'], output: ['text'] }, contextWindow: 200_000 } as never
  ]);
  lender.noteSelection('cloud', 'desktop-openrouter:z-ai/glm-5');
  const lent = lender.lendFor('cloud');
  assert.deepEqual(lent?.modalities, { input: ['text', 'image', 'pdf'], output: ['text'] });
  assert.equal(lent?.contextWindow, 200_000);

  const lends = new ChatLends();
  lends.grant('chat-1', { providerId: lent!.providerId, model: lent!.model, modalities: lent!.modalities, contextWindow: lent!.contextWindow });
  const provider = createContainerModels([], lends).find((entry) => entry.meta.id === 'desktop-openrouter');
  assert.ok(provider);

  runInThread('chat-1', () => {
    assert.equal(provider.supportsModality(undefined, 'z-ai/glm-5', 'image'), true);
    assert.equal(provider.supportsModality(undefined, 'z-ai/glm-5', 'pdf'), true);
    assert.equal(provider.supportsModality(undefined, 'z-ai/glm-5', 'audio'), false);
    assert.equal(provider.getContextWindow(undefined, 'z-ai/glm-5'), 200_000);
  });
  // Without an active lend for the chat, falls back to the name heuristic.
  assert.equal(provider.supportsModality(undefined, 'z-ai/glm-5', 'image'), false);
});
