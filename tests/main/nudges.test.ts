import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ToolMessage } from 'langchain';
import { describeBash, toolNudges } from '@mempengy/core/agent/nudges';
import { codingPrompt, renderCodeGuidance } from '@mempengy/core/agent/prompts';
import { gitMain } from '@mempengy/features/git/main';

/** The tips the git feature adds for a chat that has its tools. */
const gitNudges = (await gitMain.setup?.({} as never))?.agentExtension?.nudges?.(new Set(['git_status'])) ?? [];

/** The one hook these tests call, loosely typed so a fake request can be passed. */
type Middleware = { wrapToolCall: (request: unknown, handler: (request?: unknown) => Promise<ToolMessage>) => Promise<ToolMessage> };

const run = async (mw: unknown, name: string, command: string, thread = 't1') => {
  const result = await (mw as Middleware).wrapToolCall(
    { toolCall: { id: 'c', name, args: { command } }, runtime: { configurable: { thread_id: thread, workspace: '/w', folders: ['/added'] } } },
    async () => new ToolMessage({ content: 'out', tool_call_id: 'c', name })
  );

  return String(result.content);
};

test('git reads and code searches through bash get a tip; grep used as a filter and other commands do not', async () => {
  const mw = toolNudges('code', gitNudges);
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

const tipFor = (command: string, mode: 'work' | 'code' = 'code') => run(toolNudges(mode, gitNudges), 'bash', command);

test('reading and listing files through bash get a tip, also after a cd or with the output trimmed', async () => {
  for (const command of ['cat a.ts', 'cd src && cat a.ts', 'head -n 20 a.ts', "sed -n '1,40p' a.ts", 'cat a.ts | head -5', 'cat /w/a.ts', 'cat /added/a.ts']) {
    assert.match(await tipFor(command), /read_file tool/, command);
  }

  assert.match(await tipFor('ls -a src'), /ls tool/);
  assert.match(await tipFor('cd src && grep -rn "/api/users" .'), /\[Tip: search/);
});

test('bash that does more than the file tools can gets no tip', async () => {
  const commands = [
    'npm test | tail -20',
    'npm test; cat out.log',
    'cat a.json | jq .name',
    'cat > a.ts <<EOF',
    'tail -f server.log',
    'sed -i s/a/b/ a.ts',
    'ls -la',
    'cat /etc/hosts',
    'cat ../other/a.ts',
    'cat "$PENGY_SKILLS/user/x/SKILL.md"',
    'cd /tmp && cat a.ts'
  ];
  for (const command of commands) {
    assert.equal(await tipFor(command), 'out', command);
  }
});

test('a work chat is told of its own tools, and not of the git tools it lacks', async () => {
  assert.match(await tipFor('grep -rn total .', 'work'), /grep tool.*glob tool/);
  assert.match(await tipFor('cat notes.md', 'work'), /read_file tool/);
  assert.equal(await tipFor('git status', 'work'), 'out');
});

test('the bash description says which tools read files in each kind of chat, leaving the given tool as it was', () => {
  const bash = { name: 'bash', description: 'Run a shell command.' };
  assert.match(describeBash('code', [bash])[0].description, /search and find_files tools/);
  assert.match(describeBash('work', [bash])[0].description, /grep and glob tools/);
  assert.equal(bash.description, 'Run a shell command.');
});

test('a tip is given a few times per chat and kind, then stops; another chat starts again', async () => {
  const mw = toolNudges('code', gitNudges);
  for (let i = 0; i < 3; i++) {
    assert.match(await run(mw, 'bash', 'git diff'), /Tip/);
  }

  assert.equal(await run(mw, 'bash', 'git diff'), 'out');
  assert.match(await run(mw, 'bash', 'grep x .'), /Tip/, 'a different kind has its own count');
  assert.match(await run(mw, 'bash', 'git diff', 't2'), /Tip/);
});

test('a chat without the git tools is given no git tip', async () => {
  assert.equal(await run(toolNudges('code', []), 'bash', 'git status'), 'out');
});

test('the coding prompt asks for a review of changed behavior and a report limited to what was verified', () => {
  const prompt = codingPrompt({ enabled: true, network: false }, '');
  const guidance = renderCodeGuidance(['task'], ['reviewer']);
  assert.match(guidance, /After a sizeable change passes all relevant checks/);
  assert.match(guidance, /Never ask for review while relevant checks fail/);
  assert.match(prompt, /report only what happened and what you verified/);
});
