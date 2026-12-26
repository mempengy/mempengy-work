import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { decodeRpcValue, encodeRpcValue } from '../../src/shared/transport';

function roundTrip(value: unknown): unknown {
  return decodeRpcValue(JSON.parse(JSON.stringify(encodeRpcValue(value))));
}

describe('JSON-RPC value codec', () => {
  it('preserves undefined positional arguments distinctly from null across JSON serialization', () => {
    const args = [undefined, null, 'project-1', 'work', false];
    const decoded = roundTrip(args) as unknown[];
    assert.equal(decoded.length, 5);
    assert.equal(decoded[0], undefined);
    assert.equal(decoded[1], null);
    assert.equal(decoded[2], 'project-1');
    assert.equal(decoded[3], 'work');
    assert.equal(decoded[4], false);
  });

  it('preserves nested Uint8Array payloads across JSON serialization', () => {
    const payload = { ok: true, bytes: new Uint8Array([104, 105]) };
    const decoded = roundTrip(payload) as { ok: boolean; bytes: Uint8Array };
    assert.equal(decoded.ok, true);
    assert.ok(decoded.bytes instanceof Uint8Array);
    assert.deepEqual([...decoded.bytes], [104, 105]);
  });
});
