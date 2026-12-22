import assert from 'node:assert/strict';
import { JobManager } from '../src/main/jobs';

const events: string[] = [];
const m = new JobManager((e) => events.push(`${e.type}:${e.job.status}`));
const wait = async (f: () => boolean, ms = 4000) => {
  const t = Date.now();
  while (!f()) {
    if (Date.now() - t > ms) {
      throw new Error('timeout');
    }

    await new Promise((r) => setTimeout(r, 25));
  }
};

// A short job: output, exit code, reported once.
const a = m.start('t1', process.cwd(), 'echo hello; echo oops 1>&2; exit 3');
await wait(() => m.get(a.id)!.status !== 'running');
assert.equal(m.get(a.id)!.status, 'failed');
assert.equal(m.get(a.id)!.exitCode, 3);
const o = m.output(a.id, 0);
assert.ok(o.text.includes('hello') && o.text.includes('oops'));
assert.equal(m.output(a.id, o.next).text, '');
assert.equal(m.finished('t1').length, 1);
m.markTold(m.finished('t1').map((j) => j.id));
assert.equal(m.finished('t1').length, 0);

// Jobs are per task.
assert.equal(m.list('t2').length, 0);

// Kill stops the whole process group.
const b = m.start('t1', process.cwd(), 'sleep 30 & sleep 30');
assert.equal(m.get(b.id)!.status, 'running');
m.kill(b.id);
await wait(() => m.get(b.id)!.status !== 'running');
assert.equal(m.get(b.id)!.status, 'killed');

// The buffer keeps the tail and reports what was skipped.
const c = m.start('t3', process.cwd(), 'head -c 1500000 /dev/zero | tr "\\0" x; echo END');
await wait(() => m.get(c.id)!.status !== 'running');
const big = m.output(c.id, 0);
assert.ok(big.skipped > 400_000 && big.text.endsWith('END\n'));
assert.equal(m.get(c.id)!.bytes, 1_500_004);

// Limit of running jobs per task.
const ids = Array.from({ length: 8 }, () => m.start('t4', process.cwd(), 'sleep 30').id);
assert.throws(() => m.start('t4', process.cwd(), 'sleep 30'), /already has 8/);
m.killThread('t4');
await wait(() => ids.every((i) => m.get(i)!.status === 'killed'));
assert.ok(events.includes('started:running') && events.includes('changed:failed'));
console.log('jobs ok');
