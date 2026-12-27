import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import type { JobEvent } from '@mempengy/shared/ipc/chats';
import { JobManager } from '@mempengy/core/jobs';
import { watchRemoteJobs } from '@mempengy/core/boot/services';
import { UNSANDBOXED } from '../support/workspace-suite';
import { createComputeRuntime, createLinkPair, RuntimeRegistry } from '@mempengy/core/workspace/remote';

/** A server's job list watching one compute runtime that is joined over a loopback link. */
async function join_() {
  const registry = new RuntimeRegistry({ graceMs: 100 });
  const events: JobEvent[] = [];
  const jobs = new JobManager((event) => events.push(event));
  const ended: string[] = [];
  jobs.onEnd((job) => ended.push(`${job.id}:${job.status}`));
  watchRemoteJobs(registry, jobs);
  const { runtimeId, credential } = await registry.issue('alice', 'laptop');
  const record = (await registry.authenticate(credential))!;
  let compute = createComputeRuntime({ dataDir: mkdtempSync(join(tmpdir(), 'jobs-data-')), runtimeId });
  let link = createLinkPair();
  const connect = () => {
    link = createLinkPair();
    registry.accept(record, link[0]);
    compute.runtime.attach(link[1]);
  };

  connect();
  const runtime = registry.runtimeFor('alice')!;

  return {
    jobs,
    events,
    ended,
    runtime,
    drop: () => link[0].close(),
    reconnect: connect,
    restartCompute: () => {
      compute.runtime.stop();
      compute.jobs.killAll();
      compute = createComputeRuntime({ dataDir: mkdtempSync(join(tmpdir(), 'jobs-data-')), runtimeId });
      connect();
    },
    computeJobs: () => compute.jobs,
    close: () => {
      compute.runtime.stop();
      compute.jobs.killAll();
      registry.revokeAll();
    }
  };
}

const waitFor = async (condition: () => boolean, what: string) => {
  for (let i = 0; i < 100 && !condition(); i++) {
    await sleep(50);
  }

  assert.ok(condition(), what);
};

test('a job on compute shows in the server job list, ends there once, and is told once', async () => {
  const fixture = await join_();
  try {
    const folder = mkdtempSync(join(tmpdir(), 'jobs-folder-'));
    const started = await fixture.runtime.workspace.jobs.start('chat-1', folder, 'echo hello; sleep 0.3', { name: 'greet', sandbox: UNSANDBOXED });
    await waitFor(() => fixture.jobs.list('chat-1').length === 1, 'the job is listed on the server');
    assert.equal(fixture.events[0].type, 'started');

    await waitFor(() => fixture.jobs.finished('chat-1').length === 1, 'the job ended on the server');
    assert.deepEqual(fixture.ended, [`${started.id}:exited`]);
    const output = await fixture.jobs.read(started.id);
    assert.match(output.text, /hello/);

    fixture.jobs.markTold([started.id]);
    assert.deepEqual(fixture.jobs.finished('chat-1'), []);
    await sleep(100);
    assert.equal(fixture.computeJobs().isReported(started.id), true, 'compute was told too');
  } finally {
    fixture.close();
  }
});

test('stopping a job from the server stops it on compute, and a killed job is not announced as ended by itself', async () => {
  const fixture = await join_();
  try {
    const started = await fixture.runtime.workspace.jobs.start('chat-1', mkdtempSync(join(tmpdir(), 'jobs-folder-')), 'sleep 30', { sandbox: UNSANDBOXED });
    await waitFor(() => fixture.jobs.get(started.id)?.status === 'running', 'running on the server');
    fixture.jobs.kill(started.id);
    await waitFor(() => fixture.jobs.get(started.id)?.status === 'killed', 'killed on the server');

    assert.deepEqual(fixture.ended, []);
  } finally {
    fixture.close();
  }
});

test('a job that ends while the connection is down is found out about when it comes back', async () => {
  const fixture = await join_();
  try {
    const started = await fixture.runtime.workspace.jobs.start('chat-1', mkdtempSync(join(tmpdir(), 'jobs-folder-')), 'sleep 0.5', { sandbox: UNSANDBOXED });
    await waitFor(() => fixture.jobs.get(started.id)?.status === 'running', 'running on the server');
    fixture.drop();
    await sleep(900);
    assert.equal(fixture.jobs.get(started.id)?.status, 'running', 'the server cannot know yet');
    fixture.reconnect();
    await waitFor(() => fixture.jobs.get(started.id)?.status === 'exited', 'caught up after the reconnect');

    assert.deepEqual(fixture.ended, [`${started.id}:exited`]);
  } finally {
    fixture.close();
  }
});

test('jobs that a restarted compute no longer has are ended on the server, once', async () => {
  const fixture = await join_();
  try {
    const started = await fixture.runtime.workspace.jobs.start('chat-1', mkdtempSync(join(tmpdir(), 'jobs-folder-')), 'sleep 30', { sandbox: UNSANDBOXED });
    await waitFor(() => fixture.jobs.get(started.id)?.status === 'running', 'running on the server');
    fixture.restartCompute();
    await waitFor(() => fixture.jobs.get(started.id)?.status === 'failed', 'settled as failed');

    assert.deepEqual(fixture.ended, [`${started.id}:failed`]);
  } finally {
    fixture.close();
  }
});
