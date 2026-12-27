import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readJson, writeAtomic, writeJson } from '@mempengy/core/json-file';

const dir = () => mkdtempSync(join(tmpdir(), 'jf-'));

test('a missing or broken file reads as the fallback', () => {
  const directory = dir();
  assert.deepEqual(readJson(join(directory, 'none.json'), { a: 1 }), { a: 1 });
  writeFileSync(join(directory, 'bad.json'), '{oops');
  assert.deepEqual(readJson(join(directory, 'bad.json'), []), []);
});

test('what is written reads back, and no temp file is left behind', () => {
  const directory = dir();
  const file = join(directory, 'x.json');
  writeJson(file, { n: [1, 2] });
  assert.deepEqual(readJson(file, null), { n: [1, 2] });
  writeJson(file, { n: 3 }, { pretty: true, mode: 0o600 });
  assert.deepEqual(readJson(file, null), { n: 3 });
  assert.deepEqual(readdirSync(directory), ['x.json']);
});

test('writeAtomic writes plain text', () => {
  const directory = dir();
  writeAtomic(join(directory, 't'), 'hi');
  assert.equal(readJson(join(directory, 't'), 'fallback'), 'fallback', 'not JSON, so the fallback');
});
