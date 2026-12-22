/**
 * Compares search backends on real repos: speed, answer size (a token estimate) and whether they find what a plain walk finds.
 *
 *   npx tsx scripts/eval-search.ts [repo ...]            (default: this repo)
 *   PENGY_HYPERGREP=/path/to/hypergrep npx tsx scripts/eval-search.ts ~/code/a ~/code/b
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
import { bundledRipgrep, RipgrepBackend, ripgrepWorks, shape } from '../src/main/search/ripgrep';
import { NodeBackend } from '../src/main/search/node';
import type { FilesQuery, SearchBackend, SearchResult, TextQuery } from '../src/main/search/types';

const RUNS = 5;

class CliBackend implements SearchBackend {
  constructor(
    readonly name: string,
    private bin: string
  ) {}

  async text(root: string, q: TextQuery): Promise<SearchResult> {
    // Hypergrep has no -n, -i, -F or -g: it prints `path:line:text` with absolute paths, logs to stderr, and builds an index inside the folder.
    const stdout = await new Promise<string>((res) =>
      execFile(this.bin, ['--no-color', q.pattern, root], { cwd: root, maxBuffer: 64 << 20, timeout: 60_000 }, (_e, out) => res(String(out ?? '')))
    );

    return shape(stdout.split(`${root}/`).join(''), q.limit ?? 100, 0);
  }

  async files(root: string, q: FilesQuery) {
    return new NodeBackend().files(root, q);
  }
}

const files = (r: SearchResult) =>
  new Set(
    r.text
      .split('\n')
      .map((l) => l.match(/^(.+?):\d+:/)?.[1])
      .filter((f): f is string => !!f)
  );
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];

/** Fixed patterns, plus identifiers found in this repo that appear in a few files (the "where is X used" questions an agent asks). */
async function queriesFor(root: string, node: NodeBackend): Promise<TextQuery[]> {
  const fixed: TextQuery[] = [
    { pattern: 'TODO|FIXME' },
    { pattern: 'import .* from' },
    { pattern: '(function|def|fn) \\w+\\(' },
    { pattern: '\\bclass \\w+' },
    { pattern: 'throw new \\w*Error' }
  ];
  const all = (await node.files(root, { limit: 400 })).files.filter((f) => /\.(ts|tsx|js|py|rs|go|java|c|cpp)$/.test(f));
  const seen = new Map<string, Set<string>>();
  for (const f of all.slice(0, 200)) {
    let src = '';
    try {
      src = readFileSync(join(root, f), 'utf8');
    } catch {
      continue;
    }

    for (const id of new Set(src.match(/\b[A-Za-z_][A-Za-z0-9_]{7,}\b/g) ?? [])) {
      (seen.get(id) ?? seen.set(id, new Set()).get(id)!).add(f);
    }
  }

  const picks = [...seen].filter(([, fs]) => fs.size >= 2 && fs.size <= 15).sort((a, b) => a[0].localeCompare(b[0]));
  const step = Math.max(1, Math.floor(picks.length / 8));
  const ids = picks
    .filter((_, i) => i % step === 0)
    .slice(0, 8)
    .map(([id]) => ({ pattern: `\\b${id}\\b` }));

  return [...fixed, ...ids].map((q) => ({ ...q, limit: 1000 }));
}

async function main() {
  const repos = (process.argv.slice(2).length ? process.argv.slice(2) : ['.']).map((r) => resolve(r));
  const node = new NodeBackend();
  const backends: SearchBackend[] = [];
  const rg = [process.env.PENGY_RG, bundledRipgrep(), 'rg'].filter((p): p is string => !!p);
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
    const oracleRaw = await Promise.all(qs.map((q) => node.text(root, q)));
    const oracle = oracleRaw.map(files);
    console.log(`${root}  (${qs.length} queries, median of ${RUNS} runs)`);
    console.log('backend     median ms   total ms   answer ~tokens   recall*  truncated');
    for (const b of backends) {
      const ms: number[] = [];
      let chars = 0;
      let found = 0;
      let want = 0;
      let trunc = 0;
      for (let i = 0; i < qs.length; i++) {
        const times: number[] = [];
        let r: SearchResult | undefined;
        for (let k = 0; k < RUNS; k++) {
          const t = performance.now();
          r = await b.text(root, qs[i]);
          times.push(performance.now() - t);
        }

        ms.push(median(times));
        chars += r!.text.length;
        trunc += r!.truncated ? 1 : 0;
        const got = files(r!);
        // Both sides cut long answers at the character cap, at different places, so only complete answers can be compared.
        if (r!.truncated || oracleRaw[i].truncated) {
          continue;
        }

        want += oracle[i].size;
        for (const f of oracle[i]) {
          if (got.has(f)) {
            found++;
          }
        }
      }

      const row = [
        b.name.padEnd(11),
        median(ms).toFixed(1).padStart(9),
        ms
          .reduce((a, c) => a + c, 0)
          .toFixed(0)
          .padStart(10),
        String(Math.round(chars / 4)).padStart(16),
        (want ? `${((found / want) * 100).toFixed(0)}%` : 'n/a').padStart(8),
        String(trunc).padStart(10)
      ];
      console.log(row.join('  '));
    }

    console.log('* of files the plain walk finds, over queries whose answers were not cut short\n');
  }
}

void main();
