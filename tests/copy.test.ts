// A ratchet on text written into components: strings a person reads belong in the theme's copy catalog
// (src/themes/<theme>/copy). A file may not gain any. Run `UPDATE_COPY_BASELINE=1 npm test` after moving some.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { test } from 'node:test';
import { parse } from '@babel/parser';

const root = join(import.meta.dirname, '..');
const baselineFile = join(import.meta.dirname, 'copy-baseline.json');
const ATTRIBUTES = new Set(['title', 'placeholder', 'aria-label', 'label', 'description']);

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) {
      return n === 'dev' || n === 'themes' ? [] : sources(p);
    }

    return n.endsWith('.tsx') ? [p] : [];
  });
}

type Node = { type: string; [key: string]: unknown };
const isNode = (v: unknown): v is Node => typeof v === 'object' && v !== null && typeof (v as Node).type === 'string';
const words = (s: string) => /[A-Za-z]{2}/.test(s);

/** Literal text in JSX, and in the attributes a person reads. */
function literalCount(file: string): number {
  let count = 0;
  const visit = (node: Node) => {
    if (node.type === 'JSXText' && words(String(node['value']).replace(/&\w+;/g, ''))) {
      count++;
    }

    if (node.type === 'JSXAttribute') {
      const name = (node['name'] as Node)['name'];
      const value = node['value'] as Node | null;
      const inner = value?.type === 'JSXExpressionContainer' ? (value['expression'] as Node) : value;
      if (typeof name === 'string' && ATTRIBUTES.has(name) && inner) {
        if (inner.type === 'StringLiteral' && words(String(inner['value']))) {
          count++;
        }

        if (inner.type === 'TemplateLiteral' && (inner['quasis'] as { value: { raw: string } }[]).some((q) => words(q.value.raw))) {
          count++;
        }
      }
    }

    for (const v of Object.values(node)) {
      for (const child of Array.isArray(v) ? v : [v]) {
        if (isNode(child)) {
          visit(child);
        }
      }
    }
  };

  visit(parse(readFileSync(file, 'utf8'), { sourceType: 'module', plugins: ['typescript', 'jsx'] }).program as unknown as Node);

  return count;
}

const counts: Record<string, number> = {};
for (const f of [...sources(join(root, 'src')), ...sources(join(root, 'contrib'))]) {
  const n = literalCount(f);
  if (n) {
    counts[relative(root, f)] = n;
  }
}

const baseline = (): Record<string, number> => JSON.parse(readFileSync(baselineFile, 'utf8'));

test('no component gains literal text', () => {
  if (process.env['UPDATE_COPY_BASELINE']) {
    writeFileSync(baselineFile, JSON.stringify(Object.fromEntries(Object.entries(counts).sort()), null, 2) + '\n');

    return;
  }

  const base = baseline();
  const worse = Object.entries(counts)
    .filter(([f, n]) => n > (base[f] ?? 0))
    .map(([f, n]) => `${f}: ${n} (allowed ${base[f] ?? 0})`);
  assert.deepEqual(worse, [], 'Put the text in the copy catalog of the theme.');
});

test('the copy baseline is not out of date', () => {
  if (process.env['UPDATE_COPY_BASELINE']) {
    return;
  }

  const stale = Object.entries(baseline())
    .filter(([f, n]) => (counts[f] ?? 0) < n)
    .map(([f, n]) => `${f}: ${counts[f] ?? 0} now, baseline ${n}`);
  assert.deepEqual(stale, [], 'Less literal text than recorded: run UPDATE_COPY_BASELINE=1 npm test to lock the improvement in.');
});
