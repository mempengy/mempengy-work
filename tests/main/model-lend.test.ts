import { it } from 'node:test';
import assert from 'node:assert/strict';
import { lentProviderOf, parseLentModels, parseModelLend } from '@mempengy/shared/model-lend';
import { routingOf } from '@mempengy/shared/place-rpc';
import { channelOf } from '@mempengy/shared/contrib';
import { coreRouting } from '@mempengy/shared/ipc/routing';

const lend = { providerId: 'openai', key: 'k', kind: 'apiKey', model: 'desktop-openai:gpt-5' };

it('reads a lend of the right shape and nothing else', () => {
  assert.deepEqual(parseModelLend(lend), lend);
  assert.deepEqual(parseModelLend({ ...lend, variant: 'high', extra: 'dropped' }), { ...lend, variant: 'high' });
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

it('keeps only the fields of a listed model the cloud uses, each checked', () => {
  const listed = parseLentModels(
    [
      {
        id: 'gpt-5',
        name: 'GPT',
        variants: ['low', '', 7, 'high'],
        modalities: { input: ['text', 'image', 'smell'], output: ['text'] },
        vision: true,
        contextWindow: 1000.7,
        extra: 'dropped',
        provider: 'spoofed',
        source: 'spoofed'
      },
      { id: 'bare' },
      { name: 'no id' },
      { id: '' },
      'junk',
      null
    ],
    'desktop-openai'
  );
  assert.deepEqual(listed, [
    {
      provider: 'desktop-openai',
      id: 'gpt-5',
      name: 'GPT',
      variants: ['low', 'high'],
      modalities: { input: ['text', 'image'], output: ['text'] },
      vision: true,
      contextWindow: 1000
    },
    { provider: 'desktop-openai', id: 'bare' }
  ]);
  assert.throws(() => parseLentModels('nope', 'p'), /Invalid model list/);
  assert.throws(
    () =>
      parseLentModels(
        Array.from({ length: 1001 }, (_, i) => ({ id: String(i) })),
        'p'
      ),
    /Invalid model list/
  );
});

it("lets a feature say which of its calls can use a model, and routes them like the core's own", () => {
  assert.equal(routingOf(channelOf('huddle', 'start'))?.usesModel, true);
  assert.equal(routingOf(channelOf('huddle', 'end'))?.usesModel, true);
  assert.equal(routingOf(channelOf('huddle', 'stop'))?.usesModel, undefined, 'stopping starts nothing');
  assert.equal(routingOf(channelOf('huddle', 'listHats'))?.usesModel, undefined);
  assert.equal(routingOf('comments:ask')?.usesModel, true);
  assert.equal(routingOf('threads:list')?.usesModel, undefined);
});
