import { test } from 'node:test';
import assert from 'node:assert/strict';
import { describeRequest, editableText, editedArgs, SHEET_PREVIEW_ROWS } from '../../src/renderer/src/components/chat/approval-words';

const describe = (name: string, args: Record<string, unknown>) => describeRequest(name, args, 'Pengy');

test('saving to memory asks in plain words and shows only the note', () => {
  const words = describe('memory_save', { note: 'Prefers British English' });
  assert.equal(words.title, 'Remember this for future chats?');
  assert.equal(words.approve, 'Remember');
  assert.deepEqual(words.preview, { kind: 'text', text: 'Prefers British English' });
});

test('a document is named, located and read as text with its links written out', () => {
  const words = describe('write_docx', { path: 'reports/brief.docx', markdown: '# Brief\n\n**Acme** [site](https://acme.com)' });
  assert.equal(words.title, 'Save “brief.docx”?');
  assert.equal(words.location, 'reports/brief.docx');
  assert.deepEqual(words.preview, { kind: 'text', text: 'Brief\n\nAcme [site](https://acme.com)' });
});

test('a long sheet is cut short but says how many rows it has', () => {
  const rows = Array.from({ length: SHEET_PREVIEW_ROWS + 3 }, (_, i) => [i, null]);
  const { preview } = describe('write_xlsx', { path: 'a.xlsx', sheets: [{ name: 'Data', rows }] });
  assert.ok(preview.kind === 'sheets');
  assert.equal(preview.sheets[0].rows.length, SHEET_PREVIEW_ROWS);
  assert.equal(preview.sheets[0].rowCount, SHEET_PREVIEW_ROWS + 3);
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
