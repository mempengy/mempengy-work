import { test } from 'node:test';
import assert from 'node:assert/strict';
import { featureCopy, mergeWords } from '@mempengy/themes/feature-copy';

test('a theme rewords a feature field by field, and what it leaves out keeps the feature’s words', () => {
  const own = { tool: { done: 'Looked', doing: 'Looking' }, title: (name: string) => `${name} is busy`, stop: 'Stop' };
  const merged = mergeWords(own, { tool: { doing: 'Peeking' }, title: (name: string) => `${name} works` }) as typeof own;
  assert.deepEqual(merged.tool, { done: 'Looked', doing: 'Peeking' });
  assert.equal(merged.title('Pengy'), 'Pengy works');
  assert.equal(merged.stop, 'Stop');
  assert.equal(own.tool.doing, 'Looking', 'the feature’s own words are not changed');
});

test('a feature the theme does not mention keeps its own words', () => {
  const own = { stop: 'Stop' };
  assert.equal(featureCopy('no-such-feature', own), own);
});
