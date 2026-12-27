import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { sql } from 'kysely';
import { declaredTables, openOwnedFeatureDatabase } from '@mempengy/core/contrib-host/feature-ownership';
import type { FeatureMigrations } from '@mempengy/core/contrib-host/feature-database';
import { runAsOwner } from '@mempengy/core/ownership';
import { migrations as codeReview } from '@mempengy/features/code-review/server/migrations';
import { migrations as computer } from '@mempengy/features/computer/server/migrations';
import { migrations as huddle } from '@mempengy/features/huddle/server/migrations';
import { migrations as visuals } from '@mempengy/features/visuals/server/migrations';
import { migrations as worker } from '@mempengy/features/worker/server/migrations';
import { openFeatureDatabases } from '../support/db-fixture';

const FEATURES: Record<string, FeatureMigrations> = { 'code-review': codeReview, computer, huddle, visuals, worker };

test('every table of every feature belongs to a user, and none is shared', async () => {
  const open = openFeatureDatabases(mkdtempSync(join(tmpdir(), 'pengy-feature-tenancy-')));
  let count = 0;
  for (const [id, migrations] of Object.entries(FEATURES)) {
    const { owned, shared } = await declaredTables(migrations);
    assert.deepEqual(shared, [], `${id} has a shared table: say why in review, then list it here`);
    const db = await openOwnedFeatureDatabase(open, id, migrations);
    const tablesNow = await db.kysely.introspection.getTables();
    const columns = new Map(tablesNow.map((table) => [table.name, table.columns.map((column) => column.name)]));
    for (const table of owned) {
      count += 1;
      assert.ok(columns.get(table)?.includes('owner_id'), `${id}.${table} has no owner_id`);
      const query = db.kysely
        .selectFrom(table as never)
        .selectAll()
        .compile().sql;
      assert.match(query, /owner_id/, `${id}.${table} is not narrowed to the user`);
    }

    await db.close();
  }

  assert.ok(count >= 16, 'all the tables were looked at');
});

test('what one user saves in a feature, another user does not see, change or delete', async () => {
  const open = openFeatureDatabases(mkdtempSync(join(tmpdir(), 'pengy-feature-tenancy-')));
  const db = await openOwnedFeatureDatabase<Record<string, Record<string, unknown>>>(open, 'computer', computer);
  const access = (ownerId: string) => runAsOwner(ownerId, () => db.kysely.selectFrom('chat_access').selectAll().execute());
  await runAsOwner('hub:alice', () => db.kysely.insertInto('chat_access').values({ thread_id: 'chat-1', is_allowed: 1, apps: '[]' }).execute());
  const [aliceRows, bobRows, localRows] = await Promise.all([access('hub:alice'), access('hub:bob'), access('local')]);
  assert.equal(aliceRows.length, 1);
  assert.equal(bobRows.length, 0);
  assert.equal(localRows.length, 0);

  await runAsOwner('hub:bob', () => db.kysely.updateTable('chat_access').set({ is_allowed: 0 }).where('thread_id', '=', 'chat-1').execute());
  await runAsOwner('hub:bob', () => db.kysely.deleteFrom('chat_access').where('thread_id', '=', 'chat-1').execute());
  const [row] = await access('hub:alice');
  assert.equal(row.is_allowed, 1, 'bob changed and deleted nothing');

  // A row Bob writes for the same chat is his own and does not replace Alice's.
  await runAsOwner('hub:bob', () =>
    db.kysely
      .insertInto('chat_access')
      .values({ thread_id: 'chat-1', is_allowed: 0, apps: '[]' })
      .onConflict((conflict) => conflict.column('thread_id').doUpdateSet({ is_allowed: 0 }))
      .execute()
  );
  const [stillAlices] = await access('hub:alice');
  assert.equal(stillAlices.is_allowed, 1);
  await db.close();
});

test('a database made before tenancy keeps its rows, as the local user’s', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'pengy-feature-tenancy-'));
  const open = openFeatureDatabases(directory);
  const before = await open('computer', computer);
  await sql`INSERT INTO chat_access (thread_id, is_allowed, apps) VALUES ('old-chat', 1, '[]')`.execute(before.kysely as never);
  await before.close();

  for (let round = 0; round < 2; round += 1) {
    const db = await openOwnedFeatureDatabase<Record<string, Record<string, unknown>>>(open, 'computer', computer);
    const rowsOf = (ownerId: string) => runAsOwner(ownerId, () => db.kysely.selectFrom('chat_access').select('thread_id').execute());
    assert.deepEqual(await rowsOf('local'), [{ thread_id: 'old-chat' }], `round ${round}: the single-user server still sees it`);
    assert.deepEqual(await rowsOf('hub:alice'), []);
    await db.close();
  }
});
