import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isUsageUnreported } from '../../src/renderer/src/components/usage-windows';
import { Meter } from '../../evals/code/meter';

test('only a provider that has nothing to report is unreported', () => {
  const base = { providerId: 'p', windows: [], updatedAt: 1 };
  assert.equal(isUsageUnreported(undefined), false);
  assert.equal(isUsageUnreported({ ...base, source: 'headers' }), false);
  assert.equal(isUsageUnreported({ ...base, source: 'api' }), false);
  assert.equal(isUsageUnreported({ ...base, source: 'none' }), true);
});

test('meter records absent provider usage and overlapping call intervals without double counting elapsed time', () => {
  let now = 0;
  const meter = new Meter(['p:lead', 'p:helper'], () => now, 'p:lead');
  meter.handleChatModelStart({}, [], 'lead-call', undefined, undefined, undefined, { ls_provider: 'p', ls_model_name: 'lead' });
  now = 30;
  meter.handleChatModelStart({}, [], 'helper-call', undefined, undefined, undefined, { ls_provider: 'p', ls_model_name: 'helper' });
  now = 100;
  meter.handleLLMEnd({ generations: [[]] }, 'lead-call');
  now = 120;
  meter.handleLLMEnd({ generations: [[]] }, 'helper-call');
  const intervals = meter.snapshotIntervals();
  assert.deepEqual(
    intervals.map(({ startedAtMs, endedAtMs, helper }) => [startedAtMs, endedAtMs, helper]),
    [
      [0, 100, undefined],
      [30, 120, true]
    ]
  );
  assert.equal(Math.max(...intervals.map((interval) => interval.endedAtMs ?? 0)), 120, 'elapsed time is 120ms');
  assert.equal(
    intervals.reduce((total, interval) => total + (interval.endedAtMs ?? 0) - interval.startedAtMs, 0),
    190,
    'aggregate model work is 190ms'
  );
  assert.equal(
    Object.values(meter.snapshot()).reduce((total, usage) => total + usage.unreported, 0),
    2
  );
  now = 121;
  meter.handleChatModelStart({}, [], 'same-model-helper', undefined, undefined, undefined, { ls_provider: 'p', ls_model_name: 'lead' });
  now = 130;
  meter.handleLLMEnd({ generations: [[]] }, 'same-model-helper');
  assert.equal(meter.snapshotIntervals()[2].helper, undefined, 'a helper sharing the lead model is not misclassified as lead work');
});
