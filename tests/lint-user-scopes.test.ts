// The lint rules of tools/lint/user-scopes.js, run as `npm run lint` runs them: this repository's settings, on files written for the test.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { after, before, describe, it } from 'node:test';

const repository = resolve(import.meta.dirname, '..');

const BAD_FILES: Record<string, string> = {
  'packages/features/src/bad/imports.ts': `
import { LOCAL_OWNER_ID } from '@mempengy/core/ownership';
export { setMissingOwnerPolicy } from '../../../core/src/ownership';
export const load = () => import('@mempengy/core/ownership');
export const owner = LOCAL_OWNER_ID;
`,
  'packages/features/src/bad/names.ts': `
declare const scopes: { currentOwnerId(): string; runAsOwner(): void; runUnscoped(): void };
export const who = () => [scopes.currentOwnerId(), scopes.runAsOwner(), scopes.runUnscoped()];
`,
  'packages/features/src/bad/state.ts': `
let count = 0;
export let shared: string | undefined;
const byChat = new Map<string, Set<string>>();
const seen = new WeakMap<object, number>();
const queue: string[] = [];
const totals: Record<string, number> = {};
const flags = { isOn: false };
export function use(key: string, thing: object) {
  count += 1;
  byChat.get(key)?.add(key);
  seen.set(thing, count);
  queue.push(key);
  totals[key] = 1;
  Object.assign(flags, { isOn: true });
}
`,
  'packages/core/src/bad.ts': `
const byOwner = new Set<string>();
export const remember = (ownerId: string) => byOwner.add(ownerId);
`,
  'apps/server/src/bad.ts': `
const last: { ownerId?: string } = {};
export const remember = (ownerId: string) => {
  last.ownerId = ownerId;
};
`
};

const GOOD_FILES: Record<string, string> = {
  'packages/features/src/good/state.ts': `
import { AsyncLocalStorage } from 'node:async_hooks';
import { featureOwnership } from './ownership';
const WORDS = new Set(['a', 'b']);
const LIMITS: Record<string, number> = { a: 1 };
const table = new Map<string, number>();
for (const word of WORDS) {
  table.set(word, 1);
}
const scope = new AsyncLocalStorage<string>();
export function use(key: string) {
  const local = new Map<string, number>();
  local.set(key, LIMITS[key] ?? 0);
  const queue: string[] = [];
  queue.push(key);
  return scope.run(key, () => WORDS.has(key) && table.get(key) && featureOwnership);
}
export function makeStore() {
  const notes: string[] = [];
  return { add: (note: string) => notes.push(note) };
}
`,
  'packages/features/src/good/window/panel.ts': `
let isOpen = false;
export const toggle = () => {
  isOpen = !isOpen;
};
`,
  'packages/core/src/good.ts': `
import { runAsOwner } from './ownership';
// oxlint-disable-next-line user-scopes/no-module-state -- the program's own, set once
let hub: string | undefined;
export const setHub = (next: string) => runAsOwner(next, () => (hub = next));
`
};

interface Diagnostic {
  code: string;
  filename: string;
  labels: { span: { line: number } }[];
}

describe('the lint rules that keep users apart', () => {
  const folder = mkdtempSync(join(tmpdir(), 'pengy-lint-'));
  let found: Diagnostic[];

  before(() => {
    cpSync(join(repository, '.oxlintrc.json'), join(folder, '.oxlintrc.json'));
    cpSync(join(repository, 'tools', 'lint'), join(folder, 'tools', 'lint'), { recursive: true });
    symlinkSync(join(repository, 'node_modules'), join(folder, 'node_modules'));
    for (const [path, text] of Object.entries({ ...BAD_FILES, ...GOOD_FILES })) {
      mkdirSync(dirname(join(folder, path)), { recursive: true });
      writeFileSync(join(folder, path), text);
    }

    const run = spawnSync(join(folder, 'node_modules', '.bin', 'oxlint'), ['--format=json', 'packages', 'apps'], { cwd: folder, encoding: 'utf8' });
    const report = JSON.parse(run.stdout) as { diagnostics: Diagnostic[] };
    found = report.diagnostics.filter((diagnostic) => diagnostic.code.startsWith('user-scopes'));
  });

  after(() => rmSync(folder, { recursive: true, force: true }));

  const linesOf = (file: string, rule: string) =>
    found
      .filter((diagnostic) => diagnostic.filename.endsWith(file) && diagnostic.code.includes(rule))
      .map((diagnostic) => diagnostic.labels[0].span.line)
      .sort((first, second) => first - second);

  it('refuses a feature that imports ownership or asks who the user is', () => {
    assert.deepEqual(linesOf('features/src/bad/imports.ts', 'no-ownership'), [2, 3, 4]);
    assert.deepEqual([...new Set(linesOf('features/src/bad/names.ts', 'no-ownership'))], [2, 3]);
  });

  it('refuses state that a module keeps and changes, in features, the core and the server', () => {
    assert.deepEqual(linesOf('features/src/bad/state.ts', 'no-module-state'), [2, 3, 4, 5, 6, 7, 8]);
    assert.deepEqual(linesOf('core/src/bad.ts', 'no-module-state'), [2]);
    assert.deepEqual(linesOf('server/src/bad.ts', 'no-module-state'), [2]);
  });

  it('passes constant tables, state made for a caller, browser code and state that says why it is nobody’s', () => {
    assert.deepEqual(
      found.filter((diagnostic) => diagnostic.filename.includes('good')),
      []
    );
  });
});
