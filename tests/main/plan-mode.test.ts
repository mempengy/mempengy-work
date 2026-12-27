import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HumanMessage, ToolMessage } from 'langchain';
import { compactionNote } from '@mempengy/core/agent/internal-messages';
import { planGuard, planTools, ASKED_ALREADY, PLAN_REFUSAL, CHANGES_THINGS } from '@mempengy/core/agent/plan-mode';
import { toolsForMode } from '@mempengy/core/agent/modes';

/** The one hook these tests call, loosely typed so a fake request can be passed. */
type Guard = { wrapToolCall: (request: unknown, next: () => Promise<ToolMessage>) => Promise<ToolMessage> };

const req = (name: string, thread = 'T') =>
  ({ toolCall: { id: 'c1', name, args: {} }, tool: undefined, state: {}, runtime: { configurable: { thread_id: thread } } }) as never;

test('while planning, tools that change things are refused and reads pass through', async () => {
  const guard = planGuard((id) => id === 'T') as unknown as Guard;
  let ran = 0;
  const next = async () => {
    ran++;

    return new ToolMessage({ content: 'ok', tool_call_id: 'c1' });
  };

  for (const name of CHANGES_THINGS) {
    const result = await guard.wrapToolCall(req(name), next);
    // bash is judged by its command (none here), the rest by name.
    if (name === 'bash') {
      assert.match(String(result.content), /not read-only/, name);
    } else {
      assert.equal(result.content, PLAN_REFUSAL, name);
    }

    assert.equal(result.status, 'error');
  }

  assert.equal(ran, 0);
  const read = await guard.wrapToolCall(req('read_file'), next);
  assert.equal(read.content, 'ok');
  const diff = await guard.wrapToolCall(req('git_diff'), next);
  assert.equal(diff.content, 'ok');
});

test('the guard follows the flag live, and leaves other chats alone', async () => {
  let on = true;
  const guard = planGuard(() => on) as unknown as Guard;
  const next = async () => new ToolMessage({ content: 'ok', tool_call_id: 'c1' });
  const refused = await guard.wrapToolCall(req('write_file'), next);
  assert.equal(refused.content, PLAN_REFUSAL);
  on = false;
  const allowed = await guard.wrapToolCall(req('write_file'), next);
  assert.equal(allowed.content, 'ok');
});

test('exit_plan is a code-only tool, and does nothing when plan mode is off', async () => {
  const [exit] = planTools({ isPlanning: () => false, setPlanning: () => assert.fail('must not change') });
  assert.equal(exit.name, 'exit_plan');
  const out = await (exit as unknown as { invoke: (input: object, config: object) => Promise<unknown> }).invoke(
    { summary: 'x' },
    { configurable: { thread_id: 'T' } }
  );
  assert.match(String(out), /not on/);
  assert.ok(toolsForMode('code', [exit]).length === 1);
  assert.ok(toolsForMode('work', [exit]).length === 0);
});

test('in plan mode bash runs plain reads and refuses the rest, naming the tool to use instead', async () => {
  const guard = planGuard(() => true) as unknown as Guard;
  const next = async () => new ToolMessage({ content: 'ran', tool_call_id: 'c1' });
  const bash = (command: string) =>
    guard.wrapToolCall({ toolCall: { id: 'c1', name: 'bash', args: { command } }, runtime: { configurable: { thread_id: 'T' } } }, next);
  const listing = await bash('ls -a; echo ---; git status --porcelain | head -30');
  assert.equal(listing.content, 'ran');
  const log = await bash('git log --oneline -8 -- src/A.java; echo ===; git log -3 --oneline');
  assert.equal(log.content, 'ran');
  const ciConfig = await bash('ls /arba_output; echo ===; cat .gitlab-ci.yml');
  assert.equal(ciConfig.content, 'ran');
  const refused = await bash('git commit -am x');
  assert.equal(refused.status, 'error');
  assert.match(String(refused.content), /git_status, git_diff, git_log/);
  const redirected = await bash('cat a.txt > b.txt');
  assert.match(String(await redirected.content), /redirect/);
  const removal = await bash('rm -rf target');
  assert.match(String(removal.content), /not one of the read-only commands/);
});

test('after a plan is turned down, exit_plan is refused until the user writes again', async () => {
  const guard = planGuard(() => true) as unknown as Guard;
  const next = async () => new ToolMessage({ content: 'asked', tool_call_id: 'c2' });
  const declined = new ToolMessage({ content: 'The user did not approve the plan yet. Plan mode stays on.', name: 'exit_plan', tool_call_id: 'c1' });
  const exit = (messages: unknown[]) =>
    guard.wrapToolCall({ toolCall: { id: 'c2', name: 'exit_plan', args: {} }, state: { messages }, runtime: { configurable: { thread_id: 'T' } } }, next);

  const again = await exit([new HumanMessage('plan it'), declined]);
  assert.equal(again.content, ASKED_ALREADY);
  assert.equal(again.status, 'error');
  const afterRefusal = await exit([declined, again]);
  assert.equal(afterRefusal.content, ASKED_ALREADY);
  const compacted = await exit([declined, compactionNote()]);
  assert.equal(compacted.content, ASKED_ALREADY);
  const replied = await exit([declined, new HumanMessage('use a guard too')]);
  assert.equal(replied.content, 'asked');
  const first = await exit([new HumanMessage('plan it')]);
  assert.equal(first.content, 'asked');
});
