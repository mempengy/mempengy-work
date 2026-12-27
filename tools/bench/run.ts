// `npm run bench` prints the numbers, `npm run bench:record` saves them as the baseline, `npm run bench:check` fails when one got worse than the baseline allows.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { measure, type BenchResult } from './stream.bench';

const baselineFile = join(import.meta.dirname, 'baseline.json');
const mode = process.argv[2] ?? 'print';

/** How much worse than the baseline counts as a regression. Timings on a shared machine are noisy, so the margin is wide; a real regression is usually several times slower. */
const MARGINS: { match: RegExp; allowedRatio: number; allowedExtra: number }[] = [
  { match: /deltas sent/, allowedRatio: 1, allowedExtra: 0 },
  { match: /memory/, allowedRatio: 1.25, allowedExtra: 2 },
  { match: /\(µs\)/, allowedRatio: 3, allowedExtra: 20 },
  { match: /\(ms\)/, allowedRatio: 2, allowedExtra: 5 }
];

function regressions(baseline: BenchResult, current: BenchResult): string[] {
  return Object.entries(current).flatMap(([metric, value]) => {
    const before = baseline[metric];
    const margin = MARGINS.find((candidate) => candidate.match.test(metric));
    if (before === undefined || !margin) {
      return [];
    }

    const allowed = before * margin.allowedRatio + margin.allowedExtra;

    return value > allowed ? [`${metric}: ${value} (baseline ${before}, allowed up to ${allowed.toFixed(2)})`] : [];
  });
}

const current = await measure();
if (mode === 'record') {
  writeFileSync(baselineFile, `${JSON.stringify(current, null, 2)}\n`);
  console.log(`Saved ${Object.keys(current).length} numbers to tools/bench/baseline.json`);
} else {
  const baseline: BenchResult = JSON.parse(readFileSync(baselineFile, 'utf8'));
  for (const [metric, value] of Object.entries(current)) {
    console.log(`${metric.padEnd(58)} ${String(value).padStart(10)}   baseline ${baseline[metric] ?? '-'}`);
  }

  if (mode === 'check') {
    const worse = regressions(baseline, current);
    if (worse.length) {
      console.error(`\nSlower than the baseline:\n${worse.join('\n')}`);
      process.exit(1);
    }

    console.log('\nNo regression.');
  }
}
