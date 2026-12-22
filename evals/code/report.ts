import type { RunResult } from './run';
import { parseModelRef } from '../../src/shared/model-ref';

const median = (xs: number[]) => (xs.length ? [...xs].sort((left, right) => left - right)[Math.floor(xs.length / 2)] : 0);
const formatThousands = (value: number) => (value >= 1000 ? `${(value / 1000).toFixed(1)}k` : String(Math.round(value)));
const pad = (text: string, width: number) => text.padEnd(width);

/** A row is a model with the profile it ran with. */
const row = (result: RunResult) => (result.profile ? `${result.model} [${result.profile}]` : result.model);

/** One line per model and profile, then one per task for each: how often it passed and what a run cost. Medians, since a stuck run is a long tail. */
export function summarize(results: RunResult[]): string {
  const out: string[] = [];
  const models = [...new Set(results.map(row))];
  const tasks = [...new Set(results.map((result) => result.task))];
  const wide = Math.max(34, ...models.map((model) => model.length + 1));
  const column = (model: string) => parseModelRef(model).id;
  const col = Math.max(19, ...models.map((model) => column(model).length + 2));
  out.push(`${pad('model', wide)} runs  pass   in tokens  out tokens  calls  tools  loop(w/r)  compactions`);
  for (const model of models) {
    const rs = results.filter((result) => row(result) === model);
    const pass = rs.filter((result) => result.pass).length;
    out.push(
      `${pad(model, wide)} ${pad(String(rs.length), 5)} ${pad(`${Math.round((100 * pass) / rs.length)}%`, 6)} ${pad(formatThousands(median(rs.map((result) => result.inputTokens))), 10)} ${pad(formatThousands(median(rs.map((result) => result.outputTokens))), 11)} ${pad(String(median(rs.map((result) => result.modelCalls))), 6)} ${pad(String(median(rs.map((result) => result.toolCalls))), 6)} ${pad(`${rs.reduce((sum, result) => sum + result.loopWarnings, 0)}/${rs.reduce((sum, result) => sum + result.loopRefusals, 0)}`, 10)} ${rs.reduce((sum, result) => sum + result.compactions, 0)}`
    );
  }

  out.push('', `${pad('task', 28)} ${models.map((model) => pad(column(model), col)).join('')}  (passed/runs, median calls)`);
  for (const task of tasks) {
    const cells = models.map((model) => {
      const rs = results.filter((result) => row(result) === model && result.task === task);

      return pad(rs.length ? `${rs.filter((result) => result.pass).length}/${rs.length}, ${median(rs.map((result) => result.modelCalls))} calls` : '-', col);
    });
    out.push(`${pad(task, 28)} ${cells.join('')}`);
  }

  const bad = results.filter((result) => !result.pass);
  if (bad.length) {
    out.push('', 'Failures:');
    for (const result of bad.slice(0, 20)) {
      out.push(`  ${result.task} on ${row(result)} #${result.rep} (${result.ended}): ${(result.error ?? result.detail).replace(/\s+/g, ' ').slice(0, 160)}`);
    }
  }

  return out.join('\n');
}
