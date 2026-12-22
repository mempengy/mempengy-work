import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { forgetStamps, noteFile, staleMessage } from '../../src/main/agent/file-stamps';

const file = (text = 'one') => {
  const dir = mkdtempSync(join(tmpdir(), 'stamp-'));
  const f = join(dir, 'a.ts');
  writeFileSync(f, text);

  return f;
};

test('a file changed after it was read is stale', () => {
  forgetStamps();
  const f = file();
  noteFile(f, 'A');
  assert.equal(staleMessage(f, 'a.ts', 'A'), null);
  writeFileSync(f, 'two!');
  assert.match(staleMessage(f, 'a.ts', 'A') ?? '', /changed since you last read it/);
});

test('what one chat read says nothing about another', () => {
  forgetStamps();
  const f = file();
  noteFile(f, 'A');
  writeFileSync(f, 'edited by chat B');
  noteFile(f, 'B'); // B wrote it, so B knows the new text
  assert.ok(staleMessage(f, 'a.ts', 'A'), "A has not seen B's change: its write must be refused");
  assert.equal(staleMessage(f, 'a.ts', 'B'), null);
  assert.equal(staleMessage(f, 'a.ts', 'C'), null, 'a chat that never read the file has no stamp');
});

test('a new timestamp on the same text is not a change', () => {
  forgetStamps();
  const f = file('same text');
  noteFile(f, 'A');
  const later = new Date(Date.now() + 60_000);
  utimesSync(f, later, later);
  assert.equal(staleMessage(f, 'a.ts', 'A'), null);
});

test('a deleted file is stale', () => {
  forgetStamps();
  const f = file();
  noteFile(f, 'A');
  writeFileSync(f, 'x');
  assert.ok(staleMessage(f, 'a.ts', 'A'));
});
