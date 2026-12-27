// A ratchet on abbreviated names (CLAUDE.md: "Spell words out"): a file may not declare more of them than the baseline allows, and a new file may declare none.
// Renaming some lowers the number: run `UPDATE_NAMES_BASELINE=1 npm test` to record it, so it cannot creep back.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fromRoot, productSourceFiles } from './support/repo-paths';

const baselineFile = join(import.meta.dirname, 'short-names-baseline.json');

/** Abbreviations with a plain spelling. `e` (an event or a caught error), `i`, `j` and `_` are conventions and stay allowed. */
const SHORT_NAMES = ['cfg', 'ctx', 'ev', 'err', 'opts', 'msg', 'res', 'req', 'cb', 'fn', 'wc', 'idx', 'val'];
const NAME = SHORT_NAMES.join('|');
/** Where a name is declared: a variable, a parameter (after `(` or `,`, followed by a type, a default, `,` or `)`), or an arrow function's single parameter. */
const DECLARATION = new RegExp(`\\b(?:const|let|var)\\s+(?:${NAME})\\b|[(,]\\s*(?:${NAME})\\s*[?:,=)]|\\b(?:${NAME})\\s*=>`, 'g');

/** The abbreviated names declared in a file, counted on the source with comments and string literals blanked out. */
export function shortNameCount(text: string): number {
  const code = text
    .replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, ' '))
    .replace(/\/\/[^\n]*/g, '')
    .replace(/'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"/g, "''")
    .replace(/`(?:\\.|[^`\\])*`/g, (template) => template.replace(/[^\n]/g, ' '));

  return (code.match(DECLARATION) ?? []).length;
}

const counts: Record<string, number> = {};
for (const file of productSourceFiles()) {
  const count = shortNameCount(readFileSync(fromRoot(file), 'utf8'));
  if (count) {
    counts[file] = count;
  }
}

test('the counter finds declarations and leaves other uses alone', () => {
  assert.equal(shortNameCount('const cfg = 1; function run(ctx: Context, name: string) {}'), 2);
  assert.equal(shortNameCount('items.map((ev) => ev.id); handlers.forEach(fn => fn())'), 2);
  assert.equal(shortNameCount('// (err) => err\nconst text = "(msg)"; const message = cfg.value;'), 0);
  assert.equal(shortNameCount('catch (e) { for (let i = 0; i < 3; i++) {} }'), 0);
});

test('no file declares more abbreviated names than before', () => {
  if (process.env['UPDATE_NAMES_BASELINE']) {
    writeFileSync(baselineFile, `${JSON.stringify(Object.fromEntries(Object.entries(counts).sort()), null, 2)}\n`);

    return;
  }

  const base: Record<string, number> = JSON.parse(readFileSync(baselineFile, 'utf8'));
  const worse = Object.entries(counts)
    .filter(([file, count]) => count > (base[file] ?? 0))
    .map(([file, count]) => `${file}: ${count} (allowed ${base[file] ?? 0})`);
  assert.deepEqual(worse, [], `Spell the name out: ${SHORT_NAMES.join(', ')} are not allowed in new code. See "Naming" in CLAUDE.md.`);
});

test('the baseline is not out of date', () => {
  if (process.env['UPDATE_NAMES_BASELINE']) {
    return;
  }

  const base: Record<string, number> = JSON.parse(readFileSync(baselineFile, 'utf8'));
  const stale = Object.entries(base)
    .filter(([file, allowed]) => (counts[file] ?? 0) < allowed)
    .map(([file, allowed]) => `${file}: ${counts[file] ?? 0} (baseline ${allowed})`);
  assert.deepEqual(stale, [], 'Run UPDATE_NAMES_BASELINE=1 npm test to lower the baseline.');
});
