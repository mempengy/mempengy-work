import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AIMessage, HumanMessage, ToolMessage } from '@langchain/core/messages';
import { dedupeReads, hasRecentUnchangedRead } from '../../src/main/agent/read-dedup';
import { forgetStamps, noteFile } from '../../src/main/agent/file-stamps';
import { shapeShellOutput } from '../../src/main/sandbox/local';

test('hasRecentUnchangedRead matches identical recent reads and invalidates on edits or bash', () => {
  const base = [
    new HumanMessage('go'),
    new AIMessage({ content: '', tool_calls: [{ id: 'r1', name: 'read_file', args: { file_path: '/src/a.ts', offset: 1, limit: 50 } }] }),
    new ToolMessage({ content: 'const a = 1', tool_call_id: 'r1', name: 'read_file' })
  ];
  assert.equal(hasRecentUnchangedRead(base, { file_path: '/src/a.ts', offset: 1, limit: 50 }), true);
  assert.equal(hasRecentUnchangedRead(base, { file_path: 'src/a.ts', offset: 1, limit: 50 }), true);
  assert.equal(hasRecentUnchangedRead(base, { file_path: '/src/a.ts', offset: 51, limit: 50 }), false);
  const afterEdit = [...base, new ToolMessage({ content: 'edited', tool_call_id: 'e1', name: 'edit_file' })];
  assert.equal(hasRecentUnchangedRead(afterEdit, { file_path: '/src/a.ts', offset: 1, limit: 50 }), false);
  const afterBash = [...base, new ToolMessage({ content: 'ok', tool_call_id: 'b1', name: 'bash' })];
  assert.equal(hasRecentUnchangedRead(afterBash, { file_path: '/src/a.ts', offset: 1, limit: 50 }), false);
});

test('dedupeReads skips unchanged repeat reads and re-reads when the file changed on disk', async () => {
  forgetStamps();
  const dir = mkdtempSync(join(tmpdir(), 'dedup-'));
  const file = join(dir, 'a.ts');
  writeFileSync(file, 'export const v = 1\n');
  noteFile(file, 'T1');
  const messages = [
    new HumanMessage('go'),
    new AIMessage({ content: '', tool_calls: [{ id: 'r1', name: 'read_file', args: { file_path: '/a.ts' } }] }),
    new ToolMessage({ content: 'export const v = 1\n', tool_call_id: 'r1', name: 'read_file' })
  ];
  const mw = dedupeReads() as unknown as { wrapToolCall: (req: unknown, next: () => Promise<ToolMessage>) => Promise<ToolMessage> };
  let ran = 0;
  const handler = async () => {
    ran++;

    return new ToolMessage({ content: 'fresh', tool_call_id: 'r2', name: 'read_file' });
  };

  const req = {
    toolCall: { id: 'r2', name: 'read_file', args: { file_path: '/a.ts' } },
    state: { messages },
    runtime: { configurable: { workspace: dir, thread_id: 'T1' } }
  };
  const first = await mw.wrapToolCall(req, handler);
  assert.equal(ran, 0);
  assert.match(String(first.content), /Unchanged since your recent read_file/);

  // External change on disk invalidates the stamp, so the real read runs.
  writeFileSync(file, 'export const v = 2\n');
  const second = await mw.wrapToolCall(req, handler);
  assert.equal(ran, 1);
  assert.equal(String(second.content), 'fresh');
});

test('shapeShellOutput strips ANSI codes, collapses carriage-return progress, and keeps head+tail on truncation', () => {
  const noisy = '\x1b[32mBuilding...\x1b[0m\n10%\r50%\r100% done\nError: boom\n';
  const clean = shapeShellOutput(noisy, 500);
  assert.equal(clean.truncated, false);
  assert.equal(clean.text, 'Building...\n100% done\nError: boom\n');

  const huge = 'HEADER_LINE\n' + 'x'.repeat(2000) + '\nFINAL_ERROR: test failed\n';
  const cut = shapeShellOutput(huge, 200);
  assert.equal(cut.truncated, true);
  assert.match(cut.text, /^HEADER_LINE/);
  assert.match(cut.text, /characters truncated from middle/);
  assert.match(cut.text, /FINAL_ERROR: test failed\n$/);
});
