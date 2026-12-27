import { test } from 'node:test';
import assert from 'node:assert/strict';

const page = globalThis as { window?: unknown; innerWidth?: number; addEventListener?: unknown; localStorage?: unknown };
page.window ??= {};
page.innerWidth ??= 1200;
page.addEventListener ??= () => undefined;
page.localStorage ??= { getItem: () => null, setItem: () => undefined, removeItem: () => undefined };
const { rendererFeatures } = await import('../../contrib/renderer');
const { provideFeatures } = await import('../../src/renderer/src/contrib-host/registry');
provideFeatures(rendererFeatures);
const { describeRequest, editableText, editedArgs } = await import('../../src/renderer/src/components/chat/approval-words');

const describe = (name: string, args: Record<string, unknown>) => describeRequest(name, args, 'Pengy');

test('saving to memory asks in plain words and shows only the note', () => {
  const words = describe('memory_save', { note: 'Prefers British English' });
  assert.equal(words.title, 'Remember this for future chats?');
  assert.equal(words.approve, 'Remember');
  assert.deepEqual(words.preview, { kind: 'text', text: 'Prefers British English' });
});

test('a saved file is named, located and read as text', () => {
  const words = describe('write_file', { file_path: 'reports/brief.md', content: '# Brief' });
  assert.equal(words.title, 'Save “brief.md”?');
  assert.equal(words.location, 'reports/brief.md');
  assert.deepEqual(words.preview, { kind: 'text', text: '# Brief' });
});

test('an edit shows the text before and after', () => {
  const { preview } = describe('edit_file', { file_path: 'notes.md', old_string: 'old', new_string: 'new' });
  assert.deepEqual(preview, { kind: 'changes', changes: [{ before: 'old', after: 'new', isEverywhere: false }] });
});

test('a connector tool lists its arguments and warns, and a tool of the app does not', () => {
  const words = describe('slack_post_message', { channel: '#launch' });
  assert.equal(words.title, 'Allow “Slack post message”?');
  assert.ok(words.hint);
  assert.deepEqual(words.preview, { kind: 'fields', fields: [{ label: 'Channel', value: '#launch' }] });
  assert.equal(describe('git_commit', { message: 'x' }).hint, undefined);
});

test('a note is edited as text and keeps its argument name', () => {
  assert.equal(editableText('memory_save', { note: 'a' }), 'a');
  assert.deepEqual(editedArgs('memory_save', { note: 'a' }, 'b'), { note: 'b' });
  assert.equal(editedArgs('memory_save', { note: 'a' }, '  '), null);
});

test('arguments that are not an object are refused', () => {
  assert.equal(editedArgs('slack_post_message', {}, '{'), null);
  assert.equal(editedArgs('slack_post_message', {}, '[1]'), null);
  assert.deepEqual(editedArgs('slack_post_message', {}, '{"a":1}'), { a: 1 });
});
