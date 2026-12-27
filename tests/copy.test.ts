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
  return readdirSync(dir).flatMap((entry) => {
    const entryPath = join(dir, entry);
    if (statSync(entryPath).isDirectory()) {
      return entry === 'dev' || entry === 'themes' ? [] : sources(entryPath);
    }

    return entry.endsWith('.tsx') ? [entryPath] : [];
  });
}

type Node = { type: string; [key: string]: unknown };
const isNode = (value: unknown): value is Node => typeof value === 'object' && value !== null && typeof (value as Node).type === 'string';
const words = (text: string) => /[A-Za-z]{2}/.test(text);

/** Literal text in one attribute that a person reads. */
function attributeCount(node: Node): number {
  const name = (node['name'] as Node)['name'];
  const value = node['value'] as Node | null;
  const inner = value?.type === 'JSXExpressionContainer' ? (value['expression'] as Node) : value;
  if (typeof name !== 'string' || !ATTRIBUTES.has(name) || !inner) {
    return 0;
  }

  if (inner.type === 'StringLiteral') {
    return words(String(inner['value'])) ? 1 : 0;
  }

  const isWordedTemplate = inner.type === 'TemplateLiteral' && (inner['quasis'] as { value: { raw: string } }[]).some((quasi) => words(quasi.value.raw));

  return isWordedTemplate ? 1 : 0;
}

/** Literal text in JSX, and in the attributes a person reads. */
function literalCount(file: string): number {
  let count = 0;
  const visit = (node: Node) => {
    if (node.type === 'JSXText' && words(String(node['value']).replace(/&\w+;/g, ''))) {
      count++;
    }

    if (node.type === 'JSXAttribute') {
      count += attributeCount(node);
    }

    for (const value of Object.values(node)) {
      for (const child of Array.isArray(value) ? value : [value]) {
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
for (const file of [...sources(join(root, 'src')), ...sources(join(root, 'contrib'))]) {
  const count = literalCount(file);
  if (count) {
    counts[relative(root, file)] = count;
  }
}

const baseline = (): Record<string, number> => JSON.parse(readFileSync(baselineFile, 'utf8'));

test('no component gains literal text', () => {
  if (process.env['UPDATE_COPY_BASELINE']) {
    writeFileSync(baselineFile, `${JSON.stringify(Object.fromEntries(Object.entries(counts).sort()), null, 2)}\n`);

    return;
  }

  const base = baseline();
  const worse = Object.entries(counts)
    .filter(([file, count]) => count > (base[file] ?? 0))
    .map(([file, count]) => `${file}: ${count} (allowed ${base[file] ?? 0})`);
  assert.deepEqual(worse, [], 'Put the text in the copy catalog of the theme.');
});

test('the copy baseline is not out of date', () => {
  if (process.env['UPDATE_COPY_BASELINE']) {
    return;
  }

  const stale = Object.entries(baseline())
    .filter(([file, count]) => (counts[file] ?? 0) < count)
    .map(([file, count]) => `${file}: ${counts[file] ?? 0} now, baseline ${count}`);
  assert.deepEqual(stale, [], 'Less literal text than recorded: run UPDATE_COPY_BASELINE=1 npm test to lock the improvement in.');
});
