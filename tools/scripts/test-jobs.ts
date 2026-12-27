import assert from 'node:assert/strict';
import { JobManager } from '@mempengy/core/jobs';
import { DEFAULT_SANDBOX_SETTINGS } from '@mempengy/core/sandbox/types';
import { SandboxManager } from '@mempengy/core/sandbox';

const events: string[] = [];
// Jobs are tested for what they do, not for the sandbox. Where the machine has a sandbox engine (macOS) they run in it; where it has none
// (Linux) they run as they are, since a chat with the sandbox off does too.
const sandboxed = new SandboxManager().isAvailable();
const options = sandboxed ? {} : { sandbox: { ...DEFAULT_SANDBOX_SETTINGS, enabled: false } };
const manager = new JobManager((e) => events.push(`${e.type}:${e.job.status}`));
const wait = async (isDone: () => boolean, ms = 4000) => {
  const startedAt = Date.now();
  while (!isDone()) {
    if (Date.now() - startedAt > ms) {
      throw new Error('timeout');
    }

    await new Promise((done) => setTimeout(done, 25));
  }
};

// A short job: output, exit code, reported once.
const failingJob = manager.start('t1', process.cwd(), 'echo hello; echo oops 1>&2; exit 3', options);
await wait(() => manager.get(failingJob.id)!.status !== 'running');
assert.equal(manager.get(failingJob.id)!.status, 'failed');
assert.equal(manager.get(failingJob.id)!.exitCode, 3);
const output = manager.output(failingJob.id, 0);
assert.ok(output.text.includes('hello') && output.text.includes('oops'));
assert.equal(manager.output(failingJob.id, output.next).text, '');
assert.equal(manager.finished('t1').length, 1);
manager.markTold(manager.finished('t1').map((j) => j.id));
assert.equal(manager.finished('t1').length, 0);

// Jobs are per task.
assert.equal(manager.list('t2').length, 0);

// Kill stops the whole process group.
const sleepingJob = manager.start('t1', process.cwd(), 'sleep 30 & sleep 30', options);
assert.equal(manager.get(sleepingJob.id)!.status, 'running');
manager.kill(sleepingJob.id);
await wait(() => manager.get(sleepingJob.id)!.status !== 'running');
assert.equal(manager.get(sleepingJob.id)!.status, 'killed');

// The buffer keeps the tail and reports what was skipped.
const noisyJob = manager.start('t3', process.cwd(), 'head -c 1500000 /dev/zero | tr "\\0" x; echo END', options);
await wait(() => manager.get(noisyJob.id)!.status !== 'running');
const big = manager.output(noisyJob.id, 0);
assert.ok(big.skipped > 400_000 && big.text.endsWith('END\n'));
assert.equal(manager.get(noisyJob.id)!.bytes, 1_500_004);

// Limit of running jobs per task.
const ids = Array.from({ length: 8 }, () => manager.start('t4', process.cwd(), 'sleep 30', options).id);
assert.throws(() => manager.start('t4', process.cwd(), 'sleep 30', options), /already has 8/);
manager.killThread('t4');
await wait(() => ids.every((i) => manager.get(i)!.status === 'killed'));
assert.ok(events.includes('started:running') && events.includes('changed:failed'));
console.log('jobs ok');
