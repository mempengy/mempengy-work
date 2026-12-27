/**
 * Measures huddles against a single agent on real models.
 *
 *   npx tsx tools/evals/huddle/cli.ts list
 *   npx tsx tools/evals/huddle/cli.ts run --model anthropic:claude-sonnet-5-5 [--task pricing-saas-tiers] [--setup solo,hub,threads] [--reps 1] [--judge anthropic:claude-sonnet-5-5] [--timeout-min 20]
 *   npx tsx tools/evals/huddle/cli.ts report tools/evals/results/huddle-a.jsonl [...] [--write tools/evals/huddle/RESULTS.md]
 *
 * Keys come from the environment, as for the code evals. Every run is appended to tools/evals/results/huddle-<time>.jsonl.
 * Real runs cost money: start with one model, one task, one repetition, and one setup.
 */
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { appModels } from '../code/models';
import { judgeRun, driftOf } from './judge';
import { resultsMarkdown, type JudgedRun } from './report';
import { runHuddle, SETUPS, type HuddleRun, type Setup } from './run';
import { HUDDLE_TASKS, type HuddleTask } from './tasks';

const here = import.meta.dirname;

function flags(argv: string[]) {
  const parsed: Record<string, string[]> = {};
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith('--')) {
      continue;
    }

    const name = argv[i].slice(2);
    const value = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : 'true';
    (parsed[name] ??= []).push(value);
  }

  return parsed;
}

function listTasks() {
  for (const task of HUDDLE_TASKS) {
    console.log(`${task.id.padEnd(28)} ${task.kind.padEnd(9)} ${task.about}`);
  }
}

function writeReport(rest: string[]) {
  const options = flags(rest);
  const files = rest.filter((arg, i) => !arg.startsWith('--') && rest[i - 1] !== '--write');
  if (!files.length) {
    throw new Error('Give one or more result files.');
  }

  const tag = (file: string) => (files.length > 1 ? `@${basename(file, '.jsonl')}` : '');
  const runs = files.flatMap((file) =>
    readFileSync(file, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((line) => {
        const judged = JSON.parse(line) as JudgedRun;

        return { ...judged, model: judged.model + tag(file) };
      })
  );
  const md = resultsMarkdown(runs, new Date().toISOString().slice(0, 10));
  console.log(md);
  if (options.write?.[0]) {
    writeFileSync(options.write[0], md);
  }
}

function parseRunFlags(rest: string[]) {
  const options = flags(rest);
  const models = options.model ?? [];
  if (!models.length) {
    throw new Error('Give at least one --model, like anthropic:claude-sonnet-5-5.');
  }

  const want = options.task;
  const tasks = want ? HUDDLE_TASKS.filter((task) => want.includes(task.id)) : HUDDLE_TASKS;
  if (!tasks.length) {
    throw new Error(`No such task. Known: ${HUDDLE_TASKS.map((task) => task.id).join(', ')}`);
  }

  const setups = (options.setup?.[0] ?? SETUPS.join(',')).split(',').map((setup) => setup.trim()) as Setup[];
  for (const setup of setups) {
    if (!SETUPS.includes(setup)) {
      throw new Error(`No such setup "${setup}". Known: ${SETUPS.join(', ')}`);
    }
  }

  const reps = Number(options.reps?.[0] ?? 1);
  const timeoutMs = Number(options['timeout-min']?.[0] ?? 20) * 60_000;
  // Judging is on by default with the run's own model; say so, since a model grading its own family is a bias to read against.
  const judgeId = options.judge?.[0] ?? models[0];

  return { models, tasks, setups, reps, timeoutMs, judgeId, isJudgeChosen: !!options.judge };
}

/** Adds the judge's scores, and for a huddle the drift, to a run that left a document. */
async function judgeResult(task: HuddleTask, run: HuddleRun, judge: Parameters<typeof judgeRun>[2]): Promise<JudgedRun> {
  const judged: JudgedRun = { ...run };
  if (run.ended !== 'error' && run.document) {
    judged.judge = await judgeRun(task, run, judge);
    // Drift is counted only for huddles, where members have something to drop.
    if (run.setup !== 'solo') {
      const drifts = await Promise.all(run.members.map((member) => driftOf(run, member.name, judge)));
      judged.drift = drifts.reduce((sum, drift) => sum + drift.dropped, 0);
    }
  }

  return judged;
}

async function runEvals(rest: string[]) {
  const { models, tasks, setups, reps, timeoutMs, judgeId, isJudgeChosen } = parseRunFlags(rest);
  const facts = await appModels([...new Set([...models, judgeId])]);
  mkdirSync(join(here, '..', 'results'), { recursive: true });
  const file = join(here, '..', 'results', `huddle-${new Date().toISOString().replace(/[:.]/g, '-')}.jsonl`);
  console.log(`Judging with ${judgeId}${isJudgeChosen ? '' : ' (the run model; pass --judge to change it)'}.`);
  const judge = await facts.resolveModel(judgeId);
  const all: JudgedRun[] = [];
  const repetitions: number[] = [];
  for (let rep = 0; rep < reps; rep++) {
    repetitions.push(rep);
  }

  const cases = models.flatMap((model) => tasks.flatMap((task) => setups.flatMap((setup) => repetitions.map((rep) => ({ model, task, setup, rep })))));
  for (const { model, task, setup, rep } of cases) {
    const run = await runHuddle(task, setup, { model, rep, resolveModel: facts.resolveModel, facts, timeoutMs });
    const judged = await judgeResult(task, run, judge);
    all.push(judged);
    appendFileSync(file, `${JSON.stringify(judged)}\n`);
    const score = judged.judge ? Math.round((100 * judged.judge.rubric.reduce((sum, entry) => sum + entry.score, 0)) / (2 * task.rubric.length)) : '-';
    console.log(
      `${run.ended.padEnd(8)} ${task.id}  ${model} [${setup}] #${rep}  score ${score}  ${run.seconds}s  ${run.modelCalls} calls  ${run.inputTokens}+${run.outputTokens} tokens${run.error ? `  ${run.error}` : ''}`
    );
  }

  console.log(`\n${resultsMarkdown(all, new Date().toISOString().slice(0, 10))}\nSaved to ${file}`);
  process.exit(0);
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  if (cmd === 'list') {
    listTasks();

    return;
  }

  if (cmd === 'report') {
    writeReport(rest);

    return;
  }

  if (cmd !== 'run') {
    console.log(
      'Usage: cli.ts run --model <provider:model> [--task <id>] [--setup solo,hub,threads] [--reps N] [--judge <provider:model>] | report <files> [--write <file>] | list'
    );
    process.exit(2);
  }

  await runEvals(rest);
}

main().catch((e) => {
  console.error(String(e?.message ?? e));
  process.exit(1);
});
