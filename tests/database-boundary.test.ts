import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { parse } from '@babel/parser';
import { isFacadeFile, storageSource } from './support/repo-paths';
import { discoverSchemaTargets, rebuildIndexBarrel, targetPaths } from '../tools/scripts/make-migration';

const root = join(import.meta.dirname, '..');
const engine = /sqlite/i;
/** Product code: the packages and apps; not the scripts and tests that sit beside them. */
const isProductFile = (file: string): boolean => file.startsWith('packages/') || file.startsWith('apps/');
const providersFolder = `${storageSource}/providers/`;
const marker = /^\s*\*?\s*SQLite-specific:\s*\S/i;

type Node = {
  type: string;
  name?: string;
  value?: unknown;
  loc: { start: { line: number }; end: { line: number } };
  leadingComments?: { value: string; loc: Node['loc'] }[];
  [key: string]: unknown;
};

function isNode(value: unknown): value is Node {
  return typeof value === 'object' && value !== null && 'type' in value && 'loc' in value;
}

function marked(node: Node): boolean {
  return node.leadingComments?.some((comment) => marker.test(comment.value) && node.loc.start.line - comment.loc.end.line <= 1) ?? false;
}

// A direct import references an existing declaration. A local alias introduces a new name.
function declaresName(node: Node, parent: Node, field: string): boolean {
  if (node.type === 'StringLiteral') {
    return field === 'key' || field === 'exported';
  }

  if (parent.type === 'ImportSpecifier') {
    return field === 'local' && node.name !== (parent.imported as Node).name;
  }

  if (parent.type === 'ExportSpecifier') {
    return field === 'exported';
  }

  if (parent.type === 'ArrayPattern' || parent.type === 'RestElement' || parent.type === 'AssignmentPattern') {
    return field !== 'right';
  }

  return ['id', 'key', 'params', 'parameters', 'param', 'parameter', 'local', 'exported'].includes(field);
}

function violations(file: string, source: string): string[] {
  const problems: string[] = [];
  const adapter = file.startsWith(`${providersFolder}rdbms/sqlite/`) || /(^|\/)sqlite(?:[-.]|\/)/i.test(file);
  const sharedApi = isFacadeFile(file) && !adapter;
  const { program } = parse(source, { sourceType: 'unambiguous', plugins: ['typescript', ...(/\.[jt]sx$/.test(file) ? ['jsx' as const] : [])] });

  function checkName(node: Node, parent: Node, field: string, allowed: boolean) {
    const name = node.name ?? (typeof node.value === 'string' ? node.value : '');
    if (!engine.test(name)) {
      return;
    }

    const location = `${file}:${node.loc.start.line}`;
    if (isProductFile(file) && !adapter && field === 'source' && name === 'node:sqlite') {
      problems.push(`${location} import the driver only inside its adapter`);
    } else if (sharedApi && ['source', 'imported', 'local', 'exported'].includes(field)) {
      problems.push(`${location} ${name} belongs in a backend-specific feature API`);
    } else if (!allowed && declaresName(node, parent, field)) {
      problems.push(`${location} ${name} needs an attached SQLite-specific: comment`);
    }
  }

  function visit(node: Node, parent?: Node, field = '', inherited = false) {
    const allowed = adapter || inherited || marked(node);
    if (parent) {
      checkName(node, parent, field, allowed);
    }

    // Carry a declaration's comment through its wrapper and bindings, never into its body.
    for (const [key, value] of Object.entries(node)) {
      const carry =
        allowed && ['declaration', 'declarations', 'specifiers', 'id', 'properties', 'elements', 'key', 'value', 'left', 'local', 'exported'].includes(key);
      for (const child of Array.isArray(value) ? value : [value]) {
        if (isNode(child)) {
          // Destructuring binds the value. An object literal only references it.
          const binding = node.type === 'ObjectProperty' && parent?.type === 'ObjectPattern' && key === 'value';
          if (binding && !node.shorthand) {
            checkName(child, node, 'id', carry || marked(child));
          }

          visit(child, node, key, carry);
        }
      }
    }
  }

  visit(program as unknown as Node);

  return problems;
}

function repoCodeFiles(): string[] {
  return (
    execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: root, encoding: 'utf8' })
      .split('\0')
      // Build output (`dist/`, `out/`) is not source, even where it is not ignored by git.
      .filter((file) => /\.[cm]?[jt]sx?$/.test(file) && !/(^|\/)(dist|out)\//.test(file) && existsSync(join(root, file)))
  );
}

test('shared code declares SQLite identifiers only with an explicit marker', () => {
  const problems = repoCodeFiles().flatMap((file) => {
    const source = readFileSync(join(root, file), 'utf8');

    return engine.test(source) || source.includes('\\u') ? violations(file, source) : [];
  });
  assert.deepEqual(problems, []);
});

test('RDBMS drivers (node:sqlite, pg, mysql2) are only imported inside their own provider folder', () => {
  const driverRules: Array<{ driver: RegExp; allowedDir: string }> = [
    { driver: /['"]node:sqlite['"]/, allowedDir: `${providersFolder}rdbms/sqlite/` },
    { driver: /['"]pg['"]/, allowedDir: `${providersFolder}rdbms/postgres/` },
    { driver: /['"]mysql2['"]/, allowedDir: `${providersFolder}rdbms/mysql/` }
  ];

  const problems: string[] = [];
  for (const file of repoCodeFiles()) {
    if (!isProductFile(file)) {
      continue;
    }

    const source = readFileSync(join(root, file), 'utf8');
    for (const { driver, allowedDir } of driverRules) {
      if (!file.startsWith(allowedDir) && driver.test(source)) {
        problems.push(`${file} imports driver matching ${driver} outside ${allowedDir}`);
      }
    }
  }

  assert.deepEqual(problems, []);
});

test('concrete storage providers are only imported inside the storage providers folder (and tests/support/db-fixture.ts)', () => {
  const problems: string[] = [];
  for (const file of repoCodeFiles()) {
    if (file.startsWith(providersFolder) || file === `${storageSource}/registry.ts` || file === 'tests/support/db-fixture.ts') {
      continue;
    }

    const source = readFileSync(join(root, file), 'utf8');
    if (/(?:from|import\()\s*['"][^'"]*storage\/providers\//.test(source) || /\bnew\s+(?:LocalBlobStore|MemoryBlobStore)\b/.test(source)) {
      problems.push(`${file} references concrete storage provider outside ${providersFolder}`);
    }
  }

  assert.deepEqual(problems, []);
});

test('storage providers contain zero domain table or feature-specific column names', () => {
  const domainNames =
    /\b(artifacts_fts|thread_titles|items_fts|artifacts|artifact_versions|doc_blocks|lg_checkpoints|token_usage|huddles|huddle_inbox|review_sessions|file_path|recipient)\b/;
  const problems: string[] = [];
  for (const file of repoCodeFiles()) {
    if (!file.startsWith(providersFolder)) {
      continue;
    }

    const stripped = readFileSync(join(root, file), 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*/g, '');
    const match = domainNames.exec(stripped);
    if (match) {
      problems.push(`${file} references domain identifier "${match[1]}"`);
    }
  }

  assert.deepEqual(problems, []);
});

test('all domain and contrib migration files are 100% DB-agnostic', () => {
  const problems: string[] = [];
  for (const file of repoCodeFiles()) {
    if (!/^(?:packages\/core\/src\/domains\/[^/]+|packages\/features\/src\/[^/]+\/server)\/migrations\/\d{4}_.+\.ts$/.test(file)) {
      continue;
    }

    const source = readFileSync(join(root, file), 'utf8');
    if (/\bsql\.raw\b|\bSqlDialect\b|storage\/providers\//.test(source)) {
      problems.push(`${file} contains dialect-specific migration code`);
    }
  }

  assert.deepEqual(problems, []);
});

test('the migration generator emits backend-neutral declarations for all domains and features', () => {
  const targets = discoverSchemaTargets(root);
  assert.ok(targets.length >= 10, `expected core domains + feature schemas, got ${targets.length}`);
  for (const target of targets) {
    const { migrationsDir, importPath } = targetPaths(root, target);
    const generated = rebuildIndexBarrel(migrationsDir, importPath);
    assert.doesNotMatch(generated, engine);
    assert.deepEqual(violations(`${target}/migrations/index.ts`, generated), []);
  }
});

test('the boundary checks bindings and methods without treating references as declarations', () => {
  const source = `
    import { SqliteSaver, db as SQLITE_DB } from './store';
    const { open: openSqlite } = store;
    class Store { readSqlite() {} }
    function read(sQlItEHandle: unknown) {}
    export { read as readSQLite };
    const note = 'SQLite';
    const options = { saver: SqliteSaver };
    new SqliteSaver();
  `;
  const problems = violations('packages/core/src/store.ts', source);
  assert.deepEqual(
    problems.map((problem) => problem.split(' ')[1]),
    ['SQLITE_DB', 'openSqlite', 'readSqlite', 'sQlItEHandle', 'readSQLite']
  );
});

test('a marker covers only its declaration and a dedicated adapter can name its driver', () => {
  const source = `
    /** SQLite-specific: local connection. */
    export function openSqlite() { const sqliteLeak = 1; }
    const sqliteOther = 2;
  `;
  assert.equal(violations('packages/core/src/store.ts', source).length, 2);
  assert.deepEqual(violations('packages/core/src/sqlite-adapter.ts', source), []);
  assert.ok(violations('packages/feature-api/src/main.ts', "export { openSqlite } from './store'").length > 0);
  assert.equal(violations('packages/core/src/store.ts', "import { DatabaseSync } from 'node:sqlite'").length, 1);
});
