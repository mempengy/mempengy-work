/**
 * Measures how often the facilitator asks clarifying questions before it proposes a Huddle session.
 *
 *   npx tsx tools/evals/huddle/scope-cli.ts --model anthropic:claude-sonnet-5-5 [--task open-digital-employee] [--reps 3] [--parallel 4]
 *
 * Keys come from the environment, as for the other evals. Every run is appended to tools/evals/results/scope-<time>.jsonl. Runs cost money.
 */
import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { appModels } from '../code/models';
import { runScope, scopeSummary, type ScopeRun } from './scope';
import { SCOPE_TASKS } from './scope-tasks';

async function main() {
  const { values } = parseArgs({
    options: {
      model: { type: 'string' },
      task: { type: 'string', multiple: true },
      reps: { type: 'string', default: '3' },
      parallel: { type: 'string', default: '4' }
    }
  });
  const { model } = values;
  if (!model) {
    throw new Error('Give a --model, like anthropic:claude-sonnet-5-5.');
  }

  const tasks = values.task ? SCOPE_TASKS.filter((task) => values.task?.includes(task.id)) : SCOPE_TASKS;
  const reps = Number(values.reps);
  const parallel = Number(values.parallel);
  if (!tasks.length || !(reps >= 1) || !(parallel >= 1)) {
    throw new Error(`Give --reps and --parallel of at least 1, and a --task from: ${SCOPE_TASKS.map((task) => task.id).join(', ')}`);
  }

  const facts = await appModels([model]);
  const resultsFolder = join(import.meta.dirname, '..', 'results');
  mkdirSync(resultsFolder, { recursive: true });
  const file = join(resultsFolder, `scope-${new Date().toISOString().replace(/[:.]/g, '-')}.jsonl`);
  const waiting = tasks.flatMap((task) => [true, false].flatMap((isHuddleMode) => Array.from({ length: reps }, () => ({ task, isHuddleMode }))));
  const runs: ScopeRun[] = [];

  const work = async () => {
    for (let next = waiting.shift(); next; next = waiting.shift()) {
      const run = await runScope(next.task, { model, resolveModel: facts.resolveModel, facts, isHuddleMode: next.isHuddleMode });
      runs.push(run);
      appendFileSync(file, `${JSON.stringify(run)}\n`);
      console.log(
        `${run.ended.padEnd(11)} ${run.task.padEnd(26)} mode ${run.isHuddleMode ? 'on ' : 'off'}  ${run.rounds.length} rounds  ${run.inputTokens}+${run.outputTokens} tokens${run.error ? `  ${run.error}` : ''}`
      );
    }
  };

  await Promise.all(Array.from({ length: parallel }, work));
  console.log(`\n${scopeSummary(runs)}\nSaved to ${file}`);
  process.exit(0);
}

main().catch((e) => {
  console.error(String(e?.message ?? e));
  process.exit(1);
});
