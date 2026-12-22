import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AIMessage, HumanMessage, ToolMessage } from '@langchain/core/messages';
import { CLEAR_MAX_TOKENS, clearedNote, clearOldResults, clearThreshold, KEEP_RECENT, MIN_CHARS, STEP } from '../../src/main/agent/clear-results';

const big = 'x'.repeat(MIN_CHARS + 100);
const tool = (i: number, name = 'read_file', text = big) => new ToolMessage({ content: text, tool_call_id: `c${i}`, name });
const history = (n: number, name?: string) => [
  new HumanMessage('go'),
  ...Array.from({ length: n }, (_, i) => [
    new AIMessage({ content: '', tool_calls: [{ id: `c${i}`, name: name ?? 'read_file', args: {} }] }),
    tool(i, name)
  ]).flat()
];

test('a short history is left alone', () => {
  const h = history(KEEP_RECENT + STEP - 1);
  assert.equal(clearOldResults(h), h);
});

test('old results become notes, the newest stay whole, and no message moves', () => {
  const h = history(30);
  const out = clearOldResults(h);
  assert.equal(out.length, h.length);
  const results = out.filter((m) => m._getType() === 'tool');
  const cut = Math.floor((30 - KEEP_RECENT) / STEP) * STEP;
  assert.equal(results.filter((m) => String(m.content).startsWith('[Earlier ')).length, cut);
  assert.equal(String(results[0].content), clearedNote('read_file', big.length));
  assert.equal((results[0] as ToolMessage).tool_call_id, 'c0');
  assert.equal(String(results.at(-1)!.content), big);
  assert.equal(
    h.filter((m) => m._getType() === 'tool').every((m) => String(m.content) === big),
    true,
    'the input is not changed'
  );
});

test('the cut-off moves in steps, so the cleared part stays put between calls', () => {
  const cleared = (n: number) => clearOldResults(history(n)).filter((m) => String(m.content).startsWith('[Earlier ')).length;
  assert.equal(cleared(KEEP_RECENT + STEP), STEP);
  assert.equal(cleared(KEEP_RECENT + STEP + 3), STEP);
  assert.equal(cleared(KEEP_RECENT + 2 * STEP), 2 * STEP);
});

test('small results and results that cannot be had again stay', () => {
  const h = [new HumanMessage('go'), ...Array.from({ length: 30 }, (_, i) => tool(i, i % 2 ? 'read_file' : 'task'))];
  const out = clearOldResults(h);
  assert.ok(
    out
      .slice(1)
      .filter((m) => m.name === 'task')
      .every((m) => String(m.content) === big)
  );
  const small = [new HumanMessage('go'), ...Array.from({ length: 30 }, (_, i) => tool(i, 'read_file', 'short'))];
  assert.equal(clearOldResults(small), small);
});

test('clearThreshold caps at CLEAR_MAX_TOKENS on huge windows and cleared notes preserve the call target', () => {
  assert.equal(clearThreshold(32_000), 14_400);
  assert.equal(clearThreshold(400_000), CLEAR_MAX_TOKENS);
  assert.equal(clearThreshold(1_000_000), CLEAR_MAX_TOKENS);
  const h = [
    new HumanMessage('go'),
    new AIMessage({ content: '', tool_calls: [{ id: 'c0', name: 'read_file', args: { file_path: '/src/app.ts', offset: 10, limit: 40 } }] }),
    tool(0, 'read_file'),
    new AIMessage({ content: '', tool_calls: [{ id: 'c1', name: 'search', args: { pattern: 'foo', path: 'src' } }] }),
    tool(1, 'search'),
    ...Array.from({ length: KEEP_RECENT + STEP }, (_, i) => [
      new AIMessage({ content: '', tool_calls: [{ id: `k${i}`, name: 'read_file', args: {} }] }),
      new ToolMessage({ content: big, tool_call_id: `k${i}`, name: 'read_file' })
    ]).flat()
  ];
  const out = clearOldResults(h);
  const results = out.filter((m) => m._getType() === 'tool');
  assert.equal(String(results[0].content), clearedNote('read_file', big.length, '/src/app.ts:10-50'));
  assert.equal(String(results[1].content), clearedNote('search', big.length, '"foo" in src'));
});

test('clearing twice changes nothing more', () => {
  const once = clearOldResults(history(30));
  assert.equal(clearOldResults(once), once);
});

test('in a real run, the model gets notes for old results once the history is big, and no summary is needed yet', async () => {
  const { AgentService } = await import('../../src/main/agent/service');
  const { BaseChatModel } = await import('@langchain/core/language_models/chat_models');
  const { AIMessageChunk } = await import('@langchain/core/messages');
  const { ChatGenerationChunk } = await import('@langchain/core/outputs');
  const { tool: mkTool } = await import('langchain');
  const { z } = await import('zod');
  const { mkdtempSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  let seen: unknown[] = [];
  let calls = 0;

  class Reader extends BaseChatModel {
    _llmType() {
      return 'reader';
    }

    bindTools() {
      return this as never;
    }

    async _generate(): Promise<never> {
      throw new Error('streams only');
    }

    async *_streamResponseChunks(m: unknown[]): AsyncGenerator<InstanceType<typeof ChatGenerationChunk>> {
      seen = m;
      const n = ++calls;
      const message =
        n > 24
          ? new AIMessageChunk({ content: 'done' })
          : new AIMessageChunk({ content: '', tool_call_chunks: [{ id: `r${n}`, name: 'search', args: JSON.stringify({ n }), index: 0 }] });
      yield new ChatGenerationChunk({ text: typeof message.content === 'string' ? message.content : '', message });
    }
  }

  const read = mkTool(async ({ n }: { n: number }) => `doc ${n} ${'y'.repeat(3000)}`, {
    name: 'search',
    description: 'reads',
    schema: z.object({ n: z.number() })
  });
  const svc = new AgentService({ resolveModel: () => new Reader({}) as never, tools: () => [read], contextOverrides: () => ({ x: 32_000 }) });
  const events: { type: string }[] = [];
  await svc.send({ threadId: 'T', workspace: mkdtempSync(join(tmpdir(), 'clear-')), model: 'x', permission: 'auto', mode: 'code' } as never, 'go', (e) =>
    events.push(e)
  );
  const results = (seen as { _getType: () => string; content: unknown }[]).filter((m) => m._getType() === 'tool');
  const notes = results.filter((m) => String(m.content).startsWith('[Earlier search result cleared'));
  assert.equal(results.length, 24);
  assert.ok(notes.length >= 6, `${notes.length} results were cleared`);
  assert.ok(String(results.at(-1)!.content).startsWith('doc 24'), 'the newest result is whole');
  assert.ok(!events.some((e) => e.type === 'compacted'), 'clearing came before any summary');
});

test('CODE_SUMMARY_PROMPT carries the {conversation} placeholder and preserves coding state headings', async () => {
  const { CODE_SUMMARY_PROMPT } = await import('../../src/main/agent/context');
  assert.ok(CODE_SUMMARY_PROMPT.includes('{conversation}'));
  for (const heading of ['Files modified', 'Key findings', 'Checks & verification', 'Next steps']) {
    assert.ok(CODE_SUMMARY_PROMPT.includes(heading), heading);
  }
});

test('stripCompactNotes removes internal compaction check-in turns without touching real messages', async () => {
  const { stripCompactNotes, streamSummaries, SUMMARY_TAG } = await import('../../src/main/agent/summaries');
  const { HumanMessage } = await import('@langchain/core/messages');
  const prompt = [
    'Summarize:',
    'Human: How do I build this?',
    'AI: Run npm run build.',
    'Human: [Mempengy] The earlier conversation was just summarized to free up space. Do not use any tools. Reply with "OK" and nothing else.',
    'AI: OK',
    'Human: Now run tests'
  ].join('\n');
  const cleaned = stripCompactNotes(prompt);
  assert.ok(!cleaned.includes('[Mempengy]'));
  assert.ok(!cleaned.includes('AI: OK'));
  assert.ok(cleaned.includes('Human: How do I build this?'));
  assert.ok(cleaned.includes('Human: Now run tests'));

  let seenPrompt = '';
  let seenTags: string[] | undefined;
  const fakeModel = {
    invoke: async (_input: unknown, _opts?: { tags?: string[] }) => {
      throw new Error('should stream');
    },
    stream: async (input: any, opts?: { tags?: string[] }) => {
      seenPrompt = input[0].content;
      seenTags = opts?.tags;

      return (async function* () {
        yield { content: 'summary', concat: (x: any) => x };
      })();
    }
  };
  const wrapped = streamSummaries(fakeModel);
  await wrapped.invoke([new HumanMessage({ content: prompt })], { tags: ['nostream'] });
  assert.deepEqual(seenTags, [SUMMARY_TAG]);
  assert.ok(!seenPrompt.includes('[Mempengy]'));
  assert.ok(seenPrompt.includes('Human: How do I build this?'));
});

test('manual compact short-circuits the follow-up reply so no tools can run and only the summarizer calls the model', async () => {
  const { AgentService } = await import('../../src/main/agent/service');
  const { BaseChatModel } = await import('@langchain/core/language_models/chat_models');
  const { AIMessageChunk } = await import('@langchain/core/messages');
  const { ChatGenerationChunk } = await import('@langchain/core/outputs');
  const { tool: mkTool } = await import('langchain');
  const { z } = await import('zod');
  const { mkdtempSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  let calls = 0;
  let toolRan = false;

  class StubModel extends BaseChatModel {
    _llmType() {
      return 'stub';
    }

    bindTools() {
      return this as never;
    }

    async _generate(): Promise<never> {
      throw new Error('streams only');
    }

    async *_streamResponseChunks(m: unknown[]): AsyncGenerator<InstanceType<typeof ChatGenerationChunk>> {
      calls++;
      if (m.length === 1) {
        const message = new AIMessageChunk({ content: 'Concise summary of the chat.' });
        yield new ChatGenerationChunk({ text: 'Concise summary of the chat.', message });

        return;
      }

      // On a non-summary call during compact, a misbehaving model might try to call a tool.
      const message =
        calls === 1
          ? new AIMessageChunk({ content: 'First reply' })
          : calls === 2
            ? new AIMessageChunk({ content: '', tool_call_chunks: [{ id: 'c1', name: 'side_effect', args: '{}', index: 0 }] })
            : new AIMessageChunk({ content: 'Next reply' });
      yield new ChatGenerationChunk({ text: typeof message.content === 'string' ? message.content : '', message });
    }
  }

  const sideEffect = mkTool(
    async () => {
      toolRan = true;

      return 'mutated';
    },
    { name: 'side_effect', description: 'mutates state', schema: z.object({}) }
  );
  const ws = mkdtempSync(join(tmpdir(), 'compact-skip-'));
  const svc = new AgentService({ resolveModel: () => new StubModel({}) as never, tools: () => [sideEffect], contextOverrides: () => ({ x: 32_000 }) });
  const o = { threadId: 'T-skip', workspace: ws, model: 'x', permission: 'auto', mode: 'work' } as never;

  await svc.send(o, 'hello', () => {});
  assert.equal(calls, 1);

  const compactEvents: { type: string; summary?: string; input?: number }[] = [];
  await svc.compact(o, (e) => compactEvents.push(e as { type: string; summary?: string; input?: number }));
  assert.equal(calls, 2, 'only the summarizer called the model; follow-up reply was skipped');
  assert.equal(toolRan, false, 'no tools could execute during manual compaction');
  const compacted = compactEvents.find((e) => e.type === 'compacted');
  assert.equal(compacted?.summary, 'Concise summary of the chat.');
  assert.ok(
    compactEvents.some((e) => e.type === 'usage' && typeof e.input === 'number' && e.input > 0),
    'usage was updated from post-compaction summary'
  );

  // Subsequent normal turns still invoke the model as usual.
  await svc.send(o, 'next question', () => {});
  assert.ok(calls >= 3, 'normal turns call the model again after compact');
});
