import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NodeBackend } from '@mempengy/core/search/node';
import { bundledRipgrep, byFile, RipgrepBackend, ripgrepWorks, shape } from '@mempengy/core/search/ripgrep';
import { SearchService } from '@mempengy/core/search';

function project() {
  const dir = mkdtempSync(join(tmpdir(), 'code-search-'));
  mkdirSync(join(dir, 'src'));
  mkdirSync(join(dir, 'node_modules'));
  mkdirSync(join(dir, '.git'));
  writeFileSync(join(dir, 'src', 'a.ts'), 'export const alpha = 1\nexport function Beta() {}\n');
  writeFileSync(join(dir, 'src', 'b.md'), 'alpha in docs\n');
  writeFileSync(join(dir, 'node_modules', 'dep.js'), 'alpha dependency\n');
  writeFileSync(join(dir, '.git', 'config'), 'alpha git\n');
  writeFileSync(join(dir, '.gitignore'), 'ignored.txt\n');
  writeFileSync(join(dir, 'ignored.txt'), 'alpha ignored\n');

  return dir;
}

// The ripgrep that ships with the app, else one on the PATH.
const rgBin = bundledRipgrep() ?? 'rg';
const rg = await ripgrepWorks(rgBin);

for (const [name, make] of [['node', () => new NodeBackend()], ...(rg ? [['ripgrep', () => new RipgrepBackend(rgBin)] as const] : [])] as const) {
  test(`${name}: finds text, skips .git and node_modules, honors glob`, async () => {
    const root = project();
    const backend = make();
    const all = await backend.text(root, { pattern: 'alpha' });
    assert.deepEqual(
      all.text
        .split('\n')
        .map((line) => line.split(':')[0])
        .sort(),
      name === 'node' ? ['ignored.txt', 'src/a.ts', 'src/b.md'] : ['src/a.ts', 'src/b.md']
    );
    const ts = await backend.text(root, { pattern: 'alpha', glob: '*.ts' });
    assert.equal(ts.matches, 1);
    assert.match(ts.text, /^src\/a\.ts:1:/);
  });

  test(`${name}: regex, ignore case, fixed text, no match`, async () => {
    const root = project();
    const backend = make();
    const regexSearch = await backend.text(root, { pattern: 'func\\w+ beta', ignoreCase: true });
    assert.equal(regexSearch.matches, 1);
    const literalSearch = await backend.text(root, { pattern: 'a.b', fixed: true });
    assert.equal(literalSearch.matches, 0);
    const emptySearch = await backend.text(root, { pattern: 'zzz' });
    assert.equal(emptySearch.matches, 0);
  });

  test(`${name}: lists files by glob`, async () => {
    const root = project();
    const files = await make().files(root, { glob: '*.ts' });
    assert.deepEqual(files.files, ['src/a.ts']);
  });
}

test('a bad regular expression is an error, not an empty result', async () => {
  const root = project();
  await assert.rejects(new NodeBackend().text(root, { pattern: '(' }));
  if (rg) {
    await assert.rejects(new RipgrepBackend(rgBin).text(root, { pattern: '(' }));
  }
});

test('output is capped by matches and marked truncated', () => {
  const out = Array.from({ length: 10 }, (_, i) => `f.ts:${i + 1}:x`).join('\n');
  const result = shape(out, 3, 0);
  assert.equal(result.matches, 3);
  assert.equal(result.truncated, true);
});

test('the service falls back to the Node walk when no ripgrep runs', async () => {
  const service = new SearchService(() => ['/definitely/not/rg']);
  const chosen = await service.backend();
  assert.equal(chosen.name, 'node');
});

test('a ripgrep ships with the app on supported machines', () => {
  assert.ok(bundledRipgrep(), 'run npm install so @vscode/ripgrep-<platform> is present');
});

test('byFile puts files in path order and writes plain path:line:text lines, with -- between files when there is context', () => {
  const grouped = './z.ts\n3:needle z\n\n./a/b.ts\n1:needle b\n\n./a.ts\n2:needle a\n';
  assert.equal(byFile(grouped), 'a.ts:2:needle a\na/b.ts:1:needle b\nz.ts:3:needle z\n');
  const withContext = './b.ts\n1-before\n2:needle\n3-after\n--\n9:needle again\n\n./a.ts\n4:needle\n';
  assert.equal(byFile(withContext), 'a.ts:4:needle\n--\nb.ts-1-before\nb.ts:2:needle\nb.ts-3-after\n--\nb.ts:9:needle again\n');
  assert.equal(byFile(''), '');
});

test('ripgrep lists files in path order on every run, with context, and for a single file', { skip: !rg }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'code-search-order-'));
  const names = Array.from({ length: 40 }, (_, i) => `f${String((i * 7) % 40).padStart(2, '0')}.ts`);
  for (const fileName of names) {
    writeFileSync(join(dir, fileName), `before\nneedle ${fileName}\nafter\n`);
  }

  const backend = new RipgrepBackend(rgBin);
  const expected = [...names].sort();
  for (let run = 0; run < 5; run++) {
    const result = await backend.text(dir, { pattern: 'needle' });
    assert.deepEqual(
      result.text.split('\n').map((line) => line.split(':')[0]),
      expected
    );
  }

  const ctx = await backend.text(dir, { pattern: 'needle', context: 1, path: '.' });
  const lines = ctx.text.split('\n');
  assert.equal(lines[0], 'f00.ts-1-before');
  assert.equal(lines[1], 'f00.ts:2:needle f00.ts');
  assert.equal(lines[3], '--');
  assert.equal(lines[4], 'f01.ts-1-before');
  assert.equal(ctx.matches, 40);
  const one = await backend.text(dir, { pattern: 'needle', path: 'f05.ts' });
  assert.equal(one.text, 'f05.ts:2:needle f05.ts');
});
