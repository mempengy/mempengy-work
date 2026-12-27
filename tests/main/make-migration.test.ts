import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { diffSchemas, inferMigrationName, makeMigrationForTarget, slugifyMigrationName } from '../../tools/scripts/make-migration';
import { col, defineSchema } from '@mempengy/core/storage';

test('slugifyMigrationName converts names to safe snake_case', () => {
  assert.equal(slugifyMigrationName('Add Priority Column!'), 'add_priority_column');
  assert.equal(slugifyMigrationName('  __foo--bar__  '), 'foo_bar');
  assert.throws(() => slugifyMigrationName('!!!'), /Invalid migration name/);
});

test('diffSchemas detects new tables, added/dropped columns, and indexes with Django-style names', () => {
  const empty = defineSchema({});
  const v1 = defineSchema({
    notes: {
      columns: {
        id: col.autoId(),
        body: col.text({ notNull: true }),
        created_at: col.bigint({ notNull: true })
      }
    }
  });

  const ops1 = diffSchemas(empty, v1);
  assert.equal(ops1.length, 1);
  assert.equal(ops1[0].kind, 'createTable');
  assert.equal(inferMigrationName(empty, ops1), 'initial');

  const v2 = defineSchema({
    notes: {
      columns: {
        id: col.autoId(),
        body: col.text({ notNull: true }),
        priority: col.integer({ notNull: true, default: 0 }),
        created_at: col.bigint({ notNull: true })
      },
      indexes: [{ name: 'notes_priority', columns: ['priority'] }]
    }
  });

  const ops2 = diffSchemas(v1, v2);
  assert.deepEqual(
    ops2.map((op) => op.kind),
    ['addColumn', 'createIndex']
  );
  assert.equal(inferMigrationName(v1, ops2), 'add_priority_to_notes');
});

test('makeMigrationForTarget diffs schema.ts against _snapshot.json and generates numbered Kysely files', async () => {
  const root = mkdtempSync(join(tmpdir(), 'make-mig-'));
  try {
    const serverDir = join(root, 'packages/features/src/demo/server');
    mkdirSync(serverDir, { recursive: true });
    const schemaFile = join(serverDir, 'schema.ts');

    writeFileSync(
      schemaFile,
      `export const schema = {
        tables: {
          demo_items: {
            columns: {
              id: { type: 'autoId', primaryKey: true },
              title: { type: 'text', notNull: true },
              created_at: { type: 'bigint', notNull: true }
            }
          }
        }
      };\n`,
      'utf8'
    );

    const first = await makeMigrationForTarget(root, 'demo');
    assert.equal(first.changed, true);
    assert.equal(first.name, '0001_initial');
    assert.ok(existsSync(first.filePath!));
    assert.ok(existsSync(first.indexPath!));

    const firstSource = readFileSync(first.filePath!, 'utf8');
    assert.match(firstSource, /migration\.createTable\("demo_items"/);
    assert.match(firstSource, /"type": "autoId"/);

    // Running again with no schema changes is a no-op.
    const noop = await makeMigrationForTarget(root, 'demo');
    assert.equal(noop.changed, false);

    // Modify schema.ts to add a column → generates 0002_add_tags_to_demo_items.ts.
    writeFileSync(
      schemaFile,
      `export const schema = {
        tables: {
          demo_items: {
            columns: {
              id: { type: 'autoId', primaryKey: true },
              title: { type: 'text', notNull: true },
              tags: { type: 'text', notNull: true, default: '[]' },
              created_at: { type: 'bigint', notNull: true }
            }
          }
        }
      };\n`,
      'utf8'
    );

    const check = await makeMigrationForTarget(root, 'demo', { checkOnly: true });
    assert.equal(check.changed, true);
    assert.equal(check.name, '0002_add_tags_to_demo_items');
    assert.ok(!existsSync(check.filePath!), 'checkOnly must not write files');

    const second = await makeMigrationForTarget(root, 'demo');
    assert.equal(second.changed, true);
    assert.equal(second.name, '0002_add_tags_to_demo_items');
    assert.ok(existsSync(second.filePath!));
    const secondSource = readFileSync(second.filePath!, 'utf8');
    assert.match(secondSource, /migration\.addColumn\("demo_items", "tags"/);

    const barrel = readFileSync(second.indexPath!, 'utf8');
    assert.match(barrel, /0001_initial/);
    assert.match(barrel, /0002_add_tags_to_demo_items/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
