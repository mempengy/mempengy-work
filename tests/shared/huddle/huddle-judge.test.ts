import { test } from 'node:test';
import assert from 'node:assert/strict';
import { anonymise, checkJudgement, parseJson } from '../../../tools/evals/huddle/judge';
import { rowsFor, scoreOf, type JudgedRun } from '../../../tools/evals/huddle/report';
import { HUDDLE_TASKS } from '../../../tools/evals/huddle/tasks';

test('names of experts and the assistant are taken out, whole words only, in any case', () => {
  const out = anonymise('Legal says the clause fails. legalese is fine. Pengy agrees with critic.', ['Legal', 'Critic', 'Pengy']);
  assert.equal(out, 'the expert says the clause fails. legalese is fine. the expert agrees with the expert.');
});

test('a judge reply with JSON around it is read; a reply with none is an error', () => {
  assert.deepEqual(parseJson<{ a: number }>('Here you go: {"a": 1} thanks'), { a: 1 });
  assert.throws(() => parseJson('no json here'), /did not return JSON/);
});

test('a judgement must score every rubric point and check every trap', () => {
  const task = HUDDLE_TASKS[0];
  const full = {
    rubric: task.rubric.map((_, i) => ({ point: i + 1, score: 2 as const, reason: 'ok' })),
    traps: task.traps.map(() => ({ caught: true, quote: 'q' })),
    openDisagreements: 0
  };
  assert.doesNotThrow(() => checkJudgement(full, task));
  assert.throws(() => checkJudgement({ ...full, rubric: full.rubric.slice(1) }, task), /scored/);
  assert.throws(() => checkJudgement({ ...full, traps: [] }, task), /checked/);
  assert.throws(() => checkJudgement({ ...full, rubric: [{ point: 1, score: 3 as never, reason: '' }, ...full.rubric.slice(1)] }, task), /0, 1 or 2/);
});

test('the score is the share of the rubric a run covered, and an unjudged run does not count', () => {
  const task = HUDDLE_TASKS[0];
  const base = {
    task: task.id,
    model: 'm',
    setup: 'threads' as const,
    rep: 0,
    ended: 'done' as const,
    seconds: 60,
    document: '',
    summary: '',
    floor: [],
    members: [],
    modelCalls: 1,
    inputTokens: 100_000,
    outputTokens: 0,
    at: ''
  };
  const run: JudgedRun = {
    ...base,
    judge: {
      rubric: task.rubric.map((_, i) => ({ point: i + 1, score: i % 2 ? 2 : 1, reason: '' })) as never,
      traps: task.traps.map(() => ({ caught: false, quote: '' })),
      openDisagreements: 1
    }
  };
  assert.ok(scoreOf(run) > 0 && scoreOf(run) < 100);
  const rows = rowsFor([run, { ...base, setup: 'solo' }]);
  assert.equal(rows.find((row) => row.setup === 'threads')!.runs, 1);
  assert.equal(rows.find((row) => row.setup === 'solo')!.runs, 0, 'an unjudged solo run is not in the table');
  assert.equal(rows.find((row) => row.setup === 'threads')!.trapsCaught, 0);
});
