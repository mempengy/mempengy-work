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

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const round1 = (n: number) => Math.round(n * 10) / 10;

/** The 0 to 100 score: the rubric points, each worth 0, 1 or 2, as a share of the most a run could score. */
export function scoreOf(run: JudgedRun): number {
  if (!run.judge) {
    return 0;
  }

  const task = HUDDLE_TASKS.find((t) => t.id === run.task);
  const max = 2 * (task?.rubric.length ?? run.judge.rubric.length);

  return (100 * run.judge.rubric.reduce((a, r) => a + r.score, 0)) / max;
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
    const rs = runs.filter((r) => r.setup === setup && r.judge);
    const traps = rs.flatMap((r) => r.judge!.traps);
    const tokens = mean(rs.map((r) => r.inputTokens + r.outputTokens));
    const score = mean(rs.map(scoreOf));

    return {
      setup,
      runs: rs.length,
      score: round1(score),
      trapsCaught: traps.length ? round1((100 * traps.filter((t) => t.caught).length) / traps.length) : 0,
      openDisagreements: round1(mean(rs.map((r) => r.judge!.openDisagreements))),
      drift: round1(mean(rs.map((r) => r.drift ?? 0))),
      tokens: Math.round(tokens),
      scorePer100k: tokens ? round1(score / (tokens / 100_000)) : 0,
      minutes: round1(mean(rs.map((r) => r.seconds)) / 60)
    };
  });
}

/** The results file as markdown: one table per model. */
export function resultsMarkdown(runs: JudgedRun[], date: string): string {
  const out = [`# Huddle evals`, '', `Written ${date}. Scores come from a judge model that did not see which setup made each result.`, ''];
  const models = [...new Set(runs.map((r) => r.model))];
  if (!models.length) {
    out.push('No judged runs yet.');
  }

  for (const model of models) {
    const rs = runs.filter((r) => r.model === model);
    out.push(`## ${model}`, '', `Runs: ${rs.length} (${rs.filter((r) => r.judge).length} judged), tasks: ${[...new Set(rs.map((r) => r.task))].length}.`, '');
    out.push(
      '| Setup | Runs | Mean score (0-100) | Traps caught | Open disagreements | Drift (per run) | Mean tokens | Score per 100k tokens | Mean minutes |'
    );
    out.push('| --- | --- | --- | --- | --- | --- | --- | --- | --- |');
    for (const r of rowsFor(rs)) {
      out.push(
        `| ${r.setup} | ${r.runs} | ${r.score} | ${r.trapsCaught}% | ${r.openDisagreements} | ${r.drift} | ${r.tokens} | ${r.scorePer100k} | ${r.minutes} |`
      );
    }

    out.push('');
  }

  return out.join('\n');
}
