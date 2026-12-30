import assert from 'node:assert/strict';
import test from 'node:test';
import { AIMessage, HumanMessage, ToolMessage } from '@langchain/core/messages';
import {
  foldVerification,
  revalidateVerification,
  verificationFor,
  verificationNote,
  type VerificationCheckRow,
  type VerificationEvent
} from '@mempengy/core/agent/verification/verification';

const base = { version: 1 as const, requestId: 'request-a', namespace: 'lead', toolCallId: 'call', ordinal: 0 };
const changed = (revision: string, ordinal = 0, paths = ['src/a.ts']): Extract<VerificationEvent, { kind: 'changed' }> => ({
  ...base,
  kind: 'changed',
  toolCallId: `change-${ordinal}`,
  ordinal,
  root: '/work',
  paths,
  revision
});
const checked = (
  revision: string | null,
  rows: VerificationCheckRow[],
  ordinal = 0,
  scope: 'all' | 'subset' = 'all',
  unmatched: string[] = []
): VerificationEvent => ({ ...base, kind: 'checked', toolCallId: `check-${ordinal}`, ordinal, root: '/work', revision, scope, rows, unmatched });

test('verification note names failed, skipped, missing and stale checks with a bounded actionable location', () => {
  const missing = foldVerification([changed('A', 0, ['src/caller.ts'])]);
  assert.match(verificationNote(missing), /Checks missing.*src\/caller\.ts/);
  const failed = foldVerification([changed('A'), checked('A', [{ id: 'unit', name: 'unit tests', status: 'failed', exitCode: 1, location: 'src/a.test.ts' }])]);
  assert.match(verificationNote(failed), /Failed: unit tests at src\/a\.test\.ts/);
  const skipped = foldVerification([changed('A'), checked('A', [{ id: 'lint', name: 'lint', status: 'skipped', exitCode: null }])]);
  assert.match(verificationNote(skipped), /Skipped: lint/);
  const stale = foldVerification([changed('A'), checked('A', [{ id: 'unit', name: 'unit', status: 'passed', exitCode: 0 }]), changed('B', 1)]);
  assert.match(verificationNote(stale), /Stale checks/);
  assert.ok(verificationNote(foldVerification([changed('x'.repeat(500))])).length < 600);
});

test('edits invalidate checks and review while late results remain historical', () => {
  const state = foldVerification([
    changed('A'),
    checked('A', [{ id: 'unit', name: 'unit', status: 'passed', exitCode: 0 }]),
    { ...base, kind: 'reviewed', toolCallId: 'review', root: '/work', revision: 'A', passed: true },
    changed('B', 1),
    checked('A', [{ id: 'unit', name: 'unit', status: 'passed', exitCode: 0 }], 1)
  ]);
  const root = state.roots.get('/work')!;
  assert.equal(root.revision, 'B');
  assert.equal(root.checks.size, 0);
  assert.equal(root.historicalChecks.length, 2);
  assert.equal(root.reviewedRevision, undefined);
  assert.equal(root.uncertain, true);
});

test('duplicate event identities are ignored and roots scope check ids', () => {
  const duplicate = changed('A');
  const otherRoot: VerificationEvent = { ...duplicate, toolCallId: 'other-root', root: '/other', revision: 'X' };
  const state = foldVerification([duplicate, duplicate, otherRoot]);
  assert.deepEqual(state.roots.get('/work')?.paths, ['src/a.ts']);
  assert.equal(state.roots.get('/other')?.revision, 'X');
});

test('partial checks retain prior failures and never turn empty or unmatched runs into full success', () => {
  const state = foldVerification([
    changed('A'),
    checked('A', [
      { id: 'unit', name: 'unit', status: 'failed', exitCode: 1 },
      { id: 'lint', name: 'lint', status: 'passed', exitCode: 0 }
    ]),
    checked('A', [{ id: 'lint', name: 'lint', status: 'passed', exitCode: 0 }], 1, 'subset'),
    checked('A', [], 2, 'subset', ['unknown'])
  ]);
  const root = state.roots.get('/work')!;
  assert.equal(root.checks.get('unit')?.status, 'failed');
  assert.deepEqual(root.unmatched, ['unknown']);
  assert.equal(root.uncertain, true);
});

test('uncertain unknown writers affect all known roots and a new request starts fresh', () => {
  const state = foldVerification([
    changed('A'),
    { ...changed('X'), root: '/other' },
    { ...base, kind: 'uncertain', toolCallId: 'unknown-writer', reason: 'writer scope unknown' },
    { ...changed('B'), requestId: 'request-b' }
  ]);
  assert.equal(state.requestId, 'request-b');
  assert.deepEqual([...state.roots.keys()], ['/work']);
  assert.equal(state.uncertain, false);
});

test('mismatched and failed reviews cannot certify the current revision', () => {
  const state = foldVerification([
    changed('A'),
    { ...base, kind: 'reviewed', toolCallId: 'review-old', root: '/work', revision: 'older', passed: true },
    { ...base, kind: 'reviewed', toolCallId: 'review-failed', ordinal: 1, root: '/work', revision: 'A', passed: false }
  ]);
  assert.equal(state.roots.get('/work')?.reviewedRevision, undefined);
});

test('verificationFor rebuilds only validated current-request evidence from matching tool results', () => {
  const changedEvent = changed('A');
  const passedEvent = checked('A', [{ id: 'unit', name: 'unit', status: 'passed', exitCode: 0 }], 1);
  const messages = [
    new HumanMessage({ id: 'request-a', content: 'Make the change.' }),
    new AIMessage({ content: '', tool_calls: [{ id: 'change-0', name: 'write_file', args: { file_path: 'src/a.ts' } }] }),
    new ToolMessage({ content: 'Written.', name: 'write_file', tool_call_id: 'change-0', additional_kwargs: { verificationEvents: [changedEvent] } }),
    new AIMessage({ content: '', tool_calls: [{ id: 'check-1', name: 'run_checks', args: {} }] }),
    new ToolMessage({ content: 'Passed.', name: 'run_checks', tool_call_id: 'check-1', additional_kwargs: { verificationEvents: [passedEvent] } }),
    new ToolMessage({ content: 'not a matching call', name: 'run_checks', tool_call_id: 'other', additional_kwargs: { verificationEvents: [passedEvent] } }),
    new ToolMessage({
      content: 'future metadata',
      name: 'run_checks',
      tool_call_id: 'future',
      additional_kwargs: { verificationEvents: [{ ...passedEvent, version: 2 }] }
    })
  ];
  const state = verificationFor(messages);
  assert.equal(state.requestId, 'request-a');
  assert.equal(state.roots.get('/work')?.checks.get('unit')?.status, 'passed');
  assert.equal(state.roots.get('/work')?.checkRevision, 'A');
});

test('new normal requests reset scope while steering and compaction retain the original request', () => {
  const changedEvent = changed('A');
  const oldHistory = [
    new HumanMessage({ id: 'request-a', content: 'First request.' }),
    new AIMessage({ content: '', tool_calls: [{ id: 'change-0', name: 'write_file', args: {} }] }),
    new ToolMessage({ content: 'Written.', name: 'write_file', tool_call_id: 'change-0', additional_kwargs: { verificationEvents: [changedEvent] } }),
    new HumanMessage({ id: 'steer-1', content: 'Keep going.', additional_kwargs: { steered: true } }),
    new HumanMessage({ id: 'compact-1', content: '[Mempengy] Earlier conversation summarized.' })
  ];
  assert.equal(verificationFor(oldHistory).roots.get('/work')?.revision, 'A');
  const state = verificationFor([...oldHistory, new HumanMessage({ id: 'request-b', content: 'New request.' })]);
  assert.equal(state.requestId, 'request-b');
  assert.equal(state.roots.size, 0);
});

test('unordered writes and checks in one model batch become uncertain', () => {
  const messages = [
    new HumanMessage({ id: 'request-a', content: 'Edit and check.' }),
    new AIMessage({
      content: '',
      tool_calls: [
        { id: 'change-0', name: 'write_file', args: {} },
        { id: 'check-1', name: 'run_checks', args: {} }
      ]
    }),
    new ToolMessage({ content: 'Written.', name: 'write_file', tool_call_id: 'change-0', additional_kwargs: { verificationEvents: [changed('A')] } }),
    new ToolMessage({
      content: 'Passed.',
      name: 'run_checks',
      tool_call_id: 'check-1',
      additional_kwargs: { verificationEvents: [checked('A', [{ id: 'unit', name: 'unit', status: 'passed', exitCode: 0 }], 1)] }
    })
  ];
  const state = verificationFor(messages);
  assert.equal(state.roots.get('/work')?.uncertain, true);
  assert.match(state.roots.get('/work')?.uncertainty ?? '', /unordered tool batch/);
});

test('restored passes are historical when the current root revision changed or cannot be read', () => {
  const state = foldVerification([
    changed('A'),
    checked('A', [{ id: 'unit', name: 'unit', status: 'passed', exitCode: 0 }]),
    { ...base, kind: 'reviewed', toolCallId: 'review', root: '/work', revision: 'A', passed: true }
  ]);
  const same = revalidateVerification(state, new Map([['/work', 'A']]));
  assert.equal(same.roots.get('/work')?.checks.get('unit')?.status, 'passed');
  assert.equal(same.roots.get('/work')?.reviewedRevision, 'A');

  for (const revision of ['B', null] as const) {
    const stale = revalidateVerification(state, new Map([['/work', revision]]));
    assert.equal(stale.roots.get('/work')?.checks.size, 0);
    assert.equal(stale.roots.get('/work')?.historicalChecks.length, 1);
    assert.equal(stale.roots.get('/work')?.reviewedRevision, undefined);
    assert.equal(stale.roots.get('/work')?.uncertain, true);
  }
});

test('the same diagnosed failure warns only after two confirmed repairs despite line shifts', () => {
  const failure = (revision: string, ordinal: number, location: string, root = '/work', diagnosticCode = 'TS2345'): VerificationEvent => ({
    ...base,
    kind: 'checked',
    toolCallId: `check-${ordinal}`,
    ordinal,
    root,
    revision,
    scope: 'all',
    unmatched: [],
    rows: [{ id: 'unit-tests', name: 'unit tests', status: 'failed', exitCode: 1, diagnosticCode, location }]
  });
  const state = foldVerification([
    changed('A'),
    failure('A', 1, 'src/a.test.ts:14:3'),
    changed('B', 2),
    failure('B', 3, 'src/a.test.ts:27:8'),
    changed('C', 4),
    failure('C', 5, 'src/a.test.ts:101:2')
  ]);
  assert.match(state.repeatedRepairWarning ?? '', /src\/a\.test\.ts.*two confirmed repairs/);
  assert.equal(
    foldVerification([changed('A'), failure('A', 1, 'src/a.test.ts:14'), changed('B', 2), failure('B', 3, 'src/a.test.ts:27')]).repeatedRepairWarning,
    undefined
  );
  assert.equal(
    foldVerification([
      changed('A'),
      failure('A', 1, 'src/a.test.ts:14'),
      changed('B', 2),
      failure('B', 3, 'src/a.test.ts:27'),
      changed('C', 4),
      failure('C', 5, 'src/b.test.ts:27')
    ]).repeatedRepairWarning,
    undefined
  );
  assert.equal(
    foldVerification([
      changed('A'),
      failure('A', 1, 'src/a.test.ts:14'),
      changed('B', 2),
      failure('B', 3, 'src/a.test.ts:27'),
      changed('C', 4, ['src/other.ts']),
      failure('C', 5, 'src/a.test.ts:27', '/other')
    ]).repeatedRepairWarning,
    undefined
  );
});

test('a pass or changed diagnostic resets repeated failure tracking', () => {
  const failed: VerificationEvent = {
    ...base,
    kind: 'checked',
    root: '/work',
    revision: 'A',
    scope: 'all',
    unmatched: [],
    rows: [{ id: 'unit', name: 'unit tests', status: 'failed', exitCode: 1, diagnosticCode: 'TS1', location: 'src/a.test.ts:2' }]
  };
  const passed: VerificationEvent = {
    ...failed,
    toolCallId: 'pass',
    kind: 'checked',
    revision: 'B',
    rows: [{ id: 'unit', name: 'unit tests', status: 'passed', exitCode: 0 }]
  };
  const changedDiagnostic: VerificationEvent = {
    ...failed,
    toolCallId: 'new-diagnosis',
    revision: 'C',
    rows: [{ ...failed.rows[0], diagnosticCode: 'TS2', location: 'src/a.test.ts:3' }]
  };
  assert.equal(
    foldVerification([changed('A'), failed, changed('B'), passed, changed('C'), changedDiagnostic, changed('D'), changedDiagnostic]).repeatedRepairWarning,
    undefined
  );
});
