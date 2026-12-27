/**
 * Measures the code agent on real models.
 *
 *   npx tsx tools/evals/code/cli.ts run --model anthropic:claude-sonnet-5-5 [--model openai:gpt-5] [--task fix-off-by-one] [--reps 3] [--profile base] [--keep]
 *     [--explore <model>] [--research <model>] [--quick <model>] [--prices prices.json]
 *   npx tsx tools/evals/code/cli.ts report tools/evals/results/a.jsonl [tools/evals/results/b.jsonl ...] [--prices prices.json]
 *   npx tsx tools/evals/code/cli.ts list
 *
 * Keys come from the environment (ANTHROPIC_API_KEY, OPENAI_API_KEY, GOOGLE_API_KEY, OPENROUTER_API_KEY,
 * OPENCODE_API_KEY, OPENCODE_GO_API_KEY); ollama needs none.
 * Every run is appended to tools/evals/results/<time>.jsonl, so two runs (before and after a change) can be put side by side with `report`.
 * Runs cost money: start with one model, one task, one rep.
 */
import { readFileSync, appendFileSync, mkdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import { PROFILES, profileById, type ModelProfile } from '@mempengy/core/agent/profiles';
import { appModels } from './models';
import { runTask, type RunResult } from './run';
import { summarize } from './report';
import { readPrices } from './prices';
import { HELPER_ROLES, type HelperModels } from '@mempengy/shared/ipc/settings';
import { TASKS } from './tasks';
import { HELD_OUT_TASKS } from './held-out';
import { CANDIDATES, pairedCases, selectCandidate, type EvalArm, type EvalCandidate } from './candidates';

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

function listTasks(heldOut = false) {
  const tasks = heldOut ? HELD_OUT_TASKS : TASKS;
  for (const task of tasks) {
    console.log(`${task.id.padEnd(28)} ${task.about}`);
  }
}

function printReport(rest: string[]) {
  const priceFile = flags(rest).prices?.[0];
  const files = rest.filter((arg, index) => !arg.startsWith('--') && rest[index - 1] !== '--prices');
  if (!files.length) {
    throw new Error('Give one or more result files.');
  }

  // Keep ordinary historical files as separate rows while allowing paired arms from separate files to match.
  const tag = (file: string) => (files.length > 1 ? `@${basename(file, '.jsonl')}` : '');
  const parsed = files.flatMap((file) =>
    readFileSync(file, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((line) => ({ file, result: JSON.parse(line) as RunResult }))
  );
  console.log(
    summarize(
      parsed.map(({ file, result }) => ({
        ...result,
        model: result.candidate && result.arm ? result.model : result.model + tag(file)
      })),
      priceFile ? readPrices(priceFile) : undefined
    )
  );
}

/** "auto" is the model's own profile, so `--profile auto --profile base` puts the two side by side. */
function profilesNamed(ids: string[]) {
  return ids.map((id) => {
    if (id === 'auto') {
      return undefined;
    }

    const found = profileById(id);
    if (!found) {
      throw new Error(`No such profile "${id}". Known: auto, ${[...PROFILES.map((profile) => profile.id), 'base'].join(', ')}`);
    }

    return found;
  });
}

function candidateNamed(options: Record<string, string[]>) {
  if ((options.candidate?.length ?? 0) > 1) {
    throw new Error('Use one --candidate <id> per paired run.');
  }

  return selectCandidate(options.candidate?.[0], options.profile ?? [], CANDIDATES);
}

function selectedTasks(want: string[] | undefined, heldOut: string[] | undefined) {
  if (want && heldOut) {
    throw new Error('Use either --task or --held-out, not both.');
  }

  if (!want && !heldOut) {
    return TASKS;
  }

  const taskCatalog = heldOut ? HELD_OUT_TASKS : TASKS;
  const ids = want ?? heldOut ?? [];
  const tasks = taskCatalog.filter((task) => ids.includes(task.id));
  if (!tasks.length) {
    throw new Error(`No such ${heldOut ? 'held-out ' : ''}task. Known: ${taskCatalog.map((task) => task.id).join(', ')}`);
  }

  return tasks;
}

function parseRunFlags(rest: string[]) {
  const options = flags(rest);
  const models = options.model ?? [];
  if (!models.length) {
    throw new Error('Give at least one --model, like anthropic:claude-sonnet-5-5.');
  }

  const want = options.task;
  const heldOut = options['held-out'];

  const tasks = selectedTasks(want, heldOut);

  const reps = Number(options.reps?.[0] ?? 1);
  const candidate = candidateNamed(options);
  const profiles = profilesNamed(options.profile ?? ['auto']);

  const helpers: Partial<HelperModels> = {};
  for (const role of HELPER_ROLES) {
    const id = options[role]?.[0];
    if (id) {
      helpers[role] = id;
    }
  }

  // Read before any run, so a mistake in the file does not surface after the money is spent.
  const prices = options.prices ? readPrices(options.prices[0]) : undefined;

  return {
    models,
    tasks,
    reps,
    profiles,
    candidate,
    keep: options.keep?.[0] === 'true',
    helperModels: Object.keys(helpers).length ? helpers : undefined,
    prices
  };
}

async function runEvals(rest: string[]) {
  const { models, tasks, reps, profiles, candidate, keep, helperModels, prices } = parseRunFlags(rest);
  const facts = await appModels([...models, ...Object.values(helperModels ?? {})]);
  mkdirSync(join(here, '..', 'results'), { recursive: true });
  const file = join(here, '..', 'results', `${new Date().toISOString().replace(/[:.]/g, '-')}.jsonl`);
  const all: RunResult[] = [];
  const repetitions: number[] = [];
  for (let rep = 0; rep < reps; rep++) {
    repetitions.push(rep);
  }

  const cases: Array<{ model: string; task: (typeof tasks)[number]; rep: number; profile?: ModelProfile; candidate?: EvalCandidate; arm?: EvalArm }> = candidate
    ? pairedCases(models, tasks, repetitions).map((item) => ({ ...item, profile: undefined, candidate }))
    : models.flatMap((model) => profiles.flatMap((profile) => tasks.flatMap((task) => repetitions.map((rep) => ({ model, profile, task, rep })))));
  for (const { model, profile, task, rep, candidate: pairedCandidate, arm } of cases) {
    const result = await runTask(task, {
      model,
      helperModels,
      rep,
      profile,
      ...(pairedCandidate ? { candidate: pairedCandidate, arm } : {}),
      facts,
      resolveModel: facts.resolveModel,
      keep
    });
    all.push(result);
    appendFileSync(file, `${JSON.stringify(result)}\n`);
    console.log(
      `${result.pass ? 'PASS' : 'FAIL'}  ${task.id}  ${model} [${result.profile}]${result.arm ? ` ${result.arm}:${result.candidate}` : ''} #${rep}  ${result.seconds}s  ${result.modelCalls} calls  ${result.inputTokens}+${result.outputTokens} tokens  ${result.ended}${result.pass ? '' : `  ${(result.error ?? result.detail).replace(/\s+/g, ' ').slice(0, 120)}`}`
    );
    if (result.folder) {
      console.log(`      kept ${result.folder}`);
    }
  }

  console.log(`\n${summarize(all, prices)}\n\nSaved to ${file}`);
  process.exit(0);
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  if (cmd === 'list') {
    listTasks(rest.includes('--held-out'));

    return;
  }

  if (cmd === 'report') {
    printReport(rest);

    return;
  }

  if (cmd !== 'run') {
    console.log(
      'Usage: cli.ts run --model <provider:model> [--task <id>] [--reps N] [--profile <id> | --candidate <id>] [--keep] [--explore|--research|--quick <p:m>] [--prices <file>] | report <files> [--prices <file>] | list'
    );
    process.exit(2);
  }

  await runEvals(rest);
}

main().catch((e) => {
  console.error(String(e?.message ?? e));
  process.exit(1);
});
