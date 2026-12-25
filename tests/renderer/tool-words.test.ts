// Run: npm test
import './page-stub';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TOOLS } from '../../src/shared/policy';
import { rendererFeatures } from '../../contrib/renderer';
import { featureToolWords, provideFeatures } from '../../src/renderer/src/contrib-host/registry';
import { toolMeta, WORDS } from '../../src/renderer/src/components/chat/tool-words';
import { draftLabel } from '../../src/renderer/src/components/chat/draft-words';
import { fillChatSlots } from '../../src/renderer/src/chat-slots';
import { HUDDLE_TOOL_SLOTS } from '../../contrib/huddle/window/tool-words';

provideFeatures(rendererFeatures); // the window hands the features in when it starts
fillChatSlots(HUDDLE_TOOL_SLOTS); // the huddle fills these when the window starts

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

test('every tool has words of its own, so none shows its raw name', () => {
  assert.deepEqual(
    Object.keys(TOOLS).filter((name) => !WORDS[name] && !HUDDLE_TOOL_SLOTS.toolWords?.[name] && !featureToolWords(name)),
    []
  );
});

test('a step says what it looked for or whom it wrote to, when that is known', () => {
  assert.equal(toolMeta('web_search', { query: 'churn' }).label, 'Searched the web for “churn”');
  assert.equal(toolMeta('web_search', {}, true).label, 'Searching the web');
  assert.equal(toolMeta('web_fetch', { url: 'https://acme.com/pricing' }).label, 'Read acme.com');
  assert.equal(toolMeta('web_fetch', {}, true).label, 'Reading a web page');
  assert.equal(toolMeta('huddle_tell', { member: 'CFO' }).label, 'Sent a message to CFO');
  assert.equal(toolMeta('git_switch', {}, true).label, 'Switching to the branch');
});
