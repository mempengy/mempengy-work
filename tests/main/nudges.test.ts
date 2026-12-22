import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ToolMessage } from 'langchain';
import { toolNudges } from '../../src/main/agent/nudges';
import { codingPrompt } from '../../src/main/agent/prompts';

/** The one hook these tests call, loosely typed so a fake request can be passed. */
type Middleware = { wrapToolCall: (request: unknown, handler: (request?: unknown) => Promise<ToolMessage>) => Promise<ToolMessage> };

const run = async (mw: unknown, name: string, command: string, thread = 't1') => {
  const result = await (mw as Middleware).wrapToolCall(
    { toolCall: { id: 'c', name, args: { command } }, runtime: { configurable: { thread_id: thread } } },
    async () => new ToolMessage({ content: 'out', tool_call_id: 'c', name })
  );

  return String(result.content);
};

test('git reads and code searches through bash get a tip; grep used as a filter and other commands do not', async () => {
  const mw = toolNudges();
  assert.match(await run(mw, 'bash', 'git status --short'), /\[Tip: git_status/);
  assert.match(await run(mw, 'bash', 'git -C . log --oneline -3'), /git_log/);
  assert.match(await run(mw, 'bash', 'grep -rn minSup src'), /\[Tip: search/);
  assert.match(await run(mw, 'bash', 'find . -name "*.java"'), /find_files/);
  assert.match(await run(mw, 'bash', 'ast-grep run -p "foo()" src'), /\[Tip: ast_search/);
  assert.match(await run(mw, 'bash', 'sg -p "foo()" src'), /\[Tip: ast_search/);
  assert.equal(await run(mw, 'bash', 'mvn test 2>&1 | grep ERROR'), 'out');
  assert.equal(await run(mw, 'bash', 'git commit -m x'), 'out');
  assert.equal(await run(mw, 'bash', 'npm test'), 'out');
  assert.equal(await run(mw, 'read_file', 'git status'), 'out');
});

test('a tip is given a few times per chat and kind, then stops; another chat starts again', async () => {
  const mw = toolNudges();
  for (let i = 0; i < 3; i++) {
    assert.match(await run(mw, 'bash', 'git diff'), /Tip/);
  }

  assert.equal(await run(mw, 'bash', 'git diff'), 'out');
  assert.match(await run(mw, 'bash', 'grep x .'), /Tip/, 'a different kind has its own count');
  assert.match(await run(mw, 'bash', 'git diff', 't2'), /Tip/);
});

test('the coding prompt asks for a review of changed behavior and a report limited to what was verified', () => {
  const prompt = codingPrompt({ enabled: true, network: false }, '');
  assert.match(prompt, /reviewer only for a non-trivial change/);
  assert.match(prompt, /Do not use it for a small, local change/);
  assert.match(prompt, /say only what you verified/);
});
