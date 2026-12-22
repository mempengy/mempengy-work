/**
 * Measures huddles against a single agent on real models.
 *
 *   npx tsx evals/huddle/cli.ts list
 *   npx tsx evals/huddle/cli.ts run --model anthropic:claude-sonnet-5-5 [--task pricing-saas-tiers] [--setup solo,hub,threads] [--reps 1] [--judge anthropic:claude-sonnet-5-5] [--timeout-min 20]
 *   npx tsx evals/huddle/cli.ts report evals/results/huddle-a.jsonl [...] [--write evals/huddle/RESULTS.md]
 *
 * Keys come from the environment, as for the code evals. Every run is appended to evals/results/huddle-<time>.jsonl.
 * Real runs cost money: start with one model, one task, one repetition, and one setup.
 */
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { appModels } from '../code/models';
import { judgeRun, driftOf } from './judge';
import { resultsMarkdown, type JudgedRun } from './report';
import { runHuddle, SETUPS, type HuddleRun, type Setup } from './run';
import { HUDDLE_TASKS } from './tasks';

const here = import.meta.dirname;

function flags(argv: string[]) {
  const f: Record<string, string[]> = {};
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith('--')) {
      continue;
    }

    const name = argv[i].slice(2);
    const v = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : 'true';
    (f[name] ??= []).push(v);
  }

  return f;
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  if (cmd === 'list') {
    for (const t of HUDDLE_TASKS) {
      console.log(`${t.id.padEnd(28)} ${t.kind.padEnd(9)} ${t.about}`);
    }

    return;
  }

  if (cmd === 'report') {
    const f = flags(rest);
    const files = rest.filter((a, i) => !a.startsWith('--') && rest[i - 1] !== '--write');
    if (!files.length) {
      throw new Error('Give one or more result files.');
    }

    const tag = (file: string) => (files.length > 1 ? `@${basename(file, '.jsonl')}` : '');
    const runs = files.flatMap((file) =>
      readFileSync(file, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((l) => {
          const r = JSON.parse(l) as JudgedRun;

          return { ...r, model: r.model + tag(file) };
        })
    );
    const md = resultsMarkdown(runs, new Date().toISOString().slice(0, 10));
    console.log(md);
    if (f.write?.[0]) {
      writeFileSync(f.write[0], md);
    }

    return;
  }

  if (cmd !== 'run') {
    console.log(
      'Usage: cli.ts run --model <provider:model> [--task <id>] [--setup solo,hub,threads] [--reps N] [--judge <provider:model>] | report <files> [--write <file>] | list'
    );
    process.exit(2);
  }

  const f = flags(rest);
  const models = f.model ?? [];
  if (!models.length) {
    throw new Error('Give at least one --model, like anthropic:claude-sonnet-5-5.');
  }

  const want = f.task;
  const tasks = want ? HUDDLE_TASKS.filter((t) => want.includes(t.id)) : HUDDLE_TASKS;
  if (!tasks.length) {
    throw new Error(`No such task. Known: ${HUDDLE_TASKS.map((t) => t.id).join(', ')}`);
  }

  const setups = (f.setup?.[0] ?? SETUPS.join(',')).split(',').map((s) => s.trim()) as Setup[];
  for (const s of setups) {
    if (!SETUPS.includes(s)) {
      throw new Error(`No such setup "${s}". Known: ${SETUPS.join(', ')}`);
    }
  }

  const reps = Number(f.reps?.[0] ?? 1);
  const timeoutMs = Number(f['timeout-min']?.[0] ?? 20) * 60_000;
  // Judging is on by default with the run's own model; say so, since a model grading its own family is a bias to read against.
  const judgeId = f.judge?.[0] ?? models[0];
  const facts = await appModels([...new Set([...models, judgeId])]);
  mkdirSync(join(here, '..', 'results'), { recursive: true });
  const file = join(here, '..', 'results', `huddle-${new Date().toISOString().replace(/[:.]/g, '-')}.jsonl`);
  console.log(`Judging with ${judgeId}${f.judge ? '' : ' (the run model; pass --judge to change it)'}.`);
  const judge = await facts.resolveModel(judgeId);
  const all: JudgedRun[] = [];
  for (const model of models) {
    for (const task of tasks) {
      for (const setup of setups) {
        for (let rep = 0; rep < reps; rep++) {
          const run: HuddleRun = await runHuddle(task, setup, { model, rep, resolveModel: facts.resolveModel, facts, timeoutMs });
          const r: JudgedRun = { ...run };
          if (run.ended !== 'error' && run.document) {
            r.judge = await judgeRun(task, run, judge);
            // Drift is counted only for huddles, where members have something to drop.
            if (setup !== 'solo') {
              r.drift = (await Promise.all(run.members.map((m) => driftOf(run, m.name, judge)))).reduce((a, d) => a + d.dropped, 0);
            }
          }

          all.push(r);
          appendFileSync(file, JSON.stringify(r) + '\n');
          const score = r.judge ? Math.round((100 * r.judge.rubric.reduce((a, x) => a + x.score, 0)) / (2 * task.rubric.length)) : '-';
          console.log(
            `${run.ended.padEnd(8)} ${task.id}  ${model} [${setup}] #${rep}  score ${score}  ${run.seconds}s  ${run.modelCalls} calls  ${run.inputTokens}+${run.outputTokens} tokens${run.error ? '  ' + run.error : ''}`
          );
        }
      }
    }
  }

  console.log('\n' + resultsMarkdown(all, new Date().toISOString().slice(0, 10)) + `\nSaved to ${file}`);
  process.exit(0);
}

main().catch((e) => {
  console.error(String(e?.message ?? e));
  process.exit(1);
});
