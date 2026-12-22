import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { closestMatch, notFoundHint } from '../../src/main/agent/tools/edit-hints';
import { applyEdits, editTools } from '../../src/main/agent/tools/edit-tools';
import { GuardedFilesystemBackend } from '../../src/main/agent/guarded-backend';

const file = [
  'function total(items) {',
  '  let sum = 0',
  '  for (const i of items) {',
  '    sum += i.price',
  '  }',
  '  return sum',
  '}',
  '',
  'export { total }'
].join('\n');

test('different indentation is found and called out as spacing only', () => {
  const closest = closestMatch(file, 'let sum = 0\nfor (const i of items) {\nsum += i.price\n}');
  assert.ok(closest);
  assert.deepEqual([closest.from, closest.to, closest.whitespaceOnly], [2, 5, true]);
});

test('a slightly different line is found with its line number', () => {
  const closest = closestMatch(file, '    sum += item.price');
  assert.ok(closest);
  assert.equal(closest.from, 4);
  assert.equal(closest.whitespaceOnly, false);
  assert.ok(closest.similarity > 0.7);
});

test('text that is not in the file gets no hint', () => {
  assert.equal(closestMatch(file, 'await fetch(url).then((r) => r.json())'), null);
  assert.equal(notFoundHint(file, 'zzzzzzzzzzzzzzzzzzzz'), '');
  assert.equal(notFoundHint(file, '   '), '');
});

test('the hint shows the real lines with numbers', () => {
  const hint = notFoundHint(file, 'return  sum;');
  assert.match(hint, /Closest text in the file \(line 6\)/);
  assert.match(hint, /6\t {2}return sum/);
});

test('multi_edit and edit_file add the hint to their error', async () => {
  assert.throws(
    () => applyEdits(file, [{ old_string: 'sum += item.price', new_string: 'x' }]),
    /old_string was not found[\s\S]*Closest text in the file \(line 4\)/
  );
  const dir = mkdtempSync(join(tmpdir(), 'hint-'));
  writeFileSync(join(dir, 'a.js'), file);
  const out = await new GuardedFilesystemBackend({ rootDir: dir, virtualMode: true }).edit('/a.js', 'sum += item.price', 'sum += 1');
  assert.match(String((out as { error?: string }).error), /not found[\s\S]*Closest text in the file \(line 4\)/);
  const multi = editTools()[0] as unknown as { invoke: (input: unknown, config: unknown) => Promise<string> };
  assert.match(
    await multi.invoke({ path: 'a.js', edits: [{ old_string: 'sum += item.price', new_string: 'x' }] }, { configurable: { workspace: dir } }),
    /Closest text/
  );
});
