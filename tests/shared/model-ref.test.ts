import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findModel, formatModelRef, parseModelRef } from '../../src/shared/model-ref';

test('a model reference splits at the first colon only, and goes back together', () => {
  for (const [ref, provider, id] of [
    ['openai:gpt-5', 'openai', 'gpt-5'],
    ['ollama:qwen3:8b', 'ollama', 'qwen3:8b'],
    ['openrouter:meta-llama/llama-4:free', 'openrouter', 'meta-llama/llama-4:free']
  ]) {
    assert.deepEqual(parseModelRef(ref), { provider, id });
    assert.equal(formatModelRef(parseModelRef(ref)), ref);
  }
});

test('text that names no provider has an empty one', () => {
  assert.deepEqual(parseModelRef('gpt-5'), { provider: '', id: 'gpt-5' });
  assert.deepEqual(parseModelRef(''), { provider: '', id: '' });
  assert.equal(parseModelRef(':x').provider, '');
});

test('an entry is found by its whole reference', () => {
  const models = [
    { provider: 'a', id: 'm' },
    { provider: 'b', id: 'm', vision: true }
  ];
  assert.equal(findModel(models, 'b:m'), models[1]);
  assert.equal(findModel(models, 'm'), undefined);
  assert.equal(findModel(models, ''), undefined);
});
