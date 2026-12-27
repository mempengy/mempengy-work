// Row-level security on PostgreSQL. Needs a disposable database that a role without BYPASSRLS owns (PENGY_TEST_POSTGRES), and for the
// last test a superuser's URL for the same server (PENGY_TEST_POSTGRES_SUPER).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Kysely, sql } from 'kysely';
import { APP_OWNERSHIP, openAppDatabase, type AppDb } from '@mempengy/core/domains';
import { runAsOwner, runUnscoped } from '@mempengy/core/ownership';
import { storageRegistry } from '@mempengy/core/storage';
import type { DatabaseBackend } from '@mempengy/core/storage/contracts/rdbms';

interface ProbeDatabase {
  threads: { id: string; owner_id: string; title: string; model: string; mode: string; created_at: number; updated_at: number };
  items: { thread_id: string; kind: string; json: string; at: number };
  notes: { id: string; owner_id: string; body: string };
}
type Plain = Kysely<ProbeDatabase>;

const column = <Row, Key extends keyof Row>(rows: Row[], key: Key): Row[Key][] => rows.map((row) => row[key]);

const postgres = process.env.PENGY_TEST_POSTGRES;
const superuser = process.env.PENGY_TEST_POSTGRES_SUPER;

async function fresh(url: string): Promise<{ backend: DatabaseBackend; appDb: AppDb; plain: Plain }> {
  await storageRegistry.clearDatabase(url);
  const backend = await storageRegistry.openDatabase(url);
  const appDb = await openAppDatabase(backend);
  // No query rule at all: whatever is kept apart here is kept apart by the database.
  const plain = new Kysely<ProbeDatabase>({ dialect: backend.dialect });

  return { backend, appDb, plain };
}

const insertThread = (plain: Plain, id: string, ownerId: string) =>
  plain.insertInto('threads').values({ id, owner_id: ownerId, title: id, model: 'm', mode: 'work', created_at: 1, updated_at: 1 }).execute();

const idsOf = async (plain: Plain) => {
  const rows = await plain.selectFrom('threads').select('id').orderBy('id').execute();

  return column(rows, 'id');
};

const titleOf = async (plain: Plain, id: string) => {
  const row = await runUnscoped(() => plain.selectFrom('threads').select('title').where('id', '=', id).executeTakeFirstOrThrow());

  return row.title;
};

test('the database shows a user only their own rows, with no query rule in front of it', { skip: !postgres }, async () => {
  const { appDb, plain } = await fresh(postgres!);
  try {
    assert.equal(appDb.rowSecurity?.bypasses, false);
    assert.ok((appDb.rowSecurity?.tables ?? 0) >= Object.keys(APP_OWNERSHIP.map).length);

    await runAsOwner('ada', () => insertThread(plain, 'ada-1', 'ada'));
    await runAsOwner('bob', () => insertThread(plain, 'bob-1', 'bob'));

    assert.deepEqual(await runAsOwner('ada', () => idsOf(plain)), ['ada-1']);
    assert.deepEqual(await runAsOwner('bob', () => idsOf(plain)), ['bob-1']);
    // A connection told nothing is the local user, who owns neither.
    assert.deepEqual(await idsOf(plain), []);
    assert.deepEqual(await runUnscoped(() => idsOf(plain)), ['ada-1', 'bob-1']);
  } finally {
    await plain.destroy();
    await appDb.destroy();
  }
});

test("a user cannot change, delete or hand over another user's rows", { skip: !postgres }, async () => {
  const { appDb, plain } = await fresh(postgres!);
  try {
    await runAsOwner('ada', () => insertThread(plain, 'ada-1', 'ada'));

    const changed = await runAsOwner('bob', () => plain.updateTable('threads').set({ title: 'mine now' }).where('id', '=', 'ada-1').executeTakeFirst());
    assert.equal(Number(changed.numUpdatedRows), 0);
    const removed = await runAsOwner('bob', () => plain.deleteFrom('threads').where('id', '=', 'ada-1').executeTakeFirst());
    assert.equal(Number(removed.numDeletedRows), 0);
    // Writing a row as someone else is refused outright, not silently skipped.
    await assert.rejects(
      runAsOwner('bob', () => insertThread(plain, 'forged', 'ada')),
      /row-level security/
    );
    // So is moving a row of one's own to another user.
    await runAsOwner('bob', () => insertThread(plain, 'bob-1', 'bob'));
    await assert.rejects(
      runAsOwner('bob', () => plain.updateTable('threads').set({ owner_id: 'ada' }).where('id', '=', 'bob-1').execute()),
      /row-level security/
    );

    assert.deepEqual(await runUnscoped(() => idsOf(plain)), ['ada-1', 'bob-1']);
    assert.equal(await titleOf(plain, 'ada-1'), 'ada-1');
  } finally {
    await plain.destroy();
    await appDb.destroy();
  }
});

test('rows that belong to a user through their parent are kept apart too', { skip: !postgres }, async () => {
  const { appDb, plain } = await fresh(postgres!);
  try {
    await runAsOwner('ada', () => insertThread(plain, 'ada-1', 'ada'));
    await runAsOwner('bob', () => insertThread(plain, 'bob-1', 'bob'));
    const item = (threadId: string) => plain.insertInto('items').values({ thread_id: threadId, kind: 'user', json: '{}', at: 1 }).execute();
    await runAsOwner('ada', () => item('ada-1'));
    // Bob cannot add a row to Ada's thread, and cannot see the one she added.
    await assert.rejects(
      runAsOwner('bob', () => item('ada-1')),
      /row-level security/
    );
    await runAsOwner('bob', () => item('bob-1'));

    const countFor = async (ownerId: string) => {
      const rows = await runAsOwner(ownerId, () => plain.selectFrom('items').select('thread_id').execute());

      return column(rows, 'thread_id');
    };

    assert.deepEqual(await countFor('ada'), ['ada-1']);
    assert.deepEqual(await countFor('bob'), ['bob-1']);
  } finally {
    await plain.destroy();
    await appDb.destroy();
  }
});

test('a transaction keeps the user it began as, and the next one starts clean', { skip: !postgres }, async () => {
  const { appDb, plain } = await fresh(postgres!);
  try {
    await runAsOwner('ada', () => insertThread(plain, 'ada-1', 'ada'));
    await runAsOwner('bob', () => insertThread(plain, 'bob-1', 'bob'));

    const inside = await runAsOwner('ada', () =>
      plain.transaction().execute(async (transaction) => {
        await transaction.updateTable('threads').set({ title: 'edited' }).execute();

        const rows = await transaction.selectFrom('threads').select('id').execute();

        return column(rows, 'id');
      })
    );
    assert.deepEqual(inside, ['ada-1']);
    assert.equal(await titleOf(plain, 'bob-1'), 'bob-1');

    // Many requests at once, each its own user, never see one another's rows.
    const outcomes = await Promise.all(
      Array.from({ length: 40 }, (_, i) => {
        const ownerId = i % 2 ? 'ada' : 'bob';

        return runAsOwner(ownerId, async () => ({ ownerId, ids: await idsOf(plain) }));
      })
    );
    for (const { ownerId, ids } of outcomes) {
      assert.deepEqual(ids, [`${ownerId}-1`]);
    }
  } finally {
    await plain.destroy();
    await appDb.destroy();
  }
});

test('a migration that runs after row security is on can still reach every row', { skip: !postgres }, async () => {
  const { backend, appDb, plain } = await fresh(postgres!);
  try {
    await runAsOwner('ada', () => insertThread(plain, 'ada-1', 'ada'));
    await appDb.destroy();
    // A second start: the policies are already there, and the migrator must not be narrowed by them.
    const again = await openAppDatabase(backend);
    try {
      assert.equal(again.rowSecurity?.bypasses, false);
      assert.deepEqual(await runUnscoped(() => idsOf(plain)), ['ada-1']);
    } finally {
      await again.destroy();
    }
  } finally {
    await plain.destroy();
  }
});

test("a feature's tables are kept apart by the database as well", { skip: !postgres }, async () => {
  const { backend, appDb, plain } = await fresh(postgres!);
  try {
    const feature = await (
      backend as unknown as {
        openFeature: (
          id: string,
          migrations: Record<string, never>
        ) => Promise<{ kysely: Plain; enforceRowSecurity?: (rules: Record<string, unknown>) => Promise<unknown> }>;
      }
    ).openFeature('rls-probe', {});
    try {
      await sql`CREATE TABLE notes (id text PRIMARY KEY, owner_id text NOT NULL DEFAULT 'local', body text)`.execute(feature.kysely);
      await feature.enforceRowSecurity!({ notes: { kind: 'owner', column: 'owner_id' } });
      const note = (id: string, ownerId: string) => feature.kysely.insertInto('notes').values({ id, owner_id: ownerId, body: id }).execute();
      await runAsOwner('ada', () => note('a', 'ada'));
      await runAsOwner('bob', () => note('b', 'bob'));
      await assert.rejects(
        runAsOwner('bob', () => note('c', 'ada')),
        /row-level security/
      );
      const seen = async (ownerId: string) => {
        const rows = await runAsOwner(ownerId, () => feature.kysely.selectFrom('notes').select('id').execute());

        return column(rows, 'id');
      };

      assert.deepEqual(await seen('ada'), ['a']);
      assert.deepEqual(await seen('bob'), ['b']);
    } finally {
      await feature.kysely.destroy();
    }
  } finally {
    await plain.destroy();
    await appDb.destroy();
  }
});

test('a connection that skips row security is reported, because the rules then protect nothing', { skip: !superuser }, async () => {
  const { appDb, plain } = await fresh(superuser!);
  try {
    assert.equal(appDb.rowSecurity?.bypasses, true);
    await runAsOwner('ada', () => insertThread(plain, 'ada-1', 'ada'));
    // The report is the warning: this role sees everything, whoever it says is asking.
    assert.deepEqual(await runAsOwner('bob', () => idsOf(plain)), ['ada-1']);
  } finally {
    await plain.destroy();
    await appDb.destroy();
  }
});
