// A transaction started inside another joins it, on the one connection, and undoes only its own changes when it fails.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runAsOwner, runUnscoped } from '@mempengy/core/ownership';
import { afterCommit } from '@mempengy/core/storage/transactions';
import type { AppDb } from '@mempengy/core/domains';
import { openControlDatabase } from '../support/control-database';

const chat = (id: string) => ({ id, title: 'T', model: 'm', mode: 'work' as const, created_at: 1, updated_at: 1 });

const countOf = (rows: Promise<unknown[]>) => rows.then(({ length }) => length);

const chatIds = async (appDb: AppDb) => {
  const rows = await appDb.selectFrom('threads').select('id').orderBy('id').execute();

  return rows.map((row) => row.id);
};

const asAlice = (work: () => Promise<void>) => () => runAsOwner('alice', work);

test(
  'queries and transactions made inside are part of the outer one, and nothing waits for the connection it holds',
  asAlice(async () => {
    const { appDb } = await openControlDatabase('joining');
    await assert.rejects(
      appDb.runJoined!(async () => {
        await appDb.insertInto('threads').values(chat('one')).execute();
        await appDb.transaction().execute(async (tx) => {
          await tx.insertInto('threads').values(chat('two')).execute();
          // A query on the handle itself, not on `tx`, while a transaction is under way.
          await appDb.insertInto('threads').values(chat('three')).execute();
          await appDb.transaction().execute((nested) => nested.insertInto('threads').values(chat('four')).execute());
        });
        assert.deepEqual(await chatIds(appDb), ['four', 'one', 'three', 'two']);
        throw new Error('undo');
      }),
      /undo/
    );
    assert.deepEqual(await chatIds(appDb), []);
  })
);

test(
  'a failed inner transaction undoes its own changes only, and the outer one can go on',
  asAlice(async () => {
    const { appDb } = await openControlDatabase('joining');
    await appDb.runJoined!(async () => {
      await appDb.insertInto('threads').values(chat('kept')).execute();
      await assert.rejects(
        appDb.transaction().execute(async (tx) => {
          await tx.insertInto('threads').values(chat('undone')).execute();
          await tx.insertInto('threads').values(chat('kept')).execute();
        })
      );
      await appDb.insertInto('threads').values(chat('also-kept')).execute();
    });
    assert.deepEqual(await chatIds(appDb), ['also-kept', 'kept']);
  })
);

test(
  'what waits for the commit runs after it, and not at all when it is rolled back',
  asAlice(async () => {
    const { appDb } = await openControlDatabase('joining');
    const heard: string[] = [];
    await appDb.runJoined!(async () => {
      afterCommit(() => heard.push('committed'));
      assert.deepEqual(heard, []);
    });
    await assert.rejects(
      appDb.runJoined!(async () => {
        afterCommit(() => heard.push('never'));
        throw new Error('undo');
      })
    );
    afterCommit(() => heard.push('now'));
    assert.deepEqual(heard, ['committed', 'now']);
  })
);

test(
  'work outside waits its turn and does not see what is not committed',
  asAlice(async () => {
    const { appDb } = await openControlDatabase('joining');
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let isInside!: () => void;
    const entered = new Promise<void>((resolve) => {
      isInside = resolve;
    });
    const outer = appDb.runJoined!(async () => {
      await appDb.insertInto('threads').values(chat('inside')).execute();
      isInside();
      await gate;
    });
    await entered;
    const outside = appDb.transaction().execute((tx) => tx.insertInto('threads').values(chat('outside')).execute());
    release();
    await Promise.all([outer, outside]);
    assert.deepEqual(await chatIds(appDb), ['inside', 'outside']);
  })
);

test(
  'a query inside asks as whoever makes it, not as whoever began the transaction',
  asAlice(async () => {
    const { appDb } = await openControlDatabase('joining');
    await appDb.insertInto('threads').values(chat('hers')).execute();
    await runAsOwner('bob', () =>
      appDb.runJoined!(async () => {
        assert.deepEqual(await chatIds(appDb), []);
        assert.deepEqual(await runUnscoped(() => chatIds(appDb)), ['hers']);
        assert.deepEqual(await runAsOwner('alice', () => chatIds(appDb)), ['hers']);
        assert.deepEqual(await chatIds(appDb), []);
        // What the database was told inside a transaction of its own that failed is forgotten with it.
        await assert.rejects(
          appDb.transaction().execute(async (tx) => {
            await runUnscoped(() => tx.selectFrom('threads').select('id').execute());
            throw new Error('undo');
          })
        );
        assert.deepEqual(await runUnscoped(() => chatIds(appDb)), ['hers']);
      })
    );
  })
);

test('a feature database of the same PostgreSQL joins too, in its own schema', { skip: !process.env.PENGY_TEST_POSTGRES }, async () => {
  const { appDb, backend } = await openControlDatabase('joining');
  const probe = await backend.openFeature<{ notes: { id: string } }>('join-probe', {
    '0001': { up: (migration) => migration.createTable('notes', { columns: { id: { type: 'string', length: 64, primaryKey: true } } }) }
  });
  try {
    await runAsOwner('alice', async () => {
      await assert.rejects(
        appDb.runJoined!(async () => {
          await probe.kysely.insertInto('notes').values({ id: 'n' }).execute();
          await appDb.insertInto('threads').values(chat('with-note')).execute();
          await probe.transaction((tx) => tx.insertInto('notes').values({ id: 'm' }).execute());
          assert.equal(await countOf(probe.kysely.selectFrom('notes').selectAll().execute()), 2);
          assert.deepEqual(await chatIds(appDb), ['with-note']);
          throw new Error('undo');
        }),
        /undo/
      );
      assert.equal(await countOf(probe.kysely.selectFrom('notes').selectAll().execute()), 0);
      assert.deepEqual(await chatIds(appDb), []);
    });
  } finally {
    await probe.close();
  }
});
