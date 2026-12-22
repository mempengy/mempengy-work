import type { RunResult } from './run';
import { parseModelRef } from '../../src/shared/model-ref';

const median = (xs: number[]) => (xs.length ? [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] : 0);
const k = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(Math.round(n)));
const pad = (s: string, n: number) => s.padEnd(n);

/** A row is a model with the profile it ran with. */
const row = (r: RunResult) => (r.profile ? `${r.model} [${r.profile}]` : r.model);

/** One line per model and profile, then one per task for each: how often it passed and what a run cost. Medians, since a stuck run is a long tail. */
export function summarize(results: RunResult[]): string {
  const out: string[] = [];
  const models = [...new Set(results.map(row))];
  const tasks = [...new Set(results.map((r) => r.task))];
  const wide = Math.max(34, ...models.map((m) => m.length + 1));
  const column = (m: string) => parseModelRef(m).id;
  const col = Math.max(19, ...models.map((m) => column(m).length + 2));
  out.push(`${pad('model', wide)} runs  pass   in tokens  out tokens  calls  tools  loop(w/r)  compactions`);
  for (const m of models) {
    const rs = results.filter((r) => row(r) === m);
    const pass = rs.filter((r) => r.pass).length;
    out.push(
      `${pad(m, wide)} ${pad(String(rs.length), 5)} ${pad(`${Math.round((100 * pass) / rs.length)}%`, 6)} ${pad(k(median(rs.map((r) => r.inputTokens))), 10)} ${pad(k(median(rs.map((r) => r.outputTokens))), 11)} ${pad(String(median(rs.map((r) => r.modelCalls))), 6)} ${pad(String(median(rs.map((r) => r.toolCalls))), 6)} ${pad(`${rs.reduce((a, r) => a + r.loopWarnings, 0)}/${rs.reduce((a, r) => a + r.loopRefusals, 0)}`, 10)} ${rs.reduce((a, r) => a + r.compactions, 0)}`
    );
  }

  out.push('', `${pad('task', 28)} ${models.map((m) => pad(column(m), col)).join('')}  (passed/runs, median calls)`);
  for (const t of tasks) {
    const cells = models.map((m) => {
      const rs = results.filter((r) => row(r) === m && r.task === t);

      return pad(rs.length ? `${rs.filter((r) => r.pass).length}/${rs.length}, ${median(rs.map((r) => r.modelCalls))} calls` : '-', col);
    });
    out.push(`${pad(t, 28)} ${cells.join('')}`);
  }

  const bad = results.filter((r) => !r.pass);
  if (bad.length) {
    out.push('', 'Failures:');
    for (const r of bad.slice(0, 20)) {
      out.push(`  ${r.task} on ${row(r)} #${r.rep} (${r.ended}): ${(r.error ?? r.detail).replace(/\s+/g, ' ').slice(0, 160)}`);
    }
  }

  return out.join('\n');
}
