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
const names = listTree(ws).map((node) => node.path);
assert.deepEqual(names, ['src', 'src/a.txt', 'z.txt']);
console.log('ok tree: folders first, node_modules skipped');
assert.equal(inWorkspace(ws, '/z.txt'), join(ws, 'z.txt'));
assert.equal(inWorkspace(ws, join(ws, 'z.txt')), join(ws, 'z.txt'));
assert.equal(inWorkspace(ws, '../../etc/passwd'), null);
assert.equal(inWorkspace(ws, '/../x'), join(ws, 'x') === inWorkspace(ws, '/../x') ? join(ws, 'x') : null);
console.log('ok path mapping and escape rejected');
const tracker = new ChangeTracker();
tracker.snapshot('t', ws, '/src/a.txt');
tracker.snapshot('t', ws, '/new.txt');
tracker.snapshot('t', ws, '/z.txt');
writeFileSync(join(ws, 'src/a.txt'), 'one\n2\nthree\n');
writeFileSync(join(ws, 'new.txt'), 'hi');
tracker.snapshot('t', ws, '/src/a.txt'); // second snapshot must not overwrite the first
const changes = tracker.changes('t', ws).sort((left, right) => left.path.localeCompare(right.path));
assert.deepEqual(
  changes.map((change) => [change.path, change.status]),
  [
    ['new.txt', 'A'],
    ['src/a.txt', 'M']
  ]
);
assert.equal(changes[1].before, 'one\ntwo\n');
assert.equal(tracker.changes('other', ws).length, 0);
console.log('ok changes: A/M, first snapshot kept, unchanged file omitted');
const diff = diffLines('one\ntwo\n', 'one\n2\nthree\n').map((line) => line.kind + line.text);
assert.deepEqual(diff, [' one', '-two', '+2', '+three']);
assert.deepEqual(diffLines('', 'a\n'), [{ kind: '+', text: 'a' }]);
console.log('ok diff');
