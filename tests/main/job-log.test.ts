import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isErrorLine, isWarningLine, toLines } from '../../src/shared/job-log';
import { groupJobs, hasUnseenFailure } from '../../src/renderer/src/components/rightpane/job-groups';
import { PASSED_SHOWN_MS, summarizeJobs } from '../../src/renderer/src/components/chat/job-summary';
import type { JobInfo } from '../../src/shared/ipc';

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
