// A ratchet on the `any` type: a file may not gain explicit `any`s, and a new file may not have any.
// Fixing some lowers the number: run `UPDATE_ANY_BASELINE=1 npm test` to record it, so it cannot creep back.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';

const root = join(import.meta.dirname, '..');
const baselineFile = join(import.meta.dirname, 'no-any-baseline.json');

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const entryPath = join(dir, entry);

    if (statSync(entryPath).isDirectory()) {
      return sources(entryPath);
    }

    return /\.tsx?$/.test(entry) && !entry.endsWith('.d.ts') ? [entryPath] : [];
  });
}

/** Explicit `any` in a type position, counted on the source with comments and string literals blanked out. */
function anyCount(file: string): number {
  const text = readFileSync(file, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, ' '))
    .replace(/\/\/[^\n]*/g, '')
    .replace(/'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"/g, "''")
    .replace(/`(?:\\.|[^`\\])*`/g, (comment) => comment.replace(/[^\n]/g, ' '));

  return (text.match(/(?:[:<|&,(=]|=>|\bas|\bextends)\s*any\b(?!\s*[:(\w])|\bany\s*(?:\[\]|>)/g) ?? []).length;
}

const counts: Record<string, number> = {};
for (const file of [...sources(join(root, 'src')), ...sources(join(root, 'contrib'))]) {
  const count = anyCount(file);
  if (count) {
    counts[relative(root, file)] = count;
  }
}

test('no file gains explicit any', () => {
  if (process.env['UPDATE_ANY_BASELINE']) {
    writeFileSync(baselineFile, `${JSON.stringify(Object.fromEntries(Object.entries(counts).sort()), null, 2)}\n`);

    return;
  }

  const base: Record<string, number> = JSON.parse(readFileSync(baselineFile, 'utf8'));
  const worse = Object.entries(counts)
    .filter(([file, count]) => count > (base[file] ?? 0))
    .map(([file, count]) => `${file}: ${count} (allowed ${base[file] ?? 0})`);
  assert.deepEqual(worse, [], 'Use a real type or unknown instead of any.');
});

test('the baseline is not out of date', () => {
  if (process.env['UPDATE_ANY_BASELINE']) {
    return;
  }

  const base: Record<string, number> = JSON.parse(readFileSync(baselineFile, 'utf8'));
  const stale = Object.entries(base)
    .filter(([file, count]) => (counts[file] ?? 0) < count)
    .map(([file, count]) => `${file}: ${counts[file] ?? 0} now, baseline ${count}`);
  assert.deepEqual(stale, [], 'Fewer anys than recorded: run UPDATE_ANY_BASELINE=1 npm test to lock the improvement in.');
});
