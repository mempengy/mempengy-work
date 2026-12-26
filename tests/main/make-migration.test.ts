import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { makeMigration, slugifyMigrationName } from '../../scripts/make-migration';

test('slugifyMigrationName converts names to safe snake_case', () => {
  assert.equal(slugifyMigrationName('Add Priority Column!'), 'add_priority_column');
  assert.equal(slugifyMigrationName('  __foo--bar__  '), 'foo_bar');
  assert.throws(() => slugifyMigrationName('!!!'), /Invalid migration name/);
});

test('makeMigration creates numbered Django-style files and updates index.ts barrel', () => {
  const root = mkdtempSync(join(tmpdir(), 'make-mig-'));
  try {
    mkdirSync(join(root, 'contrib/demo/server'), { recursive: true });

    const first = makeMigration(root, 'demo', 'initial schema');
    assert.equal(first.name, '0001_initial_schema');
    assert.ok(existsSync(first.filePath));
    assert.ok(existsSync(first.indexPath));

    const second = makeMigration(root, 'demo', 'Add Tags Index');
    assert.equal(second.name, '0002_add_tags_index');

    const barrel = readFileSync(second.indexPath, 'utf8');
    assert.match(barrel, /import \* as m_0001_initial_schema from '\.\/0001_initial_schema';/);
    assert.match(barrel, /import \* as m_0002_add_tags_index from '\.\/0002_add_tags_index';/);
    assert.match(barrel, /'0001_initial_schema': \{ up: m_0001_initial_schema\.up\(dialect\) \}/);
    assert.match(barrel, /'0002_add_tags_index': \{ up: m_0002_add_tags_index\.up\(dialect\) \}/);

    const core = makeMigration(root, 'core', 'add audit log');
    assert.equal(core.name, '0001_add_audit_log');
    assert.ok(core.filePath.includes(join('src', 'main', 'persistence', 'migrations')));

    assert.throws(() => makeMigration(root, 'missing-feature', 'nope'), /Feature folder not found/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
