import { it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { debugKeySharing, isKeySharingDebugOn, shortId } from '@mempengy/core/debug-key-sharing';

it('logs nothing unless PENGY_DEBUG_BYOK is true', () => {
  const log = mock.method(console, 'log', () => undefined);
  const previous = process.env.PENGY_DEBUG_BYOK;
  try {
    delete process.env.PENGY_DEBUG_BYOK;
    debugKeySharing('key lent', { provider: 'openai' });
    assert.equal(log.mock.callCount(), 0);
    assert.equal(isKeySharingDebugOn({}), false);
    assert.equal(isKeySharingDebugOn({ PENGY_DEBUG_BYOK: '1' }), false);

    process.env.PENGY_DEBUG_BYOK = 'true';
    debugKeySharing('key lent', { provider: 'openai', models: 3 });
    assert.equal(log.mock.callCount(), 1);
    assert.equal(log.mock.calls[0].arguments[0], '[key-sharing] key lent {"provider":"openai","models":3}');
  } finally {
    if (previous === undefined) {
      delete process.env.PENGY_DEBUG_BYOK;
    } else {
      process.env.PENGY_DEBUG_BYOK = previous;
    }

    mock.restoreAll();
  }
});

it('names a session by a short hash that does not contain it', () => {
  const generation = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';
  assert.match(shortId(generation), /^[0-9a-f]{8}$/);
  assert.notEqual(shortId(generation), generation.slice(0, 8));
  assert.equal(shortId(generation), shortId(generation));
});
