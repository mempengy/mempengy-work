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

test('a draft names its subject, and counts words only for a long document', () => {
  assert.equal(draftLabel({ name: 'artifact_create', chars: 11_400 }), 'Creating a document · about 1,900 words');
  assert.equal(draftLabel({ name: 'huddle_hatch', chars: 5000, subject: { name: 'CFO' } }), 'Hatching CFO');
  assert.equal(draftLabel({ name: 'bash', chars: 20 }), 'Writing a command');
});
