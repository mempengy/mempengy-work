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

test('reserving part of a document names the part when it has a name the user knows', () => {
  const labelOf = (part?: string) => toolMeta('artifact_claim', part ? { part } : {}).label;
  assert.equal(labelOf('heading:Costs: now and later'), 'Reserved “Costs: now and later”');
  assert.equal(labelOf('slide:3'), 'Reserved slide 3');
  assert.equal(labelOf('page'), 'Reserved the page');
  assert.equal(labelOf('node:n12'), 'Reserved a part to edit');
  assert.equal(labelOf(), 'Reserved a part to edit');
  assert.equal(toolMeta('artifact_release', { part: 'heading:Scope' }).label, 'Released “Scope”');
});
