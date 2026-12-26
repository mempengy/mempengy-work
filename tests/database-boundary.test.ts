import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { parse } from '@babel/parser';
import { rebuildIndexBarrel } from '../scripts/make-migration';

const root = join(import.meta.dirname, '..');
const engine = /sqlite/i;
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
  const adapter = /(^|\/)sqlite(?:[-.]|\/)/i.test(file);
  const sharedApi = file.startsWith('src/feature-api/') && !adapter;
  const { program } = parse(source, { sourceType: 'unambiguous', plugins: ['typescript', ...(/\.[jt]sx$/.test(file) ? ['jsx' as const] : [])] });

  function checkName(node: Node, parent: Node, field: string, allowed: boolean) {
    const name = node.name ?? (typeof node.value === 'string' ? node.value : '');
    if (!engine.test(name)) {
      return;
    }

    const location = `${file}:${node.loc.start.line}`;
    if (file.startsWith('src/') && !adapter && field === 'source' && name === 'node:sqlite') {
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

test('shared code declares SQLite identifiers only with an explicit marker', () => {
  const files = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: root, encoding: 'utf8' }).split('\0');
  const problems = files
    .filter((file) => /\.[cm]?[jt]sx?$/.test(file) && existsSync(join(root, file)))
    .flatMap((file) => {
      const source = readFileSync(join(root, file), 'utf8');

      return engine.test(source) || source.includes('\\u') ? violations(file, source) : [];
    });
  assert.deepEqual(problems, []);
});

test('the migration generator emits backend-neutral declarations for core and features', () => {
  for (const dir of ['src/main/persistence/migrations', 'contrib/worker/server/migrations']) {
    const generated = rebuildIndexBarrel(join(root, dir), dir.startsWith('src/'));
    assert.doesNotMatch(generated, engine);
    assert.deepEqual(violations(`${dir}/index.ts`, generated), []);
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
  const problems = violations('src/store.ts', source);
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
  assert.equal(violations('src/store.ts', source).length, 2);
  assert.deepEqual(violations('src/sqlite-adapter.ts', source), []);
  assert.ok(violations('src/feature-api/main.ts', "export { openSqlite } from './store'").length > 0);
  assert.equal(violations('src/store.ts', "import { DatabaseSync } from 'node:sqlite'").length, 1);
});
