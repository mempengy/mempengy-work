import { test } from 'node:test';
import assert from 'node:assert/strict';
import { kindHas, kindsWith } from '../../src/shared/thread-kinds';

test('a feature declares its kinds of chat, and the core asks by trait', () => {
  assert.deepEqual(kindsWith('inheritsSandbox'), ['worker']);
  assert.deepEqual(kindsWith('isInternal'), ['worker']);
  assert.equal(kindHas('worker', 'worksAlone'), true);
  assert.equal(kindHas('chat', 'worksAlone'), false);
  assert.equal(kindHas('side', 'isInternal'), false, 'the core keeps its own kinds out of the traits');
  assert.equal(kindHas(null, 'worksAlone'), false);
});
