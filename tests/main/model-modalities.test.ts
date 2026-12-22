import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseModelModalities } from '../../src/main/agent/providers/helpers';

test('file types count as their kind of input', () => {
  const m = parseModelModalities({ modalities: { input: ['text', 'image/png', 'image/jpeg', 'video/mp4', 'application/pdf', 'audio/wav'], output: ['text'] } });
  assert.deepEqual(m, { modalities: { input: ['text', 'image', 'video', 'pdf', 'audio'], output: ['text'] }, vision: true });
});

test('plain names still work, and text alone is not vision', () => {
  assert.equal(parseModelModalities({ input_modalities: ['text', 'image'] }).vision, true);
  assert.equal(parseModelModalities({ input_modalities: ['text', 'file'] }).vision, false);
});
