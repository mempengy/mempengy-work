import type { RunResult } from './run';

type PairedResult = RunResult & { candidate: string; arm: 'control' | 'candidate' };

interface PairKey {
  model: string;
  profile: string;
  helpers: string;
  fixtureVersion: string;
  task: string;
  rep: number;
  cohort: string;
  candidate: string;
}

export interface PairOutcome {
  key: PairKey;
  control?: PairedResult;
  candidate?: PairedResult;
  issue?: 'missing control' | 'missing candidate' | 'duplicate control' | 'duplicate candidate' | 'mismatched pair';
}

export interface PairedSummary {
  candidate: string;
  model: string;
  profile: string;
  helpers: string;
  fixtureVersion: string;
  cohort: string;
  pairs: number;
  candidateOnly: number;
  controlOnly: number;
  bothPassed: number;
  bothFailed: number;
  taskCounts: Array<{ task: string; controlPasses: number; candidatePasses: number; runs: number }>;
  controlMedianMs?: number;
  candidateMedianMs?: number;
  controlP95Ms?: number;
  candidateP95Ms?: number;
  p95Descriptive: boolean;
  allAttemptMs: { control: number; candidate: number };
  tokensPerSuccess: { control?: number; candidate?: number };
}

function helperKey(result: RunResult): string {
  return JSON.stringify(Object.entries(result.helpers ?? {}).sort(([left], [right]) => left.localeCompare(right)));
}

/** Cache-read telemetry is the only available warm/cold signal; absent older telemetry stays its own cohort. */
function cacheCohort(result: RunResult): string {
  if (!result.usage || Object.values(result.usage).some((usage) => usage.unreported > 0)) {
    return 'unknown-cache-state';
  }

  return result.cachedTokens > 0 ? 'warm-cache' : 'cold-cache';
}

function pairKey(result: PairedResult): PairKey {
  return {
    model: result.model,
    profile: result.profile ?? 'legacy-profile-unknown',
    helpers: helperKey(result),
    fixtureVersion: result.fixtureVersion ?? 'legacy-fixture-unknown',
    task: result.task,
    rep: result.rep,
    cohort: cacheCohort(result),
    candidate: result.candidate
  };
}

function keyString(key: PairKey): string {
  return JSON.stringify(key);
}

function roughKey(key: PairKey): string {
  return JSON.stringify({ model: key.model, task: key.task, rep: key.rep, candidate: key.candidate });
}

function markMismatchedOutcomes(outcomes: PairOutcome[]): void {
  if (!outcomes.some((outcome) => outcome.control) || !outcomes.some((outcome) => outcome.candidate) || outcomes.length < 2) {
    return;
  }

  for (const outcome of outcomes) {
    if (outcome.issue === 'missing control' || outcome.issue === 'missing candidate') {
      outcome.issue = 'mismatched pair';
    }
  }
}

export function matchPairs(results: RunResult[]): PairOutcome[] {
  const grouped = new Map<string, { key: PairKey; control: PairedResult[]; candidate: PairedResult[] }>();
  const paired = results.filter((result): result is PairedResult => Boolean(result.candidate && result.arm));
  for (const result of paired) {
    const key = pairKey(result);
    const serialized = keyString(key);
    const group = grouped.get(serialized) ?? { key, control: [], candidate: [] };
    group[result.arm].push(result);
    grouped.set(serialized, group);
  }

  const outcomes: PairOutcome[] = [...grouped.values()].map((group) => {
    if (group.control.length > 1) {
      return { key: group.key, issue: 'duplicate control' };
    }

    if (group.candidate.length > 1) {
      return { key: group.key, issue: 'duplicate candidate' };
    }

    if (group.control.length === 1 && group.candidate.length === 1) {
      return { key: group.key, control: group.control[0], candidate: group.candidate[0] };
    }

    return {
      key: group.key,
      ...(group.control[0] ? { control: group.control[0] } : {}),
      ...(group.candidate[0] ? { candidate: group.candidate[0] } : {}),
      issue: group.control.length ? 'missing candidate' : 'missing control'
    };
  });

  const rough = new Map<string, PairOutcome[]>();
  for (const outcome of outcomes) {
    const key = roughKey(outcome.key);
    rough.set(key, [...(rough.get(key) ?? []), outcome]);
  }

  for (const candidates of rough.values()) {
    markMismatchedOutcomes(candidates);
  }

  return outcomes;
}

function median(values: number[]): number | undefined {
  if (!values.length) {
    return undefined;
  }

  const ordered = [...values].sort((left, right) => left - right);
  const middle = Math.floor(ordered.length / 2);

  return ordered.length % 2 ? ordered[middle] : (ordered[middle - 1] + ordered[middle]) / 2;
}

function p95(values: number[]): number | undefined {
  if (!values.length) {
    return undefined;
  }

  return [...values].sort((left, right) => left - right)[Math.ceil(values.length * 0.95) - 1];
}

function wallMs(result: RunResult): number {
  return result.wallTimeMs ?? result.seconds * 1000;
}

function tokenRate(results: PairedResult[]): number | undefined {
  if (!results.length || results.some((result) => !result.usage || Object.values(result.usage).some((usage) => usage.unreported > 0))) {
    return undefined;
  }

  const successes = results.filter((result) => result.pass).length;
  if (!successes) {
    return undefined;
  }

  const tokens = results.reduce((total, result) => total + Object.values(result.usage ?? {}).reduce((sum, usage) => sum + usage.input + usage.output, 0), 0);

  return tokens / successes;
}

export function pairedSummaries(results: RunResult[]): PairedSummary[] {
  const pairs = matchPairs(results).filter((pair) => pair.control && pair.candidate && !pair.issue);
  const cohorts = new Map<string, PairOutcome[]>();
  for (const pair of pairs) {
    const groupKey = JSON.stringify([pair.key.candidate, pair.key.model, pair.key.profile, pair.key.helpers, pair.key.fixtureVersion, pair.key.cohort]);
    cohorts.set(groupKey, [...(cohorts.get(groupKey) ?? []), pair]);
  }

  return [...cohorts.values()].map((group) => {
    const first = group[0];
    const control = group.map((pair) => pair.control!);
    const candidate = group.map((pair) => pair.candidate!);
    const both = group.filter((pair) => pair.control!.pass && pair.candidate!.pass);
    const controlTimes = both.map((pair) => wallMs(pair.control!));
    const candidateTimes = both.map((pair) => wallMs(pair.candidate!));
    const tasks = [...new Set(group.map((pair) => pair.key.task))].sort();

    return {
      candidate: first.key.candidate,
      model: first.key.model,
      profile: first.key.profile,
      helpers: first.key.helpers,
      fixtureVersion: first.key.fixtureVersion,
      cohort: first.key.cohort,
      pairs: group.length,
      candidateOnly: group.filter((pair) => !pair.control!.pass && pair.candidate!.pass).length,
      controlOnly: group.filter((pair) => pair.control!.pass && !pair.candidate!.pass).length,
      bothPassed: both.length,
      bothFailed: group.filter((pair) => !pair.control!.pass && !pair.candidate!.pass).length,
      taskCounts: tasks.map((task) => {
        const taskPairs = group.filter((pair) => pair.key.task === task);

        return {
          task,
          controlPasses: taskPairs.filter((pair) => pair.control!.pass).length,
          candidatePasses: taskPairs.filter((pair) => pair.candidate!.pass).length,
          runs: taskPairs.length
        };
      }),
      ...(median(controlTimes) === undefined ? {} : { controlMedianMs: median(controlTimes) }),
      ...(median(candidateTimes) === undefined ? {} : { candidateMedianMs: median(candidateTimes) }),
      ...(p95(controlTimes) === undefined ? {} : { controlP95Ms: p95(controlTimes) }),
      ...(p95(candidateTimes) === undefined ? {} : { candidateP95Ms: p95(candidateTimes) }),
      p95Descriptive: both.length < 20,
      allAttemptMs: {
        control: control.reduce((sum, result) => sum + wallMs(result), 0),
        candidate: candidate.reduce((sum, result) => sum + wallMs(result), 0)
      },
      tokensPerSuccess: { control: tokenRate(control), candidate: tokenRate(candidate) }
    };
  });
}

export function formatPairedReport(results: RunResult[]): string {
  const pairedResults = results.filter((result) => result.candidate && result.arm);
  if (!pairedResults.length) {
    return '';
  }

  const lines = ['Paired candidate comparison:'];
  const outcomes = matchPairs(results);
  const summaries = pairedSummaries(results);
  for (const summary of summaries) {
    lines.push(
      `  ${summary.candidate} on ${summary.model} [${summary.profile}; helpers=${summary.helpers}; fixture=${summary.fixtureVersion}; ${summary.cohort}]: ${summary.pairs} pairs; candidate-only ${summary.candidateOnly}, control-only ${summary.controlOnly}, both passed ${summary.bothPassed}, both failed ${summary.bothFailed}`
    );
    for (const task of summary.taskCounts) {
      lines.push(`    ${task.task}: control ${task.controlPasses}/${task.runs}, candidate ${task.candidatePasses}/${task.runs}`);
    }

    const p95Label = summary.p95Descriptive ? ' descriptive' : '';
    const controlTiming =
      summary.controlMedianMs === undefined
        ? 'n/a'
        : `${summary.controlMedianMs.toFixed(0)} ms median, ${summary.controlP95Ms?.toFixed(0)} ms p95${p95Label} (n=${summary.bothPassed})`;
    const candidateTiming =
      summary.candidateMedianMs === undefined
        ? 'n/a'
        : `${summary.candidateMedianMs.toFixed(0)} ms median, ${summary.candidateP95Ms?.toFixed(0)} ms p95${p95Label} (n=${summary.bothPassed})`;
    const controlTokens = summary.tokensPerSuccess.control?.toFixed(1) ?? 'unknown';
    const candidateTokens = summary.tokensPerSuccess.candidate?.toFixed(1) ?? 'unknown';
    lines.push(`    both-passed time: control ${controlTiming}; candidate ${candidateTiming}`);
    lines.push(
      `    all-attempt wall time: control ${summary.allAttemptMs.control.toFixed(0)} ms; candidate ${summary.allAttemptMs.candidate.toFixed(0)} ms; tokens/success: control ${controlTokens}; candidate ${candidateTokens}`
    );
  }

  const issues = outcomes.filter((outcome) => outcome.issue);
  if (issues.length) {
    lines.push('  Pair integrity issues:');
    for (const issue of issues) {
      lines.push(`    ${issue.key.task} ${issue.key.model} #${issue.key.rep} ${issue.key.candidate}: ${issue.issue}`);
    }
  }

  return lines.join('\n');
}
