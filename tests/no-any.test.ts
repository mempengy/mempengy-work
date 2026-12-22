// A ratchet on the `any` type: a file may not gain explicit `any`s, and a new file may not have any.
// Fixing some lowers the number: run `UPDATE_ANY_BASELINE=1 npm test` to record it, so it cannot creep back.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';

const root = join(import.meta.dirname, '..');
const baselineFile = join(import.meta.dirname, 'no-any-baseline.json');

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);

    return statSync(p).isDirectory() ? sources(p) : /\.tsx?$/.test(n) && !n.endsWith('.d.ts') ? [p] : [];
  });
}

/** Explicit `any` in a type position, counted on the source with comments and string literals blanked out. */
function anyCount(file: string): number {
  const text = readFileSync(file, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/\/\/[^\n]*/g, '')
    .replace(/'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"/g, "''")
    .replace(/`(?:\\.|[^`\\])*`/g, (m) => m.replace(/[^\n]/g, ' '));

  return (text.match(/(?:[:<|&,(=]|=>|\bas|\bextends)\s*any\b(?!\s*[:(\w])|\bany\s*(?:\[\]|>)/g) ?? []).length;
}

const counts: Record<string, number> = {};
for (const f of [...sources(join(root, 'src')), ...sources(join(root, 'contrib'))]) {
  const n = anyCount(f);
  if (n) {
    counts[relative(root, f)] = n;
  }
}

test('no file gains explicit any', () => {
  if (process.env['UPDATE_ANY_BASELINE']) {
    writeFileSync(baselineFile, JSON.stringify(Object.fromEntries(Object.entries(counts).sort()), null, 2) + '\n');

    return;
  }

  const base: Record<string, number> = JSON.parse(readFileSync(baselineFile, 'utf8'));
  const worse = Object.entries(counts)
    .filter(([f, n]) => n > (base[f] ?? 0))
    .map(([f, n]) => `${f}: ${n} (allowed ${base[f] ?? 0})`);
  assert.deepEqual(worse, [], 'Use a real type or unknown instead of any.');
});

test('the baseline is not out of date', () => {
  if (process.env['UPDATE_ANY_BASELINE']) {
    return;
  }

  const base: Record<string, number> = JSON.parse(readFileSync(baselineFile, 'utf8'));
  const stale = Object.entries(base)
    .filter(([f, n]) => (counts[f] ?? 0) < n)
    .map(([f, n]) => `${f}: ${counts[f] ?? 0} now, baseline ${n}`);
  assert.deepEqual(stale, [], 'Fewer anys than recorded: run UPDATE_ANY_BASELINE=1 npm test to lock the improvement in.');
});
