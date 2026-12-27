import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, statSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AIMessage, HumanMessage, ToolMessage } from '@langchain/core/messages';
import { dedupeReads, hasRecentUnchangedRead } from '@mempengy/core/agent/read-dedup';
import { projectDeduplicatedReads } from '@mempengy/core/agent/read-projection';
import { currentFileVersion, forgetStamps, noteFile } from '@mempengy/core/agent/file-stamps';
import { shapeShellOutput } from '@mempengy/core/sandbox/local';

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
  const messages: (HumanMessage | AIMessage | ToolMessage)[] = [new HumanMessage('go')];
  const mw = dedupeReads() as unknown as { wrapToolCall: (req: unknown, next: (request?: unknown) => Promise<ToolMessage>) => Promise<ToolMessage> };
  let ran = 0;
  const req = {
    toolCall: { id: 'r1', name: 'read_file', args: { file_path: '/a.ts' } },
    state: { messages },
    runtime: { configurable: { workspace: dir, thread_id: 'T1' } }
  };
  const first = await mw.wrapToolCall(req, async () => {
    ran++;
    noteFile(file, 'T1');

    return new ToolMessage({ content: 'export const v = 1\n', tool_call_id: 'r1', name: 'read_file' });
  });
  messages.push(new AIMessage({ content: '', tool_calls: [{ id: 'r1', name: 'read_file', args: { file_path: '/a.ts' } }] }), first);
  const repeated = await mw.wrapToolCall({ ...req, toolCall: { ...req.toolCall, id: 'r2' } }, async () => {
    ran++;
    noteFile(file, 'T1');

    return new ToolMessage({ content: 'fresh', tool_call_id: 'r2', name: 'read_file' });
  });
  assert.equal(ran, 1);
  assert.equal(String(repeated.content), 'export const v = 1\n', 'the saved result keeps the source text until projection');
  assert.equal(repeated.additional_kwargs?.deduplicatedReadFrom, 'r1');

  // External change on disk invalidates the stamp, so the real read runs.
  writeFileSync(file, 'export const v = 2\n');
  const second = await mw.wrapToolCall({ ...req, toolCall: { ...req.toolCall, id: 'r3' } }, async () => {
    ran++;
    noteFile(file, 'T1');

    return new ToolMessage({ content: 'fresh', tool_call_id: 'r3', name: 'read_file' });
  });
  assert.equal(ran, 2);
  assert.equal(String(second.content), 'fresh');
});

test('only the final projected copy is shortened when its successful source is still present', async () => {
  const sourceText = 'export const value = 7;\n\nProject rule: keep this module pure.';
  const version = { root: '/work', path: 'src/a.ts', version: 'tree-a' };
  const source = new ToolMessage({ content: sourceText, tool_call_id: 'source', name: 'read_file', additional_kwargs: { fileReadVersion: version } });
  const repeated = new ToolMessage({
    content: sourceText,
    tool_call_id: 'repeat',
    name: 'read_file',
    additional_kwargs: { fileReadVersion: version, deduplicatedReadFrom: 'source', deduplicatedReadPath: '/src/a.ts' }
  });
  const messages = [
    new AIMessage({ content: '', tool_calls: [{ id: 'source', name: 'read_file', args: { file_path: '/src/a.ts' } }] }),
    source,
    new AIMessage({ content: '', tool_calls: [{ id: 'repeat', name: 'read_file', args: { file_path: '/src/a.ts' } }] }),
    repeated
  ];
  const middleware = projectDeduplicatedReads() as unknown as {
    wrapModelCall: (request: { messages: unknown[] }, handler: (request: { messages: unknown[] }) => Promise<unknown>) => Promise<unknown>;
  };
  let sent: unknown[] = [];
  const response = await middleware.wrapModelCall({ messages }, async (request) => {
    sent = request.messages;

    return 'ok';
  });

  assert.equal(response, 'ok');
  assert.equal(String((sent[3] as ToolMessage).content).includes('Unchanged since'), true);
  assert.equal(String(repeated.content), sourceText, 'the checkpointed message stays complete');
  assert.equal(String(source.content), sourceText, 'the source message stays complete');
  assert.equal(sent[2], messages[2], 'tool call ordering is preserved');
});

test('the final projection keeps source text when compaction hides its earlier read', async () => {
  const sourceText = 'export const value = 7;\n\nProject rule: keep this module pure.';
  const version = { root: '/work', path: 'src/a.ts', version: 'tree-a' };
  const hidden = new ToolMessage({ content: '[Earlier read_file result cleared. Use the tool call to reread it.]', tool_call_id: 'source', name: 'read_file' });
  const repeated = new ToolMessage({
    content: sourceText,
    tool_call_id: 'repeat',
    name: 'read_file',
    additional_kwargs: { fileReadVersion: version, deduplicatedReadFrom: 'source', deduplicatedReadPath: '/src/a.ts' }
  });
  const messages = [
    new AIMessage({ content: 'summary', tool_calls: [{ id: 'source', name: 'read_file', args: { file_path: '/src/a.ts' } }] }),
    hidden,
    new AIMessage({ content: '', tool_calls: [{ id: 'repeat', name: 'read_file', args: { file_path: '/src/a.ts' } }] }),
    repeated
  ];
  const middleware = projectDeduplicatedReads() as unknown as {
    wrapModelCall: (request: { messages: unknown[] }, handler: (request: { messages: unknown[] }) => Promise<unknown>) => Promise<unknown>;
  };
  let sent: unknown[] = [];
  await middleware.wrapModelCall({ messages }, async (request) => {
    sent = request.messages;

    return 'ok';
  });

  assert.equal((sent[3] as ToolMessage).content, sourceText);
  assert.equal((sent[3] as ToolMessage).tool_call_id, 'repeat');
  assert.equal(repeated.content, sourceText, 'the saved read keeps source text and local rules');
});

test('a visible source result without its call cannot justify shortening', async () => {
  const content = 'source text stays available';
  const version = { root: '/work', path: 'a.ts', version: 'tree-a' };
  const source = new ToolMessage({ content, tool_call_id: 'source', name: 'read_file', additional_kwargs: { fileReadVersion: version } });
  const repeated = new ToolMessage({
    content,
    tool_call_id: 'repeat',
    name: 'read_file',
    additional_kwargs: { fileReadVersion: version, deduplicatedReadFrom: 'source', deduplicatedReadPath: '/a.ts' }
  });
  const messages = [source, new AIMessage({ content: '', tool_calls: [{ id: 'repeat', name: 'read_file', args: { file_path: '/a.ts' } }] }), repeated];
  const middleware = projectDeduplicatedReads() as unknown as {
    wrapModelCall: (request: { messages: unknown[] }, handler: (request: { messages: unknown[] }) => Promise<unknown>) => Promise<unknown>;
  };
  let sent: unknown[] = [];
  await middleware.wrapModelCall({ messages }, async (request) => {
    sent = request.messages;

    return 'ok';
  });

  assert.equal((sent[2] as ToolMessage).content, content);
});

test('parallel repeated reads stay adjacent and rule changes keep their complete current text', async () => {
  const sourceText = 'const value = 7;\n\nProject rule: keep this module pure.';
  const version = { root: '/work', path: 'src/a.ts', version: 'tree-a' };
  const source = new ToolMessage({ content: sourceText, tool_call_id: 'source', name: 'read_file', additional_kwargs: { fileReadVersion: version } });
  const repeated = (id: string, content = sourceText) =>
    new ToolMessage({
      content,
      tool_call_id: id,
      name: 'read_file',
      additional_kwargs: { fileReadVersion: version, deduplicatedReadFrom: 'source', deduplicatedReadPath: '/src/a.ts' }
    });
  const currentRule = repeated('changed-rule', `${sourceText}\n\nUpdated project rule: keep exports explicit.`);
  const messages = [
    new AIMessage({ content: '', tool_calls: [{ id: 'source', name: 'read_file', args: { file_path: '/src/a.ts' } }] }),
    source,
    new AIMessage({
      content: '',
      tool_calls: [
        { id: 'parallel-a', name: 'read_file', args: { file_path: '/src/a.ts' } },
        { id: 'parallel-b', name: 'read_file', args: { file_path: '/src/a.ts' } }
      ]
    }),
    repeated('parallel-a'),
    repeated('parallel-b'),
    new AIMessage({ content: '', tool_calls: [{ id: 'changed-rule', name: 'read_file', args: { file_path: '/src/a.ts' } }] }),
    currentRule
  ];
  const middleware = projectDeduplicatedReads() as unknown as {
    wrapModelCall: (request: { messages: unknown[] }, handler: (request: { messages: unknown[] }) => Promise<unknown>) => Promise<unknown>;
  };
  let sent: unknown[] = [];
  await middleware.wrapModelCall({ messages }, async (request) => {
    sent = request.messages;

    return 'ok';
  });

  assert.match(String((sent[3] as ToolMessage).content), /Unchanged since your recent read_file/);
  assert.match(String((sent[4] as ToolMessage).content), /Unchanged since your recent read_file/);
  assert.equal((sent[5] as AIMessage).tool_calls?.[0]?.id, 'changed-rule');
  assert.equal((sent[6] as ToolMessage).content, currentRule.content);
  assert.notEqual(sent[3], messages[3], 'the outgoing copy is separate from saved history');
  assert.equal((messages[3] as ToolMessage).content, sourceText);
  assert.equal((messages[4] as ToolMessage).content, sourceText);
});

test('a saved read cannot dedupe after stamps are forgotten or in another thread', async () => {
  forgetStamps();
  const dir = mkdtempSync(join(tmpdir(), 'dedup-forget-'));
  const file = join(dir, 'a.ts');
  writeFileSync(file, 'const v = 1;');
  noteFile(file, 'T1');
  const version = currentFileVersion(file, 'T1');
  assert.ok(version);
  const versioned = new ToolMessage({
    content: 'const v = 1;',
    tool_call_id: 'r1',
    name: 'read_file',
    additional_kwargs: { fileReadVersion: { root: dir, path: 'a.ts', version } }
  });
  forgetStamps();
  const messages = [
    new HumanMessage('go'),
    new AIMessage({ content: '', tool_calls: [{ id: 'r1', name: 'read_file', args: { file_path: '/a.ts' } }] }),
    versioned
  ];
  const mw = dedupeReads() as unknown as { wrapToolCall: (req: unknown, next: (request?: unknown) => Promise<ToolMessage>) => Promise<ToolMessage> };
  let ran = 0;
  const request = (thread_id: string) => ({
    toolCall: { id: 'r2', name: 'read_file', args: { file_path: '/a.ts' } },
    state: { messages },
    runtime: { configurable: { workspace: dir, thread_id } }
  });
  const readAgain = async (thread: string) => {
    ran++;
    noteFile(file, thread);

    return new ToolMessage({ content: 'fresh', tool_call_id: 'r2', name: 'read_file' });
  };

  const forgotten = await mw.wrapToolCall(request('T1'), () => readAgain('T1'));
  assert.equal(String(forgotten.content), 'fresh');
  forgetStamps();
  const otherThread = await mw.wrapToolCall(request('T2'), () => readAgain('T2'));
  assert.equal(String(otherThread.content), 'fresh');
  assert.equal(ran, 2);
});

test('freshness requires a known existing file and detects changed content with preserved timestamps', () => {
  forgetStamps();
  const dir = mkdtempSync(join(tmpdir(), 'dedup-freshness-'));
  const file = join(dir, 'a.ts');
  writeFileSync(file, 'one');
  assert.equal(currentFileVersion(file, 'T1'), null, 'a missing stamp is not proof of a known read');
  noteFile(file, 'T1');
  assert.ok(currentFileVersion(file, 'T1'));
  const before = statSync(file);
  writeFileSync(file, 'two');
  utimesSync(file, before.atime, before.mtime);
  assert.equal(currentFileVersion(file, 'T1'), null, 'same size and timestamp do not hide changed content');
  writeFileSync(file, 'two');
  noteFile(file, 'T1');
  assert.ok(currentFileVersion(file, 'T1'));
  unlinkSync(file);
  assert.equal(currentFileVersion(file, 'T1'), null, 'a missing file cannot be current');
});

test('a later read of another range cannot validate an older range after external change', async () => {
  forgetStamps();
  const dir = mkdtempSync(join(tmpdir(), 'dedup-range-version-'));
  const file = join(dir, 'a.ts');
  writeFileSync(file, 'first version');
  const mw = dedupeReads() as unknown as { wrapToolCall: (req: unknown, next: (request?: unknown) => Promise<ToolMessage>) => Promise<ToolMessage> };
  const messages: (HumanMessage | AIMessage | ToolMessage)[] = [new HumanMessage('go')];
  const readRange = async (id: string, offset: number, text: string) => {
    const request = {
      toolCall: { id, name: 'read_file', args: { file_path: '/a.ts', offset, limit: 10 } },
      state: { messages },
      runtime: { configurable: { workspace: dir, thread_id: 'T1' } }
    };
    const result = await mw.wrapToolCall(request, async () => {
      noteFile(file, 'T1');

      return new ToolMessage({ content: text, tool_call_id: id, name: 'read_file' });
    });
    messages.push(new AIMessage({ content: '', tool_calls: [{ id, name: 'read_file', args: request.toolCall.args }] }), result);

    return result;
  };

  const rangeA = await readRange('a1', 0, 'first version');
  assert.ok(rangeA.additional_kwargs?.fileReadVersion);
  writeFileSync(file, 'second version');
  await readRange('b1', 10, 'second version range');

  let ran = 0;
  const oldAgain = await mw.wrapToolCall(
    {
      toolCall: { id: 'a2', name: 'read_file', args: { file_path: '/a.ts', offset: 0, limit: 10 } },
      state: { messages },
      runtime: { configurable: { workspace: dir, thread_id: 'T1' } }
    },
    async () => {
      ran++;
      noteFile(file, 'T1');

      return new ToolMessage({ content: 'current A', tool_call_id: 'a2', name: 'read_file' });
    }
  );
  assert.equal(ran, 1);
  assert.equal(String(oldAgain.content), 'current A');
});

test('pending batches consume recent read slots and a summarization cutoff removes old reads', () => {
  const oldRead = new AIMessage({ content: '', tool_calls: [{ id: 'r1', name: 'read_file', args: { file_path: '/a.ts' } }] });
  const readResult = new ToolMessage({ content: 'source', tool_call_id: 'r1', name: 'read_file' });
  const parallelCalls = new AIMessage({
    content: '',
    tool_calls: [
      { id: 'r2', name: 'read_file', args: { file_path: '/a.ts' } },
      { id: 'r3', name: 'read_file', args: { file_path: '/b.ts' } }
    ]
  });
  assert.equal(hasRecentUnchangedRead({ messages: [oldRead, readResult, parallelCalls] }, { file_path: '/a.ts' }, { keepRecent: 2 }), false);
  assert.equal(
    hasRecentUnchangedRead({ messages: [oldRead, readResult], _summarizationEvent: { cutoffIndex: 2 } }, { file_path: '/a.ts' }, { keepRecent: 2 }),
    false
  );
  assert.equal(hasRecentUnchangedRead({ messages: [oldRead, readResult] }, { file_path: '/a.ts' }, { keepRecent: 0 }), false);
});

test('errors, cleared previews, and deduplication pointers cannot validate a read', () => {
  const calls = (id: string) => new AIMessage({ content: '', tool_calls: [{ id, name: 'read_file', args: { file_path: '/a.ts' } }] });
  for (const invalid of [
    new ToolMessage({ content: 'fresh', tool_call_id: 'r1', name: 'read_file', status: 'error' }),
    new ToolMessage({ content: '[Earlier read_file result cleared. Use the tool call to reread it.]', tool_call_id: 'r1', name: 'read_file' }),
    new ToolMessage({ content: '[Unchanged since your recent read_file of /a.ts. Refer to that earlier result.]', tool_call_id: 'r1', name: 'read_file' })
  ]) {
    assert.equal(hasRecentUnchangedRead([calls('r1'), invalid], { file_path: '/a.ts' }), false);
  }

  assert.equal(
    hasRecentUnchangedRead([calls('r1'), new ToolMessage({ content: 'Error is a valid source identifier.', tool_call_id: 'r1', name: 'read_file' })], {
      file_path: '/a.ts'
    }),
    true,
    'a successful file that begins with Error is not a failed tool result'
  );
});

test('a read from a different root cannot validate the same relative path', () => {
  const firstRoot = mkdtempSync(join(tmpdir(), 'dedup-root-a-'));
  const secondRoot = mkdtempSync(join(tmpdir(), 'dedup-root-b-'));
  const messages = [
    new AIMessage({ content: '', tool_calls: [{ id: 'r1', name: 'read_file', args: { file_path: '/a.ts' } }] }),
    new ToolMessage({
      content: 'source',
      tool_call_id: 'r1',
      name: 'read_file',
      additional_kwargs: { fileReadVersion: { root: firstRoot, path: 'a.ts', version: 'same' } }
    })
  ];
  assert.equal(
    hasRecentUnchangedRead(messages, { file_path: '/a.ts' }, { workspace: secondRoot, version: 'same' }),
    false,
    'relative path equality cannot cross roots'
  );
});

test('shapeShellOutput strips ANSI codes, collapses carriage-return progress, and keeps head+tail on truncation', () => {
  const noisy = '\x1b[32mBuilding...\x1b[0m\n10%\r50%\r100% done\nError: boom\n';
  const clean = shapeShellOutput(noisy, 500);
  assert.equal(clean.truncated, false);
  assert.equal(clean.text, 'Building...\n100% done\nError: boom\n');

  const huge = `HEADER_LINE\n${'x'.repeat(2000)}\nFINAL_ERROR: test failed\n`;
  const cut = shapeShellOutput(huge, 200);
  assert.equal(cut.truncated, true);
  assert.match(cut.text, /^HEADER_LINE/);
  assert.match(cut.text, /characters truncated from middle/);
  assert.match(cut.text, /FINAL_ERROR: test failed\n$/);
});
