import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ToolMessage } from 'langchain';
import { LOOKUP_BUDGET, REVIEW_FILES, REVIEW_LINES, runNotes } from '../../src/main/agent/run-notes';
import { MAX_WAIT_SEC, jobTools, waitUntil } from '../../src/main/agent/tools/job-tools';

/** The one hook these tests call, loosely typed so a fake request can be passed. */
type Middleware = { wrapToolCall: (request: unknown, handler: (request?: unknown) => Promise<ToolMessage>) => Promise<ToolMessage> };

type Job = { id: string; threadId: string; name: string; status: string; exitCode: number | null; startedAt: number; endedAt: number | null };
type Invokable = { invoke: (input: object, config: object) => Promise<unknown> };

const mk = () => {
  const mw = runNotes() as unknown as Middleware;

  return async (name: string, args: object = {}, opts: { status?: 'error' | 'success'; content?: string; thread?: string } = {}) => {
    const result = await mw.wrapToolCall(
      { toolCall: { id: 'c', name, args }, runtime: { configurable: { thread_id: opts.thread ?? 'T' } } },
      async () => new ToolMessage({ content: opts.content ?? 'ok', tool_call_id: 'c', name, status: opts.status ?? 'success' })
    );

    return String(result.content);
  };
};

test('a call that ran unsandboxed says so, for the final report', async () => {
  const call = mk();
  assert.match(await call('bash', { command: 'mvn test', unsandboxed: true }), /ran outside the sandbox.*Say so in your final message/);
  assert.equal(await call('bash', { command: 'ls' }), 'ok');
  assert.equal(await call('bash', { command: 'mvn test', unsandboxed: true }, { status: 'error' }), 'ok');
  assert.match(await call('bash_start', { command: 'x', unsandboxed: true }), /outside the sandbox/);
});

test('after a sizeable change, the first verifying run reminds about the reviewer, until it is called', async () => {
  const call = mk();
  const big = 'x\n'.repeat(REVIEW_LINES);
  assert.equal(await call('run_checks'), 'ok'); // nothing changed yet
  await call('edit_file', { file_path: '/a', old_string: 'a', new_string: 'b' });
  assert.equal(await call('run_checks'), 'ok'); // a one-line edit is the model's call
  await call('write_file', { file_path: '/b', content: big });
  assert.match(await call('run_checks'), /have not asked the reviewer/);
  await call('task', { subagent_type: 'reviewer', description: 'x' });
  assert.equal(await call('run_checks'), 'ok');
  await call('write_file', { file_path: '/c', content: big }); // a new big change needs a new review
  assert.match(await call('bash', { command: 'mvn -o test' }), /reviewer/);
  assert.match(await call('run_checks'), /reviewer/);
  assert.equal(await call('run_checks'), 'ok'); // at most twice in a row
});

test('several small edits across enough files also count as sizeable', async () => {
  const call = mk();
  for (let i = 0; i < REVIEW_FILES - 1; i++) {
    await call('edit_file', { file_path: `/f${i}`, old_string: 'a', new_string: 'b' });
  }

  assert.equal(await call('run_checks'), 'ok');
  await call('multi_edit', { path: '/last', edits: [{ old_string: 'a', new_string: 'b' }] });
  assert.match(await call('run_checks'), /reviewer/);
});

test('a long run of lookups gets a nudge to act, twice at most, and a change resets it', async () => {
  const call = mk();
  for (let i = 1; i < LOOKUP_BUDGET; i++) {
    assert.equal(await call(i % 2 ? 'search' : 'read_file'), 'ok', String(i));
  }

  assert.match(await call('find_files'), new RegExp(`${LOOKUP_BUDGET} lookups`));
  for (let i = 1; i < LOOKUP_BUDGET; i++) {
    assert.equal(await call('ls'), 'ok');
  }

  assert.match(await call('ls'), /lookups/);
  for (let i = 0; i < 3 * LOOKUP_BUDGET; i++) {
    assert.equal(await call('ls'), 'ok');
  }

  await call('edit_file');
  for (let i = 1; i < LOOKUP_BUDGET; i++) {
    assert.equal(await call('ls'), 'ok');
  }

  assert.match(await call('ls'), /lookups/);
  // Other chats keep their own count.
  assert.equal(await call('ls', {}, { thread: 'U' }), 'ok');
});

test('a wait returns as soon as the condition holds, and never waits past the cap or an abort', async () => {
  let count = 0;
  const t0 = Date.now();
  await waitUntil(() => ++count >= 3, 10, undefined, 10);
  assert.ok(Date.now() - t0 < 1000 && count === 3);
  const t1 = Date.now();
  await waitUntil(() => false, 1, undefined, 10);
  assert.ok(Date.now() - t1 >= 900 && Date.now() - t1 < 1500);
  const ac = new AbortController();
  setTimeout(() => ac.abort(), 50);
  const t2 = Date.now();
  await waitUntil(() => false, 30, ac.signal, 10);
  assert.ok(Date.now() - t2 < 500);
  assert.ok(MAX_WAIT_SEC < 60);
});

test('bash_status with wait_seconds waits for a running job to end; bash_output waits for new output', async () => {
  const job: Job = { id: 'j1', threadId: 'T', name: 'Build', status: 'running', exitCode: null, startedAt: Date.now(), endedAt: null };
  let out = '';
  const jobs = {
    get: () => job,
    list: () => [job],
    markTold: () => {},
    isListenBlocked: () => false,
    output: (_id: string, from: number) => ({ text: out.slice(from), next: out.length, skipped: 0 })
  };
  const tools = jobTools(jobs as never, () => '/w');
  const status = tools.find((tool) => tool.name === 'bash_status') as unknown as Invokable;
  const output = tools.find((tool) => tool.name === 'bash_output') as unknown as Invokable;
  const cfg = { configurable: { thread_id: 'T' } };
  setTimeout(() => {
    job.status = 'exited';
    job.exitCode = 0;

    return (job.endedAt = Date.now());
  }, 400);
  const t0 = Date.now();
  assert.match(String(await status.invoke({ job_id: 'j1', wait_seconds: 10 }, cfg)), /exited \(exit 0\)/);
  assert.ok(Date.now() - t0 < 3000);
  job.status = 'running';
  setTimeout(() => (out = 'BUILD OK\n'), 300);
  assert.match(String(await output.invoke({ job_id: 'j1', from: 0, wait_seconds: 10 }, cfg)), /BUILD OK/);
  // No wait: returns at once.
  const t1 = Date.now();
  await status.invoke({ job_id: 'j1' }, cfg);
  assert.ok(Date.now() - t1 < 200);
});
