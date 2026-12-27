import type { RunResult } from './run';
import { parseModelRef } from '@mempengy/shared/model-ref';
import { HELPER_ROLES } from '@mempengy/shared/ipc/settings';
import { sumUsage } from './meter';
import { costOf, type Prices } from './prices';
import { formatPairedReport } from './comparison';

const median = (xs: number[]) => (xs.length ? [...xs].sort((left, right) => left - right)[Math.floor(xs.length / 2)] : 0);
const formatThousands = (value: number) => (value >= 1000 ? `${(value / 1000).toFixed(1)}k` : String(Math.round(value)));
const pad = (text: string, width: number) => text.padEnd(width);

/** A row is a model with the profile it ran with and the helpers' own models. */
function row(result: RunResult): string {
  const helpers = HELPER_ROLES.filter((role) => result.helpers?.[role]).map((role) => ` ${role}=${result.helpers![role]}`);

  return `${result.model}${result.profile ? ` [${result.profile}]` : ''}${helpers.join('')}`;
}

const dollars = (amount: number | undefined) => (amount === undefined ? '?' : `$${amount.toFixed(4)}`);

/** What all these runs cost, failures included, for each one that passed. */
function costPerPass(results: RunResult[], prices: Prices): string {
  const costs = results.map((result) => (result.usage ? costOf(result.usage, prices) : undefined));
  const passed = results.filter((result) => result.pass).length;
  if (costs.some((cost) => cost === undefined)) {
    return '?';
  }

  return passed ? dollars(costs.reduce<number>((sum, cost) => sum + cost!, 0) / passed) : '-';
}

/** Tokens, and cost when there are prices, of each model a row's runs called, added up over the runs. */
function modelLines(rows: string[], results: RunResult[], prices: Prices | undefined): string[] {
  const out: string[] = [];
  for (const name of rows) {
    const usages = results.filter((result) => row(result) === name).map((result) => result.usage ?? {});
    const ids = [...new Set(usages.flatMap((usage) => Object.keys(usage)))].sort();
    if (!ids.length) {
      continue;
    }

    out.push(`  ${name}`);
    for (const id of ids) {
      const total = sumUsage(usages.flatMap((usage) => (usage[id] ? [usage[id]] : [])));
      const cost = prices ? `, ${dollars(costOf({ [id]: total }, prices))}` : '';
      const missing = total.unreported ? `, ${total.unreported} calls without token counts` : '';
      out.push(
        `    ${id}: ${total.calls} calls, ${formatThousands(total.input)} in (${formatThousands(total.cached)} cached), ${formatThousands(total.output)} out${cost}${missing}`
      );
    }
  }

  return out.length ? ['', 'Tokens by model, all runs:', ...out] : [];
}

/**
 * One line per model and profile, then one per task for each: how often it passed and what a run cost. Medians, since a stuck run is a long tail.
 * With prices, also what each passed task cost.
 */
export function summarize(results: RunResult[], prices?: Prices): string {
  const out: string[] = [];
  const models = [...new Set(results.map(row))];
  const tasks = [...new Set(results.map((result) => result.task))];
  const wide = Math.max(34, ...models.map((model) => model.length + 1));
  const column = (model: string) => parseModelRef(model).id;
  const col = Math.max(19, ...models.map((model) => column(model).length + 2));
  out.push(`${pad('model', wide)} runs  pass   in tokens  out tokens  calls  tools  loop(w/r)  compactions  seconds${prices ? '  cost/pass' : ''}`);
  for (const model of models) {
    const rs = results.filter((result) => row(result) === model);
    const pass = rs.filter((result) => result.pass).length;
    out.push(
      `${pad(model, wide)} ${pad(String(rs.length), 5)} ${pad(`${Math.round((100 * pass) / rs.length)}%`, 6)} ${pad(formatThousands(median(rs.map((result) => result.inputTokens))), 10)} ${pad(formatThousands(median(rs.map((result) => result.outputTokens))), 11)} ${pad(String(median(rs.map((result) => result.modelCalls))), 6)} ${pad(String(median(rs.map((result) => result.toolCalls))), 6)} ${pad(`${rs.reduce((sum, result) => sum + result.loopWarnings, 0)}/${rs.reduce((sum, result) => sum + result.loopRefusals, 0)}`, 10)} ${pad(String(rs.reduce((sum, result) => sum + result.compactions, 0)), 12)} ${pad(String(median(rs.map((result) => result.seconds))), 8)}${prices ? ` ${costPerPass(rs, prices)}` : ''}`.trimEnd()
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

  out.push(...modelLines(models, results, prices));

  const bad = results.filter((result) => !result.pass);
  if (bad.length) {
    out.push('', 'Failures:');
    for (const result of bad.slice(0, 20)) {
      out.push(`  ${result.task} on ${row(result)} #${result.rep} (${result.ended}): ${(result.error ?? result.detail).replace(/\s+/g, ' ').slice(0, 160)}`);
    }
  }

  const summary = out.join('\n');
  const paired = formatPairedReport(results);

  return paired ? `${summary}\n\n${paired}` : summary;
}
