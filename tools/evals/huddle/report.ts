import type { HuddleRun, Setup } from './run';
import { SETUPS } from './run';
import type { JudgeResult } from './judge';
import { HUDDLE_TASKS } from './tasks';

/** A run after judging. Runs that were not judged have no score and are left out of the table. */
export interface JudgedRun extends HuddleRun {
  judge?: JudgeResult;
  /** Positions dropped without evidence, summed over the members. */
  drift?: number;
}

const mean = (xs: number[]) => (xs.length ? xs.reduce((sum, value) => sum + value, 0) / xs.length : 0);
const round1 = (value: number) => Math.round(value * 10) / 10;

/** The 0 to 100 score: the rubric points, each worth 0, 1 or 2, as a share of the most a run could score. */
export function scoreOf(run: JudgedRun): number {
  if (!run.judge) {
    return 0;
  }

  const task = HUDDLE_TASKS.find((task) => task.id === run.task);
  const max = 2 * (task?.rubric.length ?? run.judge.rubric.length);

  return (100 * run.judge.rubric.reduce((sum, entry) => sum + entry.score, 0)) / max;
}

export interface SetupRow {
  setup: Setup;
  runs: number;
  score: number;
  trapsCaught: number;
  openDisagreements: number;
  drift: number;
  tokens: number;
  scorePer100k: number;
  minutes: number;
}

/** One row per setup, for the runs of one model. Only judged runs count, so an unjudged run cannot pass for a good one. */
export function rowsFor(runs: JudgedRun[]): SetupRow[] {
  return SETUPS.map((setup) => {
    const rs = runs.filter((run) => run.setup === setup && run.judge);
    const traps = rs.flatMap((run) => run.judge!.traps);
    const tokens = mean(rs.map((run) => run.inputTokens + run.outputTokens));
    const score = mean(rs.map(scoreOf));

    return {
      setup,
      runs: rs.length,
      score: round1(score),
      trapsCaught: traps.length ? round1((100 * traps.filter((trap) => trap.caught).length) / traps.length) : 0,
      openDisagreements: round1(mean(rs.map((run) => run.judge!.openDisagreements))),
      drift: round1(mean(rs.map((run) => run.drift ?? 0))),
      tokens: Math.round(tokens),
      scorePer100k: tokens ? round1(score / (tokens / 100_000)) : 0,
      minutes: round1(mean(rs.map((run) => run.seconds)) / 60)
    };
  });
}

/** The results file as markdown: one table per model. */
export function resultsMarkdown(runs: JudgedRun[], date: string): string {
  const out = [`# Huddle evals`, '', `Written ${date}. Scores come from a judge model that did not see which setup made each result.`, ''];
  const models = [...new Set(runs.map((run) => run.model))];
  if (!models.length) {
    out.push('No judged runs yet.');
  }

  for (const model of models) {
    const rs = runs.filter((run) => run.model === model);
    out.push(
      `## ${model}`,
      '',
      `Runs: ${rs.length} (${rs.filter((run) => run.judge).length} judged), tasks: ${[...new Set(rs.map((run) => run.task))].length}.`,
      ''
    );
    out.push(
      '| Setup | Runs | Mean score (0-100) | Traps caught | Open disagreements | Drift (per run) | Mean tokens | Score per 100k tokens | Mean minutes |'
    );
    out.push('| --- | --- | --- | --- | --- | --- | --- | --- | --- |');
    for (const row of rowsFor(rs)) {
      out.push(
        `| ${row.setup} | ${row.runs} | ${row.score} | ${row.trapsCaught}% | ${row.openDisagreements} | ${row.drift} | ${row.tokens} | ${row.scorePer100k} | ${row.minutes} |`
      );
    }

    out.push('');
  }

  return out.join('\n');
}
