import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readJson, writeAtomic, writeJson } from '../../src/main/json-file';

const dir = () => mkdtempSync(join(tmpdir(), 'jf-'));

test('a missing or broken file reads as the fallback', () => {
  const d = dir();
  assert.deepEqual(readJson(join(d, 'none.json'), { a: 1 }), { a: 1 });
  writeFileSync(join(d, 'bad.json'), '{oops');
  assert.deepEqual(readJson(join(d, 'bad.json'), []), []);
});

test('what is written reads back, and no temp file is left behind', () => {
  const d = dir();
  const f = join(d, 'x.json');
  writeJson(f, { n: [1, 2] });
  assert.deepEqual(readJson(f, null), { n: [1, 2] });
  writeJson(f, { n: 3 }, { pretty: true, mode: 0o600 });
  assert.deepEqual(readJson(f, null), { n: 3 });
  assert.deepEqual(readdirSync(d), ['x.json']);
});

test('writeAtomic writes plain text', () => {
  const d = dir();
  writeAtomic(join(d, 't'), 'hi');
  assert.equal(readJson(join(d, 't'), 'fallback'), 'fallback', 'not JSON, so the fallback');
});
