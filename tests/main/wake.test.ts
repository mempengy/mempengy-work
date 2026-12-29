import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStores } from '../support/stores';
import { MAX_WAKES, RunCoordinator, type RunDeps } from '@mempengy/core/runs';
import { SessionStore } from '@mempengy/core/sessions';
import { JobManager } from '@mempengy/core/jobs';
import { jobTools } from '@mempengy/core/agent/tools/job-tools';
import type { AgentEvent, RunOptions, Steer } from '@mempengy/shared/events';

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

interface Job {
  id: string;
  name: string;
  status: string;
  exitCode: number | null;
}

/** A chat whose runs end at once unless `hold` keeps them going, with jobs the test finishes by hand. */
async function setup({ hold = false, isWorker = false } = {}) {
  const { threads, transcripts } = openStores();
  const sessions = new SessionStore(threads, transcripts);
  const id = (await threads.create(null, 'p:m')).id;
  const sent: string[] = [];
  const run: { options?: RunOptions; emit?: (ev: AgentEvent) => void } = {};
  let finished: Job[] = [];
  const agent = {
    send: async (options: RunOptions, content: unknown, emit: (ev: AgentEvent) => void) => {
      sent.push(String(content));
      run.options = options;
      run.emit = emit;
      emit({ type: 'run_start', threadId: id });
      if (!hold) {
        emit({ type: 'run_end', threadId: id, reason: 'done' });
      }
    },
    stop: () => run.emit?.({ type: 'run_end', threadId: id, reason: 'stopped' }),
    latestCheckpointId: async () => null,
    title: async () => 'A written title'
  };
  const deps: RunDeps = {
    settings: {
      activeModel: 'p:m',
      helperFor: () => '',
      orchestrator: { isOn: false, design: '', build: '', explore: '' },
      permissionMode: 'ask',
      sandbox: { enabled: true, network: false }
    },
    threads,
    transcripts,
    sessions,
    agent: agent as unknown as RunDeps['agent'],
    networkApprovals: { allow: () => {}, allowListening: () => {} },
    attachments: { resolve: async (attachments) => attachments, content: async (content) => content },
    jobs: { finished: () => finished as never, markTold: (ids) => void (finished = finished.filter((job) => !ids.includes(job.id))) },
    hooks: { isBackground: () => isWorker } as RunDeps['hooks'],
    projects: {
      projectOf: async () => undefined,
      allowCommand: async () => {},
      foldersOf: async () => ({ folders: [], missing: [], readOnly: false }),
      rootOf: async () => '/tmp/work',
      instructionsOf: async () => ''
    },
    tracker: { snapshot: async () => {} },
    snapshots: { track: async () => null, diff: async () => ({ files: [], additions: 0, deletions: 0, truncated: false }) },
    wakeDelayMs: 0
  };
  const runs = new RunCoordinator(deps);
  const finish = (job: Partial<Job> = {}) => {
    finished.push({ id: `j${sent.length}`, name: 'Build', status: 'exited', exitCode: 0, ...job });
    runs.workFinished(id);
  };

  const blocks = () => sessions.snapshot(id).state.blocks.map((block) => block.kind);

  return { runs, sessions, id, sent, run, finish, blocks, untold: () => finished.length };
}

test('a job that ends while the chat is idle starts a turn that says so, with no user message', async () => {
  const chat = await setup();
  chat.runs.start(chat.id, 'build it');
  await settle();
  chat.finish();
  await settle();
  assert.equal(chat.sent.length, 2);
  assert.match(chat.sent[1], /^\(Automatic notice[\s\S]*"Build" exited \(exit 0\)/);
  assert.deepEqual(chat.blocks(), ['user', 'wake']);
  assert.equal(chat.sessions.snapshot(chat.id).state.status, 'idle');
  assert.equal(chat.untold(), 0);
});

test('jobs that end together are told in one turn', async () => {
  const chat = await setup();
  chat.runs.start(chat.id, 'build it');
  await settle();
  chat.finish({ id: 'a', name: 'Build' });
  chat.finish({ id: 'b', name: 'Tests', status: 'failed', exitCode: 1 });
  await settle();
  assert.equal(chat.sent.length, 2);
  assert.match(chat.sent[1], /"Build"[\s\S]*"Tests" failed/);
});

test('a job that ends during a run joins it after its next tool calls, and starts no second turn', async () => {
  const chat = await setup({ hold: true });
  chat.runs.start(chat.id, 'build it');
  await settle();
  chat.finish();

  const steered = (await chat.run.options!.steer!()) as Steer[];
  assert.equal(steered.length, 1);
  steered[0].record();
  assert.equal(chat.untold(), 0);
  chat.run.emit!({ type: 'run_end', threadId: chat.id, reason: 'done' });
  await settle();
  assert.equal(chat.sent.length, 1);
  assert.deepEqual(chat.blocks(), ['user', 'wake']);
});

test('a job that ends during a run which never looks again starts a turn when the run is over', async () => {
  const chat = await setup({ hold: true });
  chat.runs.start(chat.id, 'build it');
  await settle();
  chat.finish();
  await settle();
  assert.equal(chat.sent.length, 1);
  chat.run.emit!({ type: 'run_end', threadId: chat.id, reason: 'done' });
  await settle();
  assert.equal(chat.sent.length, 2);
});

test('a stopped chat is not woken; it hears with the next message', async () => {
  const chat = await setup({ hold: true });
  chat.runs.start(chat.id, 'build it');
  await settle();
  chat.runs.stop(chat.id);
  await settle();
  chat.finish();
  await settle();
  assert.equal(chat.sent.length, 1);
  chat.runs.start(chat.id, 'what happened?');
  await settle();
  assert.match(chat.sent[1], /^what happened\?[\s\S]*"Build" exited/);
});

test('a job somebody stopped, and any job of a worker, wake nothing', async () => {
  const stopped = await setup();
  stopped.runs.start(stopped.id, 'go');
  await settle();
  stopped.finish({ status: 'killed', exitCode: null });
  await settle();
  assert.equal(stopped.sent.length, 1);

  const worker = await setup({ isWorker: true });
  worker.runs.start(worker.id, 'go');
  await settle();
  worker.finish();
  await settle();
  assert.equal(worker.sent.length, 1);
});

test('only so many turns start in a row without a word from the user', async () => {
  const chat = await setup();
  chat.runs.start(chat.id, 'watch it');
  await settle();
  for (let i = 0; i <= MAX_WAKES; i++) {
    chat.finish();
    await settle();
  }

  assert.equal(chat.sent.length, 1 + MAX_WAKES);
  chat.runs.start(chat.id, 'carry on');
  await settle();
  chat.finish();
  await settle();
  assert.equal(chat.sent.length, 3 + MAX_WAKES);
});

test('the job manager reports a job that ends by itself, not one that was stopped', async () => {
  const jobs = new JobManager();
  const ended: string[] = [];
  jobs.onEnd((job) => ended.push(job.name));
  const options = { sandbox: { enabled: false, network: false } };
  const stopped = jobs.start('t', '/tmp', 'sleep 30', { name: 'stopped', ...options });
  jobs.start('t', '/tmp', 'true', { name: 'quick', ...options });
  jobs.kill(stopped.id);
  while (jobs.running()) {
    await settle();
  }

  assert.deepEqual(ended, ['quick']);
});

test('bash_start promises a notice only where one comes, and a job the agent saw end is not told again', async () => {
  const job = { id: 'j1', threadId: 'T', name: 'Build', status: 'exited', exitCode: 0, startedAt: 0, endedAt: 1 };
  const told: string[] = [];
  const jobs = { start: () => job, get: () => job, list: () => [job], markTold: (ids: string[]) => void told.push(...ids) };
  const invoke = async (name: string, input: object, canWake: boolean) => {
    const found = jobTools(jobs as never, () => '/tmp', { canWake: () => canWake }).find((tool) => tool.name === name)!;

    return String(await (found as { invoke: (args: object, config: object) => Promise<unknown> }).invoke(input, { configurable: { thread_id: 'T' } }));
  };

  assert.match(await invoke('bash_start', { command: 'x' }, true), /you are told when it ends/);
  assert.doesNotMatch(await invoke('bash_start', { command: 'x' }, false), /told/);
  await invoke('bash_status', { job_id: 'j1' }, true);
  assert.deepEqual(told, ['j1']);
});

test('a run that was cut off can be resumed once: the model is told its last step may not have finished, and the user sees no message', async () => {
  const chat = await setup();
  assert.equal(chat.runs.resumeLost(chat.id), false, 'nothing to resume in a chat that is idle');

  chat.sessions.emit(chat.id, { type: 'run_start', threadId: chat.id });
  chat.sessions.emit(chat.id, { type: 'run_end', threadId: chat.id, reason: 'stopped' });
  assert.equal(chat.runs.resumeLost(chat.id), false, 'a run the user stopped is not resumed');

  chat.sessions.emit(chat.id, { type: 'run_start', threadId: chat.id });
  chat.sessions.emit(chat.id, { type: 'run_end', threadId: chat.id, reason: 'stopped', cause: 'lost' });
  assert.equal(chat.sessions.snapshot(chat.id).state.isLost, true);
  assert.equal(chat.runs.resumeLost(chat.id), true);
  await settle();

  assert.equal(chat.sent.length, 1);
  assert.match(chat.sent[0], /cut off/);
  assert.match(chat.sent[0], /read them again before you edit/);
  assert.ok(!chat.blocks().some((kind) => kind === 'user'), 'no message from the user was added');
  assert.equal(chat.sessions.snapshot(chat.id).state.isLost, undefined, 'a new run clears the cut-off notice');
  assert.equal(chat.runs.resumeLost(chat.id), false, 'and it cannot be resumed twice');
});
