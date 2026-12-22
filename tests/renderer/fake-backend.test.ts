import { test } from 'node:test';
import assert from 'node:assert/strict';

const page = globalThis as { window?: unknown; innerWidth?: number; addEventListener?: unknown; localStorage?: unknown };
page.window ??= {};
page.innerWidth ??= 1200;
page.addEventListener ??= () => undefined;
page.localStorage ??= { getItem: () => null, setItem: () => undefined, removeItem: () => undefined };
const { fake } = await import('../../src/renderer/src/dev/fakeBackend');

test('the preview answers as main does when a provider is connected', async () => {
  const result = await fake('settings:setKey', ['anthropic', 'k']);
  assert.equal(result.settings.keys.anthropic, true);
  assert.equal(result.settings.activeModel, 'anthropic:claude-opus-5-5');
});

test('a channel the preview does not answer fails, and says which', async () => {
  await assert.rejects(fake('huddle:end', ['t']), /huddle:end/);
});
