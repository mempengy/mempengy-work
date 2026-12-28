import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Place } from '@mempengy/shared/places';
import { canLendKeyTo } from '@mempengy/ui/state/key-sharing';

const cloud = (id: string, capabilities: Place['capabilities']): Place => ({
  id,
  url: 'https://cloud.example',
  name: 'Cloud',
  mode: 'server',
  auth: 'token',
  capabilities
});

test('a cloud that advertises byok offers to lend a key', () => {
  assert.equal(canLendKeyTo([cloud('a', ['byok'])], 'a'), true);
});

test('a cloud without byok does not offer to lend a key', () => {
  assert.equal(canLendKeyTo([cloud('a', ['livestreamBrowser'])], 'a'), false);
  assert.equal(canLendKeyTo([cloud('a', [])], 'a'), false);
});

test('a cloud that is not known yet, or this computer, does not offer it', () => {
  assert.equal(canLendKeyTo([], 'a'), false);
  assert.equal(canLendKeyTo([cloud('b', ['byok'])], 'a'), false);
  assert.equal(canLendKeyTo([cloud('a', ['byok'])], null), false);
});

test('the option appears once byok arrives', () => {
  assert.equal(canLendKeyTo([cloud('a', [])], 'a'), false);
  assert.equal(canLendKeyTo([cloud('a', ['byok'])], 'a'), true);
});
