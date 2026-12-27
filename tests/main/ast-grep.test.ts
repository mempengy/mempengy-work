import { localSearch } from '@mempengy/core/workspace';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AstGrepBackend, astGrepWorks, bundledAstGrep, formatAstMatches, parseAstMatches } from '@mempengy/core/search/ast-grep';
import { SearchService } from '@mempengy/core/search';
import { searchTools } from '@mempengy/core/agent/tools/search-tools';

function project() {
  const dir = mkdtempSync(join(tmpdir(), 'code-ast-grep-'));
  mkdirSync(join(dir, 'src'));
  mkdirSync(join(dir, 'node_modules'));
  mkdirSync(join(dir, '.git'));
  writeFileSync(
    join(dir, 'src', 'a.ts'),
    `${[
      '// fetch("commented-out")',
      'const label = "fetch(inString)"',
      'export async function load(url: string) {',
      '  return fetch(url, { method: "GET" })',
      '}',
      'export function ping() {',
      '  return fetch("/ping")',
      '}'
    ].join('\n')}\n`
  );
  writeFileSync(join(dir, 'src', 'b.py'), 'def greet(name):\n    return f"hi {name}"\n');
  writeFileSync(join(dir, 'node_modules', 'dep.ts'), 'fetch("dep")\n');
  writeFileSync(join(dir, '.git', 'fake.ts'), 'fetch("git")\n');
  writeFileSync(join(dir, '.gitignore'), 'ignored.ts\n');
  writeFileSync(join(dir, 'ignored.ts'), 'fetch("ignored")\n');

  return dir;
}

const sgBin = bundledAstGrep() ?? 'ast-grep';
const hasSg = await astGrepWorks(sgBin);

test('an ast-grep binary ships with the app on supported machines', () => {
  assert.ok(bundledAstGrep(), 'run npm install so @ast-grep/cli-<platform> is present');
});

test('ast-grep matches AST structure, ignores comments/strings, skips .git, node_modules and .gitignore', { skip: !hasSg }, async () => {
  const root = project();
  const backend = new AstGrepBackend(sgBin);
  const result = await backend.search(root, { pattern: 'fetch($$$ARGS)', lang: 'ts' });
  assert.equal(result.matches, 2);
  assert.equal(result.truncated, false);
  assert.match(result.text, /src\/a\.ts:4:/);
  assert.match(result.text, /src\/a\.ts:7:/);
  assert.doesNotMatch(result.text, /commented-out|inString|node_modules|\.git|ignored/);
});

test('ast-grep works across languages, with path, glob, and limit', { skip: !hasSg }, async () => {
  const root = project();
  const backend = new AstGrepBackend(sgBin);
  const py = await backend.search(root, { pattern: 'def $NAME($$$): $$$', lang: 'py' });
  assert.equal(py.matches, 1);
  assert.match(py.text, /^src\/b\.py:1-2:/);
  const limited = await backend.search(root, { pattern: 'fetch($$$ARGS)', lang: 'ts', limit: 1 });
  assert.equal(limited.matches, 1);
  assert.equal(limited.truncated, true);
  const scoped = await backend.search(root, { pattern: 'fetch($$$ARGS)', path: 'src/a.ts' });
  assert.equal(scoped.matches, 2);
  const noMatch = await backend.search(root, { pattern: 'nonexistentCall($$$)', lang: 'ts' });
  assert.equal(noMatch.matches, 0);
  assert.equal(noMatch.text, '');
});

test('ast-grep rejects invalid language and warns on syntax-error patterns', { skip: !hasSg }, async () => {
  const root = project();
  const backend = new AstGrepBackend(sgBin);
  await assert.rejects(backend.search(root, { pattern: 'fetch($$$)', lang: 'notalang' }));
  const bad = await backend.search(root, { pattern: 'export class {{{', lang: 'ts' });
  assert.equal(bad.matches, 0);
  assert.ok(bad.warning && /ERROR node/i.test(bad.warning));
});

test('parseAstMatches sorts deterministically and formatAstMatches caps multi-line snippets', () => {
  const raw = [
    JSON.stringify({ file: './z.ts', range: { start: { line: 4, column: 0 }, end: { line: 4, column: 5 } }, lines: 'z()' }),
    JSON.stringify({ file: './a.ts', range: { start: { line: 9, column: 2 }, end: { line: 9, column: 5 } }, lines: 'a2()' }),
    JSON.stringify({
      file: './a.ts',
      range: { start: { line: 0, column: 0 }, end: { line: 11, column: 1 } },
      lines: Array.from({ length: 12 }, (_, i) => `line${i + 1}`).join('\n')
    })
  ].join('\n');
  const parsed = parseAstMatches(raw);
  assert.deepEqual(
    parsed.map((match) => `${match.file}:${match.startLine}`),
    ['a.ts:1', 'a.ts:10', 'z.ts:5']
  );
  const formatted = formatAstMatches(parsed, 10);
  assert.equal(formatted.matches, 3);
  assert.match(formatted.text, /^a\.ts:1-12:\n  1: line1/);
  assert.match(formatted.text, /\+4 more lines/);
  assert.match(formatted.text, /\na\.ts:10:a2\(\)\nz\.ts:5:z\(\)$/);
});

test('SearchService.astGrep returns null when unavailable and ast_search tool handles it cleanly', async () => {
  const missing = new SearchService(
    () => ['/no/rg'],
    () => ['/definitely/not/ast-grep']
  );
  assert.equal(await missing.astGrep(), null);
  const astTool = searchTools(localSearch(missing)).find((tool) => tool.name === 'ast_search')!;
  const root = project();
  const out = await astTool.invoke({ pattern: 'fetch($$$)' }, { configurable: { workspace: root } });
  assert.match(String(out), /ast-grep is not available/);
  const escaped = await astTool.invoke({ pattern: 'fetch($$$)', path: '../../etc' }, { configurable: { workspace: root } });
  assert.match(String(escaped), /^Error:/);
});

test('ast_search tool runs end-to-end through SearchService', { skip: !hasSg }, async () => {
  const service = new SearchService();
  const astTool = searchTools(localSearch(service)).find((tool) => tool.name === 'ast_search')!;
  const root = project();
  const out = String(await astTool.invoke({ pattern: 'fetch($$$ARGS)', lang: 'ts' }, { configurable: { workspace: root } }));
  assert.match(out, /src\/a\.ts:4:/);
  assert.match(out, /\[2 matches\]/);
});

test('ast-grep outline lists classes and methods for non-LSP languages and powers symbols(path) fallback', { skip: !hasSg }, async () => {
  const { lspTools } = await import('@mempengy/features/lsp/tools');
  const root = project();
  writeFileSync(join(root, 'src', 'App.java'), 'public class App {\n  public App() {}\n  public int add(int a, int b) {\n    return a + b;\n  }\n}\n');
  const backend = new AstGrepBackend(sgBin);
  const javaOutline = await backend.outline(root, 'src/App.java');
  assert.ok(javaOutline && javaOutline.length >= 3);
  assert.deepEqual(
    javaOutline.map((symbol) => `${symbol.line}:${symbol.kind}`),
    ['1:class', '2:constructor', '3:method']
  );
  assert.equal(await backend.outline(root, 'README.md'), null);

  const fakeLsp = { symbols: async () => 'No language server for src/App.java.' };
  const symbolsTool = lspTools(fakeLsp as never, new SearchService()).find((tool) => tool.name === 'lsp_symbols')!;
  const out = String(await symbolsTool.invoke({ path: 'src/App.java' }, { configurable: { workspace: root } }));
  assert.match(out, /1\tclass\tpublic class App/);
  assert.match(out, /3\tmethod\tpublic int add/);
});
