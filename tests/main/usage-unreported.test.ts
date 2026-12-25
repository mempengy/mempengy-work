import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isUsageUnreported } from '../../src/renderer/src/components/usage-windows';

test('only a provider that has nothing to report is unreported', () => {
  const base = { providerId: 'p', windows: [], updatedAt: 1 };
  assert.equal(isUsageUnreported(undefined), false);
  assert.equal(isUsageUnreported({ ...base, source: 'headers' }), false);
  assert.equal(isUsageUnreported({ ...base, source: 'api' }), false);
  assert.equal(isUsageUnreported({ ...base, source: 'none' }), true);
});
