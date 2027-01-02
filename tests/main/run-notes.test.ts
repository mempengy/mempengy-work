import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AIMessage, HumanMessage, ToolMessage } from 'langchain';
import { LOOKUP_BUDGET, REVIEW_FILES, REVIEW_LINES, runNotes } from '@mempengy/core/agent/run-notes';
import { MAX_WAIT_SEC, jobTools, waitUntil } from '@mempengy/core/agent/tools/job-tools';

/** The one hook these tests call, loosely typed so a fake request can be passed. */
type Middleware = { wrapToolCall: (request: unknown, handler: (request?: unknown) => Promise<ToolMessage>) => Promise<ToolMessage> };

type Job = { id: string; threadId: string; name: string; status: string; exitCode: number | null; startedAt: number; endedAt: number | null };
type Invokable = { invoke: (input: object, config: object) => Promise<unknown> };

const mk = () => {
  const mw = runNotes() as unknown as Middleware;

  return async (
    name: string,
    args: object = {},
    opts: { status?: 'error' | 'success'; content?: string; thread?: string; messages?: unknown[]; events?: unknown[]; toolCallId?: string } = {}
  ) => {
    const toolCallId = opts.toolCallId ?? 'c';
    const result = await mw.wrapToolCall(
      { toolCall: { id: toolCallId, name, args }, messages: opts.messages, runtime: { configurable: { thread_id: opts.thread ?? 'T' } } },
      async () =>
        new ToolMessage({
          content: opts.content ?? 'ok',
          tool_call_id: toolCallId,
          name,
          status: opts.status ?? 'success',
          additional_kwargs: opts.events ? { verificationEvents: opts.events } : {}
        })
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

test('review reminders require structured current passing evidence, and stop after review', async () => {
  const call = mk();
  const big = 'x\n'.repeat(REVIEW_LINES);
  assert.equal(await call('run_checks'), 'ok'); // nothing changed yet
  await call('edit_file', { file_path: '/a', old_string: 'a', new_string: 'b' });
  assert.equal(await call('run_checks'), 'ok'); // a one-line edit is the model's call
  await call('write_file', { file_path: '/b', content: big });
  const request = [new HumanMessage({ id: 'r', content: 'change' }), new AIMessage({ content: '', tool_calls: [{ id: 'c', name: 'run_checks', args: {} }] })];
  const eventBase = { version: 1, requestId: 'r', namespace: 'lead', toolCallId: 'edit-evidence', ordinal: 0 };
  const changed = { ...eventBase, kind: 'changed', root: '/work', paths: ['src/a.ts'], revision: 'A' };
  const passed = {
    ...eventBase,
    toolCallId: 'c',
    ordinal: 0,
    kind: 'checked',
    root: '/work',
    revision: 'A',
    scope: 'all',
    unmatched: [],
    rows: [{ id: 'unit', name: 'unit', status: 'passed', exitCode: 0 }]
  };
  assert.match(
    await call(
      'run_checks',
      {},
      {
        messages: [
          request[0],
          request[1],
          new AIMessage({ content: '', tool_calls: [{ id: 'edit-evidence', name: 'edit_file', args: {} }] }),
          new ToolMessage({ content: 'edit', tool_call_id: 'edit-evidence', name: 'edit_file', additional_kwargs: { verificationEvents: [changed] } })
        ],
        events: [passed]
      }
    ),
    /Relevant checks pass.*reviewer/
  );
  const reviewed = { ...eventBase, toolCallId: 'c', ordinal: 1, kind: 'reviewed', root: '/work', revision: 'A', passed: true };
  await call(
    'task',
    { subagent_type: 'reviewer', description: 'x' },
    {
      messages: [
        request[0],
        request[1],
        new AIMessage({ content: '', tool_calls: [{ id: 'edit-evidence', name: 'edit_file', args: {} }] }),
        new ToolMessage({ content: 'edit', tool_call_id: 'edit-evidence', name: 'edit_file', additional_kwargs: { verificationEvents: [changed] } })
      ],
      events: [passed, reviewed]
    }
  );
  assert.equal(await call('run_checks'), 'ok');
  await call('write_file', { file_path: '/c', content: big }); // a new big change needs a new review
  assert.equal(await call('bash', { command: 'mvn -o test' }), 'ok'); // command text is not verification evidence
  assert.equal(await call('run_checks'), 'ok'); // size alone cannot request review
  assert.equal(await call('run_checks'), 'ok'); // at most twice in a row
});

test('a failed reviewer gives no review credit', async () => {
  const call = mk();
  await call('write_file', { file_path: '/large', content: 'x\n'.repeat(REVIEW_LINES) });
  await call('task', { subagent_type: 'reviewer' }, { status: 'error' });
  assert.equal(await call('run_checks'), 'ok');
});

test('a repeated diagnosed failure warns once after two confirmed repairs', async () => {
  const call = mk();
  const request = new HumanMessage({ id: 'repeat-r', content: 'Fix failing test.' });
  const history: unknown[] = [request];
  const event = (id: string, ordinal: number, kind: 'changed' | 'checked', revision: string, location?: string) =>
    kind === 'changed'
      ? { version: 1, requestId: 'repeat-r', namespace: 'lead', toolCallId: id, ordinal, kind, root: '/work', paths: ['src/a.ts'], revision }
      : {
          version: 1,
          requestId: 'repeat-r',
          namespace: 'lead',
          toolCallId: id,
          ordinal,
          kind,
          root: '/work',
          revision,
          scope: 'all',
          unmatched: [],
          rows: [{ id: 'unit', name: 'unit tests', status: 'failed', exitCode: 1, diagnosticCode: 'TS2345', location }]
        };
  const add = async (toolName: string, eventId: string, verificationEvent: object) => {
    history.push(new AIMessage({ content: '', tool_calls: [{ id: eventId, name: toolName, args: {} }] }));
    const output = await call(toolName, {}, { messages: history, events: [verificationEvent], toolCallId: eventId });
    history.push(new ToolMessage({ content: output, name: toolName, tool_call_id: eventId, additional_kwargs: { verificationEvents: [verificationEvent] } }));

    return output;
  };

  await add('edit_file', 'edit-1', event('edit-1', 0, 'changed', 'A'));
  await add('run_checks', 'check-1', event('check-1', 0, 'checked', 'A', 'src/a.test.ts:10'));
  await add('edit_file', 'edit-2', event('edit-2', 0, 'changed', 'B'));
  await add('run_checks', 'check-2', event('check-2', 0, 'checked', 'B', 'src/a.test.ts:11'));
  await add('edit_file', 'edit-3', event('edit-3', 0, 'changed', 'C'));
  const warning = await add('run_checks', 'check-3', event('check-3', 0, 'checked', 'C', 'src/a.test.ts:99'));
  assert.match(warning, /two confirmed repairs/);
  assert.doesNotMatch(await add('run_checks', 'check-4', event('check-4', 0, 'checked', 'C', 'src/a.test.ts:7')), /two confirmed repairs/);
});

test('a reviewer fix needs another check and does not trigger a recursive review', async () => {
  const call = mk();
  await call('write_file', { file_path: '/large', content: 'x\n'.repeat(REVIEW_LINES) });
  const human = new HumanMessage({ id: 'review-fix', content: 'change' });
  const changed = {
    version: 1,
    requestId: 'review-fix',
    namespace: 'lead',
    toolCallId: 'edit',
    ordinal: 0,
    kind: 'changed',
    root: '/work',
    paths: ['src/a.ts'],
    revision: 'A'
  };
  const passed = {
    version: 1,
    requestId: 'review-fix',
    namespace: 'lead',
    toolCallId: 'c',
    ordinal: 0,
    kind: 'checked',
    root: '/work',
    revision: 'A',
    scope: 'all',
    unmatched: [],
    rows: [{ id: 'unit', name: 'unit', status: 'passed', exitCode: 0 }]
  };
  const history = [
    human,
    new AIMessage({ content: '', tool_calls: [{ id: 'edit', name: 'edit_file', args: {} }] }),
    new ToolMessage({ content: 'edit', tool_call_id: 'edit', name: 'edit_file', additional_kwargs: { verificationEvents: [changed] } })
  ];
  const checkCall = new AIMessage({ content: '', tool_calls: [{ id: 'c', name: 'run_checks', args: {} }] });
  assert.match(await call('run_checks', {}, { messages: [...history, checkCall], events: [passed] }), /Relevant checks pass/);
  await call('task', { subagent_type: 'reviewer' }, { messages: [...history, checkCall], events: [passed] });
  assert.equal(await call('run_checks', {}, { messages: [...history, checkCall], events: [passed] }), 'ok');
});

test('several small edits across enough files also count as sizeable', async () => {
  const call = mk();
  for (let i = 0; i < REVIEW_FILES - 1; i++) {
    await call('edit_file', { file_path: `/f${i}`, old_string: 'a', new_string: 'b' });
  }

  assert.equal(await call('run_checks'), 'ok');
  await call('multi_edit', { path: '/last', edits: [{ old_string: 'a', new_string: 'b' }] });
  assert.equal(await call('run_checks'), 'ok'); // size alone does not bypass the passing-check gate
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
