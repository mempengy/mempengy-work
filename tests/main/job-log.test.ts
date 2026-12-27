import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ToolMessage } from '@langchain/core/messages';
import { isErrorLine, isWarningLine, toLines } from '../../src/shared/job-log';
import { groupJobs, hasUnseenFailure } from '../../src/renderer/src/components/rightpane/job-groups';
import { PASSED_SHOWN_MS, summarizeJobs } from '../../src/renderer/src/components/chat/job-summary';
import type { JobInfo } from '../../src/shared/ipc';
import { jobTools } from '../../src/main/agent/tools/job-tools';

const job = (id: string, status: JobInfo['status'], startedAt: number, endedAt: number | null): JobInfo => ({
  id,
  threadId: 't',
  command: id,
  name: id,
  status,
  exitCode: null,
  startedAt,
  endedAt,
  bytes: 0
});
const idsOf = (jobs: JobInfo[]) => jobs.map((entry) => entry.id);
type Invokable = { invoke(args: object, config?: unknown): Promise<unknown> };

test('log lines lose color codes and keep what a redrawn line ended as', () => {
  assert.deepEqual(toLines('\x1b[32mok\x1b[0m\r\n10%\r90%\n'), ['ok', '90%']);
});

test('errors and warnings are told apart from counts of none', () => {
  assert.ok(isErrorLine('[ERROR] Tests failed'));
  assert.ok(isErrorLine("src/a.ts(1,2): error TS2322: Type 'string'"));
  assert.ok(isWarningLine('[WARNING] Deprecated API'));
  assert.ok(!isErrorLine('Found 0 errors. Watching for file changes.'));
  assert.ok(!isErrorLine('Tests run: 14, Failures: 0, Errors: 0'));
});

test('running jobs are listed apart from ended ones, which come latest first', () => {
  const groups = groupJobs([job('old', 'exited', 1, 3), job('live', 'running', 4, null), job('broken', 'failed', 2, 6)]);

  assert.deepEqual(idsOf(groups.running), ['live']);
  assert.deepEqual(idsOf(groups.finished), ['broken', 'old']);
});

test('a failure stays news until it is looked at', () => {
  const jobs = [job('broken', 'failed', 1, 2)];

  assert.ok(hasUnseenFailure(jobs, new Set()));
  assert.ok(!hasUnseenFailure(jobs, new Set(['broken'])));
});

test('the line above the message box says what runs, what failed unseen and what has just passed', () => {
  const jobs = [job('live', 'running', 1, null), job('broken', 'failed', 1, 50), job('passed', 'exited', 1, 99_000), job('stopped', 'killed', 1, 99_000)];
  const summary = summarizeJobs(jobs, new Set(), 100_000);

  assert.deepEqual(idsOf(summary.running), ['live']);
  assert.equal(summary.failed?.id, 'broken');
  assert.equal(summary.passed?.id, 'passed');

  const later = summarizeJobs(jobs, new Set(['broken']), 99_000 + PASSED_SHOWN_MS);

  assert.equal(later.failed, undefined);
  assert.equal(later.passed, undefined);
});

test('background tools keep readable text and expose only real job status metadata', async () => {
  const current: JobInfo = { ...job('job-1', 'running', 10, null), threadId: 't', exitCode: null, bytes: 0 };
  const manager = {
    start: () => ({ ...current }),
    get: () => ({ ...current }),
    list: () => [{ ...current }],
    markTold: () => {},
    kill: () => {
      current.status = 'killed';
      current.endedAt = 20;
    },
    output: () => ({ text: 'out', next: 3, skipped: 0 }),
    isListenBlocked: () => false
  };
  const [startTool, statusTool] = jobTools(manager as never, () => '/work');
  const start = startTool as unknown as Invokable;
  const status = statusTool as unknown as Invokable;
  const callConfig = (id: string, name: string, args: Record<string, unknown>) => ({
    configurable: { thread_id: 't', workspace: '/work' },
    toolCall: { id, name, args }
  });
  const plain = await start.invoke({ command: 'npm test' }, { configurable: { thread_id: 't' } } as never);
  assert.equal(typeof plain, 'string');
  assert.match(String(plain), /Started job job-1/);

  const started = (await start.invoke(
    { command: 'npm test' },
    callConfig('start-1', 'bash_start', { command: 'npm test' }) as never
  )) as unknown as ToolMessage;
  assert.ok(ToolMessage.isInstance(started));
  assert.match(String(started.content), /Started job job-1/);
  assert.equal((started.artifact as { jobStart: { id: string } }).jobStart.id, 'job-1');
  assert.equal(JSON.stringify(started.artifact).includes('npm test'), false);

  current.status = 'exited';
  current.exitCode = 0;
  current.endedAt = 30;
  const finished = (await status.invoke({ job_id: 'job-1' }, callConfig('status-1', 'bash_status', { job_id: 'job-1' }) as never)) as unknown as ToolMessage;
  assert.ok(ToolMessage.isInstance(finished));
  assert.match(String(finished.content), /job-1 .*exited/);
  assert.deepEqual((finished.artifact as { jobStatus: unknown }).jobStatus, {
    id: 'job-1',
    status: 'exited',
    exitCode: 0,
    startedAt: 10,
    endedAt: 30
  });

  const all = (await status.invoke({}, callConfig('status-all', 'bash_status', {}) as never)) as unknown as ToolMessage;
  assert.equal(Array.isArray((all.artifact as { jobStatuses: unknown[] }).jobStatuses), true);
  assert.equal(JSON.stringify(all.artifact).includes('npm test'), false);
});
