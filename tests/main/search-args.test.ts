import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { AIMessageChunk } from '@langchain/core/messages';
import { ChatGenerationChunk } from '@langchain/core/outputs';
import { ToolMessage } from 'langchain';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AgentService } from '../../src/main/agent/service';
import { searchTools } from '../../src/main/agent/tools/search-tools';
import { SearchService } from '../../src/main/search';
import { ignoredArguments, knownArguments } from '../../src/main/agent/arg-check';
import { withoutTools } from '../../src/main/agent/tool-filters';

/** A model that says "ok" and remembers which tools each binding offered. */
class Quiet extends BaseChatModel {
  bindings: string[][] = [];
  _llmType() {
    return 'quiet';
  }

  bindTools(tools: { name?: string; function?: { name: string } }[]) {
    this.bindings.push(tools.map((t) => t.name ?? t.function?.name ?? '?'));

    return this as any;
  }

  async _generate(): Promise<any> {
    return { generations: [{ message: new AIMessageChunk({ content: 'ok' }), text: 'ok' }] };
  }

  async *_streamResponseChunks(): AsyncGenerator<ChatGenerationChunk> {
    yield new ChatGenerationChunk({ text: 'ok', message: new AIMessageChunk({ content: 'ok' }) });
  }
}

const toolsOffered = async (mode: 'code' | 'work') => {
  const model = new Quiet({});
  const svc = new AgentService({ resolveModel: () => model as any, tools: () => searchTools(new SearchService()) as any });
  await svc.send({ threadId: 'T', workspace: mkdtempSync(join(tmpdir(), 'args-')), model: 'x', permission: 'auto', mode } as any, 'go', () => {});

  return model.bindings[0];
};

test("code chats do not get the framework's grep and glob, work chats keep them", async () => {
  const code = await toolsOffered('code');
  assert.ok(code.includes('search') && code.includes('find_files') && code.includes('read_file') && code.includes('ls'));
  assert.ok(!code.includes('grep') && !code.includes('glob'), code.join(','));
  const work = await toolsOffered('work');
  assert.ok(work.includes('grep') && work.includes('glob'), work.join(','));
});

test('a call to a hidden tool is refused and says what to use', async () => {
  const mw: any = withoutTools(['grep'], 'Use search.');
  const r = await mw.wrapToolCall({ toolCall: { id: 'c', name: 'grep', args: {} } }, async () => new ToolMessage({ content: 'ran', tool_call_id: 'c' }));
  assert.equal(r.status, 'error');
  assert.match(String(r.content), /grep is not available here\. Use search\./);
  assert.equal(
    (await mw.wrapToolCall({ toolCall: { id: 'c', name: 'search', args: {} } }, async () => new ToolMessage({ content: 'ran', tool_call_id: 'c' }))).content,
    'ran'
  );
});

test('find_files accepts pattern as glob, so a misnamed argument no longer lists every file', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'find-'));
  mkdirSync(join(dir, 'src'));
  writeFileSync(join(dir, 'src', 'a.properties'), 'x');
  writeFileSync(join(dir, 'src', 'b.java'), 'x');
  const find = searchTools(new SearchService()).find((t) => t.name === 'find_files')!;
  const cfg = { configurable: { workspace: dir } };
  assert.equal(String(await find.invoke({ pattern: '**/*.properties' }, cfg as never)), 'src/a.properties');
  assert.equal(String(await find.invoke({ glob: '**/*.properties' }, cfg as never)), 'src/a.properties');
  assert.deepEqual(String(await find.invoke({}, cfg as never)).split('\n'), ['src/a.properties', 'src/b.java']);
});

test('arguments a tool does not declare are reported in its result', async () => {
  const find = searchTools(new SearchService()).find((t) => t.name === 'find_files')!;
  assert.deepEqual(knownArguments((find as any).schema)?.sort(), ['glob', 'limit', 'path', 'pattern']);
  const mw: any = ignoredArguments();
  const call = (args: object) =>
    mw.wrapToolCall(
      { toolCall: { id: 'c', name: 'find_files', args }, tool: find },
      async () => new ToolMessage({ content: 'listed', tool_call_id: 'c', name: 'find_files' })
    );
  assert.equal((await call({ glob: '*.ts' })).content, 'listed');
  const noted = String((await call({ glob: '*.ts', recursive: true, depth: 2 })).content);
  assert.match(noted, /^listed\n\n\[Ignored unknown arguments: "recursive", "depth"\. find_files takes: glob, pattern, path, limit\.\]$/);
  // No schema to compare with: nothing is claimed.
  assert.equal(
    (await mw.wrapToolCall({ toolCall: { id: 'c', name: 'x', args: { a: 1 } } }, async () => new ToolMessage({ content: 'r', tool_call_id: 'c' }))).content,
    'r'
  );
});
