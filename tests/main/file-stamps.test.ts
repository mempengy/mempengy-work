import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { forgetStamps, noteFile, staleMessage } from '../../src/main/agent/file-stamps';

const file = (text = 'one') => {
  const dir = mkdtempSync(join(tmpdir(), 'stamp-'));
  const filePath = join(dir, 'a.ts');
  writeFileSync(filePath, text);

  return filePath;
};

test('a file changed after it was read is stale', () => {
  forgetStamps();
  const filePath = file();
  noteFile(filePath, 'A');
  assert.equal(staleMessage(filePath, 'a.ts', 'A'), null);
  writeFileSync(filePath, 'two!');
  assert.match(staleMessage(filePath, 'a.ts', 'A') ?? '', /changed since you last read it/);
});

test('what one chat read says nothing about another', () => {
  forgetStamps();
  const filePath = file();
  noteFile(filePath, 'A');
  writeFileSync(filePath, 'edited by chat B');
  noteFile(filePath, 'B'); // B wrote it, so B knows the new text
  assert.ok(staleMessage(filePath, 'a.ts', 'A'), "A has not seen B's change: its write must be refused");
  assert.equal(staleMessage(filePath, 'a.ts', 'B'), null);
  assert.equal(staleMessage(filePath, 'a.ts', 'C'), null, 'a chat that never read the file has no stamp');
});

test('a new timestamp on the same text is not a change', () => {
  forgetStamps();
  const filePath = file('same text');
  noteFile(filePath, 'A');
  const later = new Date(Date.now() + 60_000);
  utimesSync(filePath, later, later);
  assert.equal(staleMessage(filePath, 'a.ts', 'A'), null);
});

test('a deleted file is stale', () => {
  forgetStamps();
  const filePath = file();
  noteFile(filePath, 'A');
  writeFileSync(filePath, 'x');
  assert.ok(staleMessage(filePath, 'a.ts', 'A'));
});
