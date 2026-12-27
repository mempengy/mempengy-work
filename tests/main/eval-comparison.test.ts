import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { formatPairedReport, matchPairs, pairedSummaries } from '../../tools/evals/code/comparison';
import type { RunResult } from '../../tools/evals/code/run';
import { summarize } from '../../tools/evals/code/report';

const usage = (input: number, output: number, cached = 0) => ({
  calls: 1,
  input,
  output,
  cached,
  cacheWrite: 0,
  unreported: 0
});

function run(overrides: Partial<RunResult> & Pick<RunResult, 'arm'>): RunResult {
  return {
    task: 'task-a',
    model: 'provider:model',
    profile: 'base',
    candidate: 'candidate-x',
    fixtureVersion: 'fixture-v1',
    rep: 0,
    pass: true,
    detail: 'ok',
    ended: 'done',
    seconds: 1,
    wallTimeMs: 1000,
    modelCalls: 1,
    inputTokens: 100,
    outputTokens: 20,
    cachedTokens: 0,
    usage: { 'provider:model': usage(100, 20) },
    toolCalls: 0,
    toolErrors: 0,
    tools: {},
    loopWarnings: 0,
    loopRefusals: 0,
    compactions: 0,
    peakInput: 0,
    at: '',
    ...overrides
  };
}

test('paired summary reports outcomes per task and only compares matching conditions', () => {
  const results = [
    run({ arm: 'control', pass: true, wallTimeMs: 100, seconds: 0.1 }),
    run({ arm: 'candidate', pass: false, wallTimeMs: 130, seconds: 0.13 }),
    run({ arm: 'control', rep: 1, pass: false }),
    run({ arm: 'candidate', rep: 1, pass: true }),
    run({ arm: 'control', task: 'task-b', rep: 2, pass: false }),
    run({ arm: 'candidate', task: 'task-b', rep: 2, pass: false })
  ];
  const summaries = pairedSummaries(results);
  assert.equal(summaries.length, 1);
  assert.deepEqual(
    {
      pairs: summaries[0].pairs,
      candidateOnly: summaries[0].candidateOnly,
      controlOnly: summaries[0].controlOnly,
      bothPassed: summaries[0].bothPassed,
      bothFailed: summaries[0].bothFailed
    },
    { pairs: 3, candidateOnly: 1, controlOnly: 1, bothPassed: 0, bothFailed: 1 }
  );
  const report = formatPairedReport(results);
  assert.match(report, /candidate-only 1, control-only 1, both passed 0, both failed 1/);
  assert.match(report, /task-a: control 1\/2, candidate 1\/2/);
  assert.match(report, /task-b: control 0\/1, candidate 0\/1/);
  assert.match(report, /both-passed time: control n\/a; candidate n\/a/);
});

test('mismatched, duplicate, and missing pairs are flagged and excluded from speed wins', () => {
  const results = [
    run({ arm: 'control', profile: 'base' }),
    run({ arm: 'candidate', profile: 'other' }),
    run({ arm: 'control', task: 'task-b' }),
    run({ arm: 'control', task: 'task-b' }),
    run({ arm: 'candidate', task: 'task-c' })
  ];
  const outcomes = matchPairs(results);
  assert.ok(outcomes.some((outcome) => outcome.issue === 'mismatched pair'));
  assert.ok(outcomes.some((outcome) => outcome.issue === 'duplicate control'));
  assert.ok(outcomes.some((outcome) => outcome.issue === 'missing control'));
  assert.equal(pairedSummaries(results).length, 0);
  assert.match(formatPairedReport(results), /Pair integrity issues:/);
});

test('warm and cold cache observations remain separate cohorts', () => {
  const results = [
    run({ arm: 'control', cachedTokens: 0, usage: { 'provider:model': usage(100, 20) } }),
    run({ arm: 'candidate', cachedTokens: 0, usage: { 'provider:model': usage(100, 20) } }),
    run({ arm: 'control', rep: 1, cachedTokens: 20, usage: { 'provider:model': usage(100, 20, 20) } }),
    run({ arm: 'candidate', rep: 1, cachedTokens: 20, usage: { 'provider:model': usage(100, 20, 20) } })
  ];
  assert.deepEqual(
    pairedSummaries(results)
      .map((summary) => summary.cohort)
      .sort(),
    ['cold-cache', 'warm-cache']
  );
});

test('p95 is nearest-rank and marked descriptive for a sparse sample', () => {
  const results = [0, 1, 2, 3].flatMap((rep) => [
    run({ arm: 'control', rep, wallTimeMs: 10 + rep, seconds: 0.01 }),
    run({ arm: 'candidate', rep, wallTimeMs: 20 + rep, seconds: 0.02 })
  ]);
  const [summary] = pairedSummaries(results);
  assert.equal(summary.controlMedianMs, 11.5);
  assert.equal(summary.candidateMedianMs, 21.5);
  assert.equal(summary.controlP95Ms, 13);
  assert.equal(summary.candidateP95Ms, 23);
  assert.equal(summary.p95Descriptive, true);
});

test('tokens per success includes failures and cached input, and unknown usage stays unknown', () => {
  const results = [
    run({ arm: 'control', pass: true, inputTokens: 100, outputTokens: 20, cachedTokens: 40, usage: { 'provider:model': usage(100, 20, 40) } }),
    run({ arm: 'control', rep: 1, pass: false, inputTokens: 50, outputTokens: 10, cachedTokens: 40, usage: { 'provider:model': usage(50, 10, 40) } }),
    run({ arm: 'candidate', pass: true, inputTokens: 100, outputTokens: 20, cachedTokens: 40, usage: { 'provider:model': usage(100, 20, 40) } }),
    run({ arm: 'candidate', rep: 1, pass: false, inputTokens: 50, outputTokens: 10, cachedTokens: 40, usage: { 'provider:model': usage(50, 10, 40) } }),
    run({ arm: 'control', task: 'task-b', pass: true, usage: { 'provider:model': { ...usage(100, 20), unreported: 1 } } }),
    run({ arm: 'candidate', task: 'task-b', pass: true, usage: { 'provider:model': { ...usage(100, 20), unreported: 1 } } })
  ];
  const summaries = pairedSummaries(results);
  const [known] = summaries.filter((summary) => summary.taskCounts.some((task) => task.task === 'task-a'));
  const [unknown] = summaries.filter((summary) => summary.taskCounts.some((task) => task.task === 'task-b'));
  assert.equal(known.tokensPerSuccess.control, 180);
  assert.equal(known.tokensPerSuccess.candidate, 180);
  assert.equal(unknown.tokensPerSuccess.control, undefined);
  assert.equal(unknown.tokensPerSuccess.candidate, undefined);
  assert.match(formatPairedReport(results), /tokens\/success: control 180\.0; candidate 180\.0/);
  assert.match(formatPairedReport(results), /tokens\/success: control unknown; candidate unknown/);
});

test('legacy single-arm JSONL remains readable and CLI prints paired candidate comparisons', () => {
  const dir = mkdtempSync(join(tmpdir(), 'eval-comparison-'));
  const file = join(dir, 'paired.jsonl');
  const legacy = run({ arm: 'control', candidate: undefined, fixtureVersion: undefined, profile: undefined, pass: false, detail: 'older failed run' });
  const lines = [run({ arm: 'control' }), run({ arm: 'candidate' }), legacy].map((result) => JSON.stringify(result));
  writeFileSync(file, `${lines.join('\n')}\n`);
  try {
    const text = execFileSync(process.execPath, ['--import', 'tsx', 'tools/evals/code/cli.ts', 'report', file], { encoding: 'utf8' });
    assert.match(text, /Paired candidate comparison:/);
    assert.match(text, /candidate-x on provider:model/);
    assert.match(text, /task-a: control 1\/1, candidate 1\/1/);
    assert.match(text, /Failures:/, 'legacy rows retain the original failure list');
    assert.match(summarize([legacy]), /provider:model/);
    assert.equal(readFileSync(file, 'utf8').split('\n').filter(Boolean).length, 3);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
