import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { storageRegistry } from '@mempengy/core/storage';
import { openAppDatabase, type AppDb } from '@mempengy/core/domains';
import { fenced, LeaseHeldError, LeaseLostError, nodeIdIn, RunLeases, runWithLease } from '@mempengy/core/run-leases';

describe('run leases', () => {
  let db: AppDb;
  let clock = 1_000;
  const leasesFor = (holderId: string) => new RunLeases(db, { holderId, ttlMs: 100, now: () => clock });

  before(async () => {
    db = await openAppDatabase(await storageRegistry.openDatabase('sqlite::memory:'));
  });

  after(() => db.destroy());

  it('gives the first holder epoch 1, refuses a second while it is live, and raises the epoch at each taking', async () => {
    const one = leasesFor('one');
    const two = leasesFor('two');

    assert.equal(await one.acquire('chat-a'), 1);
    await assert.rejects(two.acquire('chat-a'), LeaseHeldError);
    assert.equal(await two.isHeldElsewhere('chat-a'), true);
    assert.equal(await one.isHeldElsewhere('chat-a'), false);

    clock += 200;
    assert.equal(await two.acquire('chat-a'), 2, 'taken after it expired');
    assert.equal(await one.renew({ threadId: 'chat-a', epoch: 1 }), false, 'the old holder learns it lost it');
  });

  it('lets a restarted process take back the lease its earlier self held, and anyone take one that was let go', async () => {
    const before = leasesFor('node-1');
    await before.acquire('chat-b');
    const restarted = leasesFor('node-1');
    assert.equal(await restarted.acquire('chat-b'), 2);

    await restarted.release({ threadId: 'chat-b', epoch: 2 });
    assert.equal(await leasesFor('other').acquire('chat-b'), 3);
  });

  it('refuses a write of a run whose lease was taken, and allows one after the run let go', async () => {
    const old = leasesFor('old');
    const epoch = await old.acquire('chat-c');
    const lease = { threadId: 'chat-c', epoch };
    const write = (tag: string) =>
      runWithLease(lease, () =>
        fenced(db, 'chat-c', async (tx) => {
          await tx
            .insertInto('threads')
            .values({ id: `t-${tag}`, title: tag, model: 'm', created_at: 1, updated_at: 1 })
            .execute();
        })
      );

    await write('fine');
    await old.release(lease);
    await write('late but still the same epoch');

    clock += 1000;
    await leasesFor('new').acquire('chat-c');
    await assert.rejects(write('stale'), LeaseLostError);
    const rows = await db.selectFrom('threads').select('title').execute();
    const titles = rows.map((row) => row.title);
    assert.ok(!titles.includes('stale'), 'the refused write left nothing behind');
    assert.ok(titles.includes('fine'));
  });

  it('does not fence what is not a run, or another chat', async () => {
    await fenced(db, 'chat-c', async () => undefined);
    await runWithLease({ threadId: 'chat-x', epoch: 99 }, () => fenced(db, 'chat-other', async () => undefined));
  });

  it('keeps the lease renewed while held, and reports it lost when someone else takes it', async () => {
    const holder = new RunLeases(db, { holderId: 'hold', ttlMs: 60 });
    let lost = 0;
    const held = await holder.hold('chat-d', () => void lost++);
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.equal(lost, 0, 'renewed past its own expiry');
    const rival = new RunLeases(db, { holderId: 'rival', ttlMs: 60 });
    assert.equal(await rival.isHeldElsewhere('chat-d'), true);

    // Another process takes it by force (as after a long pause on this one).
    await db
      .updateTable('run_leases')
      .set({ holder_id: 'rival', epoch: held.epoch + 1 })
      .where('thread_id', '=', 'chat-d')
      .execute();
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.equal(lost, 1);
    await held.release();
  });

  it('keeps a node name across restarts', () => {
    const path = join(mkdtempSync(join(tmpdir(), 'node-')), 'config', 'node-id');
    const first = nodeIdIn(path);

    assert.equal(nodeIdIn(path), first);
    writeFileSync(path, 'fixed-name');
    assert.equal(nodeIdIn(path), 'fixed-name');
  });
});
