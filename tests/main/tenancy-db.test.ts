import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { sql } from 'kysely';
import { storageRegistry } from '@mempengy/core/storage';
import { APP_OWNERSHIP, openAppDatabase, type AppDb } from '@mempengy/core/domains';
import { currentOwnerId, runAsOwner, runUnscoped } from '@mempengy/core/ownership';

const thread = (id: string, title: string) => ({ id, title, model: 'm', created_at: 1, updated_at: 1 });

describe('database tenancy', () => {
  let db: AppDb;

  before(async () => {
    db = await openAppDatabase(await storageRegistry.openDatabase('sqlite::memory:'));
    await runAsOwner('alice', async () => {
      await db.insertInto('threads').values(thread('t-alice', 'Alice chat')).execute();
      await db.insertInto('items').values({ thread_id: 't-alice', kind: 'user', json: '{}', at: 1 }).execute();
      await db.insertInto('artifacts').values({ thread_id: 't-alice', title: 'Plan', markdown: 'secret', version: 1, updated_at: 1 }).execute();
    });
    await runAsOwner('bob', () => db.insertInto('threads').values(thread('t-bob', 'Bob chat')).execute());
  });

  after(() => db.destroy());

  const titles = (owner: string) =>
    runAsOwner(owner, async () => {
      const rows = await db.selectFrom('threads').select('title').orderBy('title').execute();

      return rows.map((row) => row.title);
    });

  it('classifies every core table as owned', () => {
    assert.deepEqual(APP_OWNERSHIP.unowned, []);
  });

  it('shows each user only their own rows', async () => {
    assert.deepEqual(await titles('alice'), ['Alice chat']);
    assert.deepEqual(await titles('bob'), ['Bob chat']);
    assert.deepEqual(await titles('carol'), []);
  });

  it('treats a request with no owner as the local user', async () => {
    assert.equal(currentOwnerId(), 'local');
    const visible = await db.selectFrom('threads').select('id').execute();
    assert.equal(visible.length, 0);
  });

  it('hides child rows through their parent, including by id and through joins', async () => {
    const items = await runAsOwner('bob', () => db.selectFrom('items').selectAll().where('thread_id', '=', 't-alice').execute());
    assert.equal(items.length, 0);
    const artifacts = await runAsOwner('bob', () => db.selectFrom('artifacts').selectAll().where('id', '>', 0).execute());
    assert.equal(artifacts.length, 0);
    const joined = await runAsOwner('bob', () =>
      db.selectFrom('threads as t').leftJoin('items as i', 'i.thread_id', 't.id').select(['t.id', 'i.id as item']).execute()
    );
    assert.deepEqual(joined, [{ id: 't-bob', item: null }]);
    const seen = await runAsOwner('alice', () => db.selectFrom('items').select('id').execute());
    assert.equal(seen.length, 1);
  });

  it('narrows subqueries and aliased tables too', async () => {
    const counts = await runAsOwner('bob', () =>
      db
        .selectFrom('threads as mine')
        .select((eb) => [
          eb.selectFrom('artifacts').select(eb.fn.countAll<number>().as('n')).as('artifacts'),
          eb.selectFrom('threads').select(eb.fn.countAll<number>().as('n')).as('threads')
        ])
        .execute()
    );
    assert.deepEqual(
      counts.map((row) => [Number(row.artifacts), Number(row.threads)]),
      counts.map(() => [0, counts.length])
    );
    const viaIn = await runAsOwner('bob', () => db.selectFrom('items').select('id').where('thread_id', 'in', db.selectFrom('threads').select('id')).execute());
    assert.deepEqual(viaIn, []);
  });

  it('cannot update or delete another user’s rows', async () => {
    const updated = await runAsOwner('bob', () => db.updateTable('threads').set({ title: 'hacked' }).where('id', '=', 't-alice').executeTakeFirst());
    assert.equal(Number(updated.numUpdatedRows), 0);
    const deleted = await runAsOwner('bob', () => db.deleteFrom('threads').where('id', '=', 't-alice').executeTakeFirst());
    assert.equal(Number(deleted.numDeletedRows), 0);
    const childDeleted = await runAsOwner('bob', () => db.deleteFrom('items').where('thread_id', '=', 't-alice').executeTakeFirst());
    assert.equal(Number(childDeleted.numDeletedRows), 0);
    assert.deepEqual(await titles('alice'), ['Alice chat']);
  });

  it('writes rows as the current user whatever owner the caller names', async () => {
    await runAsOwner('bob', () =>
      db
        .insertInto('threads')
        .values({ ...thread('t-bob-2', 'Claimed'), owner_id: 'alice' })
        .execute()
    );
    assert.deepEqual(await titles('alice'), ['Alice chat']);
    const bobTitles = await titles('bob');
    assert.ok(bobTitles.includes('Claimed'));
  });

  it('does not let an upsert overwrite a row another user owns', async () => {
    await runAsOwner('bob', () =>
      db
        .insertInto('threads')
        .values(thread('t-alice', 'Overwritten'))
        .onConflict((conflict) => conflict.column('id').doUpdateSet({ title: 'Overwritten' }))
        .execute()
    );
    assert.deepEqual(await titles('alice'), ['Alice chat']);
  });

  it('refuses an insert it cannot attribute', async () => {
    await assert.rejects(
      runAsOwner('bob', () =>
        db
          .insertInto('threads')
          .columns(['id', 'title', 'model', 'created_at', 'updated_at'])
          .expression(
            db
              .selectFrom('threads')
              .select([sql<string>`'x'`.as('a'), sql<string>`'x'`.as('b'), sql<string>`'x'`.as('c'), sql<number>`1`.as('d'), sql<number>`1`.as('e')])
          )
          .execute()
      ),
      /VALUES/
    );
  });

  it('lets deliberately unscoped code see everyone', async () => {
    const all = await runUnscoped(() => db.selectFrom('threads').select('id').execute());
    assert.ok(all.length >= 3);
  });
});

describe('blob tenancy', () => {
  it('lets only the owner read, stream, inspect or delete an object, in every namespace', async () => {
    const { scopeBlobsToOwner } = await import('@mempengy/core/owned-stores');
    const store = scopeBlobsToOwner(storageRegistry.createLazyBlobStore('memory:')).scope('attachments');
    const key = await runAsOwner('alice', () => store.put(new Uint8Array([1, 2, 3]), { contentType: 'text/plain', ownerId: 'bob' }));
    const record = await runAsOwner('alice', () => store.meta(key));
    assert.equal(record?.ownerId, 'alice', 'the caller cannot name another owner');
    assert.deepEqual(await runAsOwner('alice', () => store.get(key)), new Uint8Array([1, 2, 3]));
    assert.equal(await runAsOwner('bob', () => store.get(key)), null);
    assert.equal(await runAsOwner('bob', () => store.stream(key)), null);
    assert.equal(await runAsOwner('bob', () => store.meta(key)), null);
    await runAsOwner('bob', () => store.delete(key));
    assert.notEqual(await runAsOwner('alice', () => store.get(key)), null, 'bob could not delete it');
    await runAsOwner('alice', () => store.delete(key));
    assert.equal(await runAsOwner('alice', () => store.get(key)), null);
  });
});
