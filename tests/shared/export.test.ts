import { test } from 'node:test';
import assert from 'node:assert/strict';
import { exportFileName, threadToMarkdown } from '@mempengy/shared/export';
import type { ThreadItem } from '@mempengy/shared/ipc';

test('formats a conversation, skipping sub-agent output', () => {
  const items: ThreadItem[] = [
    { kind: 'user', text: 'Hi', at: 1 },
    { kind: 'event', at: 2, event: { type: 'token', ns: [], text: 'Hello ' } },
    { kind: 'event', at: 3, event: { type: 'token', ns: ['sub'], text: 'hidden' } },
    { kind: 'event', at: 4, event: { type: 'token', ns: [], text: 'there' } }
  ];
  assert.equal(threadToMarkdown('T', items), '# T\n\n## User\n\nHi\n\n## Assistant\n\nHello there\n');
});

test('makes safe file names', () => {
  assert.equal(exportFileName('a/b:c'), 'a b c.md');
  assert.equal(exportFileName(''), 'chat.md');
});

test('includes top-level reasoning only when asked', () => {
  const items: ThreadItem[] = [
    { kind: 'user', text: 'Hi', at: 1 },
    { kind: 'event', at: 2, event: { type: 'thought', ns: [], text: 'Let me ' } },
    { kind: 'event', at: 3, event: { type: 'thought', ns: [], text: 'think.' } },
    { kind: 'event', at: 4, event: { type: 'thought', ns: ['sub'], text: 'secret' } },
    { kind: 'event', at: 5, event: { type: 'token', ns: [], text: 'Done' } }
  ];
  const on = threadToMarkdown('T', items, { reasoning: true });
  assert.match(on, /<summary>Reasoning<\/summary>\n\nLet me think\.\n\n<\/details>\n\nDone/);
  assert.doesNotMatch(on, /secret/);
  assert.equal(threadToMarkdown('T', items), '# T\n\n## User\n\nHi\n\n## Assistant\n\nDone\n');
});

test('logs tool input and output only when asked, keeping output verbatim', () => {
  const items: ThreadItem[] = [
    { kind: 'user', text: 'Hi', at: 1 },
    { kind: 'event', at: 2, event: { type: 'tool_start', ns: [], call: { id: 'c1', name: 'read', args: { path: 'a.ts' } } } },
    { kind: 'event', at: 3, event: { type: 'tool_end', ns: [], id: 'c1', name: 'read', output: 'x\n\n\n```\ny' } },
    { kind: 'event', at: 4, event: { type: 'tool_start', ns: ['sub'], task: 't', call: { id: 'c2', name: 'hidden', args: {} } } },
    { kind: 'event', at: 5, event: { type: 'token', ns: [], text: 'Done' } }
  ];
  const on = threadToMarkdown('T', items, { toolCalls: true });
  assert.match(on, /Tool call: <code>read<\/code>/);
  assert.match(on, /"path": "a\.ts"/);
  assert.ok(on.includes('x\n\n\n```\ny'));
  assert.ok(on.includes('````\nx'));
  assert.doesNotMatch(on, /hidden/);
  const off = threadToMarkdown('T', items);
  assert.match(off, /> Used tool `read`/);
  assert.doesNotMatch(off, /a\.ts/);
});
