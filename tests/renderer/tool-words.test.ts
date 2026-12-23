// Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toolMeta } from '../../src/renderer/src/components/chat/tool-words';
import { draftLabel } from '../../src/renderer/src/components/chat/draft-words';

test('a call whose title is not known yet says what it makes, without empty quotes', () => {
  assert.equal(toolMeta('artifact_create', {}, true).label, 'Creating a document');
  assert.equal(toolMeta('artifact_create', { title: 'Pricing' }, true).label, 'Creating “Pricing”');
  assert.equal(toolMeta('flow_create', {}, true).label, 'Drawing flow');
  assert.equal(toolMeta('huddle_hatch', {}, true).label, 'Hatching an expert');
});

test('a draft names its subject, and says nothing of its size', () => {
  assert.equal(draftLabel({ name: 'artifact_create' }), 'Creating a document');
  assert.equal(draftLabel({ name: 'huddle_hatch', subject: { name: 'CFO' } }), 'Hatching CFO');
  assert.equal(draftLabel({ name: 'bash' }), 'Writing a command');
});
