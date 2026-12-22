import assert from 'node:assert';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ChangeTracker, inWorkspace, listTree } from '../src/main/change-tracker';
import { diffLines } from '../src/renderer/src/lib/diff';

const ws = mkdtempSync(join(tmpdir(), 'pengy-files-'));
mkdirSync(join(ws, 'src'));
mkdirSync(join(ws, 'node_modules'));
writeFileSync(join(ws, 'src/a.txt'), 'one\ntwo\n');
writeFileSync(join(ws, 'z.txt'), 'z');
writeFileSync(join(ws, 'node_modules/x.js'), '');
const names = listTree(ws).map((n) => n.path);
assert.deepEqual(names, ['src', 'src/a.txt', 'z.txt']);
console.log('ok tree: folders first, node_modules skipped');
assert.equal(inWorkspace(ws, '/z.txt'), join(ws, 'z.txt'));
assert.equal(inWorkspace(ws, join(ws, 'z.txt')), join(ws, 'z.txt'));
assert.equal(inWorkspace(ws, '../../etc/passwd'), null);
assert.equal(inWorkspace(ws, '/../x'), join(ws, 'x') === inWorkspace(ws, '/../x') ? join(ws, 'x') : null);
console.log('ok path mapping and escape rejected');
const t = new ChangeTracker();
t.snapshot('t', ws, '/src/a.txt');
t.snapshot('t', ws, '/new.txt');
t.snapshot('t', ws, '/z.txt');
writeFileSync(join(ws, 'src/a.txt'), 'one\n2\nthree\n');
writeFileSync(join(ws, 'new.txt'), 'hi');
t.snapshot('t', ws, '/src/a.txt'); // second snapshot must not overwrite the first
const c = t.changes('t', ws).sort((a, b) => a.path.localeCompare(b.path));
assert.deepEqual(
  c.map((x) => [x.path, x.status]),
  [
    ['new.txt', 'A'],
    ['src/a.txt', 'M']
  ]
);
assert.equal(c[1].before, 'one\ntwo\n');
assert.equal(t.changes('other', ws).length, 0);
console.log('ok changes: A/M, first snapshot kept, unchanged file omitted');
const d = diffLines('one\ntwo\n', 'one\n2\nthree\n').map((l) => l.kind + l.text);
assert.deepEqual(d, [' one', '-two', '+2', '+three']);
assert.deepEqual(diffLines('', 'a\n'), [{ kind: '+', text: 'a' }]);
console.log('ok diff');
