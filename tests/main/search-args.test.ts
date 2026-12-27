import { localSearch } from '@mempengy/core/workspace';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { AIMessageChunk } from '@langchain/core/messages';
import { ChatGenerationChunk } from '@langchain/core/outputs';
import { ToolMessage } from 'langchain';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AgentService } from '@mempengy/core/agent/service';
import { searchTools } from '@mempengy/core/agent/tools/search-tools';
import { SearchService } from '@mempengy/core/search';
import { ignoredArguments, knownArguments } from '@mempengy/core/agent/arg-check';
import { withoutTools } from '@mempengy/core/agent/tool-filters';
import type { ChatResult } from '@langchain/core/outputs';

/** The one hook these tests call, loosely typed so a fake request can be passed. */
type Middleware = { wrapToolCall: (request: unknown, handler: (request?: unknown) => Promise<ToolMessage>) => Promise<ToolMessage> };

/** A model that says "ok" and remembers which tools each binding offered. */
class Quiet extends BaseChatModel {
  bindings: string[][] = [];
  _llmType() {
    return 'quiet';
  }

  bindTools(tools: { name?: string; function?: { name: string } }[]) {
    this.bindings.push(tools.map((tool) => tool.name ?? tool.function?.name ?? '?'));

    return this;
  }

  async _generate(): Promise<ChatResult> {
    return { generations: [{ message: new AIMessageChunk({ content: 'ok' }), text: 'ok' }] };
  }

  async *_streamResponseChunks(): AsyncGenerator<ChatGenerationChunk> {
    yield new ChatGenerationChunk({ text: 'ok', message: new AIMessageChunk({ content: 'ok' }) });
  }
}

const toolsOffered = async (mode: 'code' | 'work') => {
  const model = new Quiet({});
  const svc = new AgentService({ resolveModel: () => model, tools: () => searchTools(localSearch(new SearchService())) });
  await svc.send({ threadId: 'T', workspace: mkdtempSync(join(tmpdir(), 'args-')), model: 'x', permission: 'auto', mode }, 'go', () => {});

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
  const mw = withoutTools(['grep'], 'Use search.') as unknown as Middleware;
  const result = await mw.wrapToolCall({ toolCall: { id: 'c', name: 'grep', args: {} } }, async () => new ToolMessage({ content: 'ran', tool_call_id: 'c' }));
  assert.equal(result.status, 'error');
  assert.match(String(result.content), /grep is not available here\. Use search\./);
  const reply = await mw.wrapToolCall({ toolCall: { id: 'c', name: 'search', args: {} } }, async () => new ToolMessage({ content: 'ran', tool_call_id: 'c' }));
  assert.equal(reply.content, 'ran');
});

test('find_files accepts pattern as glob, so a misnamed argument no longer lists every file', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'find-'));
  mkdirSync(join(dir, 'src'));
  writeFileSync(join(dir, 'src', 'a.properties'), 'x');
  writeFileSync(join(dir, 'src', 'b.java'), 'x');
  const find = searchTools(localSearch(new SearchService())).find((tool) => tool.name === 'find_files')!;
  const cfg = { configurable: { workspace: dir } };
  assert.equal(String(await find.invoke({ pattern: '**/*.properties' }, cfg as never)), 'src/a.properties');
  assert.equal(String(await find.invoke({ glob: '**/*.properties' }, cfg as never)), 'src/a.properties');
  assert.deepEqual(String(await find.invoke({}, cfg as never)).split('\n'), ['src/a.properties', 'src/b.java']);
});

test('arguments a tool does not declare are reported in its result', async () => {
  const find = searchTools(localSearch(new SearchService())).find((tool) => tool.name === 'find_files')!;
  assert.deepEqual(knownArguments((find as { schema: unknown }).schema)?.sort(), ['glob', 'limit', 'path', 'pattern']);
  const mw = ignoredArguments() as unknown as Middleware;
  const call = (args: object) =>
    mw.wrapToolCall(
      { toolCall: { id: 'c', name: 'find_files', args }, tool: find },
      async () => new ToolMessage({ content: 'listed', tool_call_id: 'c', name: 'find_files' })
    );
  const listed = await call({ glob: '*.ts' });
  assert.equal(listed.content, 'listed');
  const recursive = await call({ glob: '*.ts', recursive: true, depth: 2 });
  const noted = String(recursive.content);
  assert.match(noted, /^listed\n\n\[Ignored unknown arguments: "recursive", "depth"\. find_files takes: glob, pattern, path, limit\.\]$/);
  // No schema to compare with: nothing is claimed.
  const reply = await mw.wrapToolCall({ toolCall: { id: 'c', name: 'x', args: { a: 1 } } }, async () => new ToolMessage({ content: 'r', tool_call_id: 'c' }));
  assert.equal(reply.content, 'r');
});
