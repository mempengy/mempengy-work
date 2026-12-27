/**
 * Compares search backends on real repos: speed, answer size (a token estimate) and whether they find what a plain walk finds.
 *
 *   npx tsx tools/scripts/eval-search.ts [repo ...]            (default: this repo)
 *   PENGY_HYPERGREP=/path/to/hypergrep npx tsx tools/scripts/eval-search.ts ~/code/a ~/code/b
 *
 * Backends: ripgrep (the bundled one), the plain Node walk (also the oracle for recall), and hypergrep when PENGY_HYPERGREP names its
 * binary. Hypergrep is driven through its ripgrep-compatible command line (`hypergrep pattern dir`), one process per query, so its
 * numbers include loading its saved index; start its daemon first (`hypergrep-daemon --background <repo>`) to measure the warm case.
 * Hypergrep writes `.hypergrep/` into the folder it searches and edits its .gitignore, so run this on a throwaway clone, not a working copy.
 * Nothing here is a default-on decision by itself: it prints the table, and a person reads it.
 */
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { bundledRipgrep, RipgrepBackend, ripgrepWorks, shape } from '@mempengy/core/search/ripgrep';
import { NodeBackend } from '@mempengy/core/search/node';
import type { FilesQuery, SearchBackend, SearchResult, TextQuery } from '@mempengy/core/search/types';

const RUNS = 5;

class CliBackend implements SearchBackend {
  constructor(
    readonly name: string,
    private bin: string
  ) {}

  async text(root: string, query: TextQuery): Promise<SearchResult> {
    // Hypergrep has no -n, -i, -F or -g: it prints `path:line:text` with absolute paths, logs to stderr, and builds an index inside the folder.
    const stdout = await new Promise<string>((resolve) =>
      execFile(this.bin, ['--no-color', query.pattern, root], { cwd: root, maxBuffer: 64 << 20, timeout: 60_000 }, (_e, out) => resolve(String(out ?? '')))
    );

    return shape(stdout.split(`${root}/`).join(''), query.limit ?? 100, 0);
  }

  async files(root: string, query: FilesQuery) {
    return new NodeBackend().files(root, query);
  }
}

const files = (result: SearchResult) =>
  new Set(
    result.text
      .split('\n')
      .map((line) => line.match(/^(.+?):\d+:/)?.[1])
      .filter((file): file is string => !!file)
  );
const median = (xs: number[]) => [...xs].sort((left, right) => left - right)[Math.floor(xs.length / 2)];

/** Fixed patterns, plus identifiers found in this repo that appear in a few files (the "where is X used" questions an agent asks). */
async function queriesFor(root: string, node: NodeBackend): Promise<TextQuery[]> {
  const fixed: TextQuery[] = [
    { pattern: 'TODO|FIXME' },
    { pattern: 'import .* from' },
    { pattern: '(function|def|fn) \\w+\\(' },
    { pattern: '\\bclass \\w+' },
    { pattern: 'throw new \\w*Error' }
  ];
  const listing = await node.files(root, { limit: 400 });
  const all = listing.files.filter((file) => /\.(ts|tsx|js|py|rs|go|java|c|cpp)$/.test(file));
  const seen = new Map<string, Set<string>>();
  for (const file of all.slice(0, 200)) {
    let src = '';
    try {
      src = readFileSync(join(root, file), 'utf8');
    } catch {
      continue;
    }

    for (const id of new Set(src.match(/\b[A-Za-z_][A-Za-z0-9_]{7,}\b/g) ?? [])) {
      (seen.get(id) ?? seen.set(id, new Set()).get(id)!).add(file);
    }
  }

  const picks = [...seen].filter(([, fs]) => fs.size >= 2 && fs.size <= 15).sort((left, right) => left[0].localeCompare(right[0]));
  const step = Math.max(1, Math.floor(picks.length / 8));
  const ids = picks
    .filter((_, i) => i % step === 0)
    .slice(0, 8)
    .map(([id]) => ({ pattern: `\\b${id}\\b` }));

  return [...fixed, ...ids].map((query) => ({ ...query, limit: 1000 }));
}

/** One backend's row of the table: every query run RUNS times, checked against the plain walk's answers. */
async function measureBackend(backend: SearchBackend, root: string, expected: { queries: TextQuery[]; oracle: Set<string>[]; oracleRaw: SearchResult[] }) {
  const { queries, oracle, oracleRaw } = expected;
  const ms: number[] = [];
  let chars = 0;
  let found = 0;
  let want = 0;
  let trunc = 0;
  for (let i = 0; i < queries.length; i++) {
    const times: number[] = [];
    let result: SearchResult | undefined;
    for (let run = 0; run < RUNS; run++) {
      const startedAt = performance.now();
      result = await backend.text(root, queries[i]);
      times.push(performance.now() - startedAt);
    }

    ms.push(median(times));
    chars += result!.text.length;
    trunc += result!.truncated ? 1 : 0;
    const got = files(result!);
    // Both sides cut long answers at the character cap, at different places, so only complete answers can be compared.
    if (result!.truncated || oracleRaw[i].truncated) {
      continue;
    }

    want += oracle[i].size;
    found += [...oracle[i]].filter((file) => got.has(file)).length;
  }

  return [
    backend.name.padEnd(11),
    median(ms).toFixed(1).padStart(9),
    ms
      .reduce((sum, count) => sum + count, 0)
      .toFixed(0)
      .padStart(10),
    String(Math.round(chars / 4)).padStart(16),
    (want ? `${((found / want) * 100).toFixed(0)}%` : 'n/a').padStart(8),
    String(trunc).padStart(10)
  ];
}

async function main() {
  const repos = (process.argv.slice(2).length ? process.argv.slice(2) : ['.']).map((root) => resolve(root));
  const node = new NodeBackend();
  const backends: SearchBackend[] = [];
  const rg = [process.env.PENGY_RG, bundledRipgrep(), 'rg'].filter((candidate): candidate is string => !!candidate);
  for (const bin of rg) {
    if (await ripgrepWorks(bin)) {
      backends.push(new RipgrepBackend(bin));
      break;
    }
  }

  if (process.env.PENGY_HYPERGREP) {
    backends.push(new CliBackend('hypergrep', process.env.PENGY_HYPERGREP));
  } else {
    console.log('(hypergrep skipped: set PENGY_HYPERGREP to its binary to include it)\n');
  }

  backends.push(node);

  for (const root of repos) {
    const qs = await queriesFor(root, node);
    const oracleRaw = await Promise.all(qs.map((query) => node.text(root, query)));
    const oracle = oracleRaw.map(files);
    console.log(`${root}  (${qs.length} queries, median of ${RUNS} runs)`);
    console.log('backend     median ms   total ms   answer ~tokens   recall*  truncated');
    for (const backend of backends) {
      const row = await measureBackend(backend, root, { queries: qs, oracle, oracleRaw });
      console.log(row.join('  '));
    }

    console.log('* of files the plain walk finds, over queries whose answers were not cut short\n');
  }
}

void main();
