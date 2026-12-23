import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findModel, formatModelRef, modelLabel, parseModelRef } from '../../src/shared/model-ref';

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

test('a model is called by its name, and by its id when it has none or is not listed', () => {
  const models = [
    { provider: 'a', id: 'm-1', name: 'Model One' },
    { provider: 'a', id: 'm-2' }
  ];
  assert.equal(modelLabel(models, 'a:m-1'), 'Model One');
  assert.equal(modelLabel(models, 'a:m-2'), 'm-2');
  assert.equal(modelLabel(models, 'a:gone'), 'gone');
  assert.equal(modelLabel(models, 'gone'), 'gone');
});

test('two models of one provider that share a name are told apart by id', () => {
  const models = [
    { provider: 'a', id: 'm', name: 'Model' },
    { provider: 'a', id: 'm-0101', name: 'Model' },
    { provider: 'b', id: 'm', name: 'Model' }
  ];
  assert.equal(modelLabel(models, 'a:m-0101'), 'Model (m-0101)');
  assert.equal(modelLabel(models, 'b:m'), 'Model');
});
