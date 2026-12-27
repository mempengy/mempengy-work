import { test } from 'node:test';
import assert from 'node:assert/strict';
import { detectPort } from '@mempengy/core/jobs';

test("a dev server's port is found in what it prints", () => {
  assert.equal(detectPort('  VITE v5  ready in 300 ms\n\n  \u001b[32m➜\u001b[39m  Local:   http://localhost:5173/\n'), 5173);
  assert.equal(detectPort('Server listening on 0.0.0.0:8080'), 8080);
  assert.equal(detectPort('ready - started server on 127.0.0.1:3000, url: http://localhost:3000'), 3000);
  assert.equal(detectPort('Listening on port 4000'), 4000);
  assert.equal(detectPort('Local: http://[::1]:6006/'), 6006);
});

test('ordinary output, low ports and nonsense give no port', () => {
  assert.equal(detectPort('compiled 12 files in 3.4s'), undefined);
  assert.equal(detectPort('connecting to localhost:80'), undefined);
  assert.equal(detectPort('listening on port 99999'), undefined);
  assert.equal(detectPort('see https://example.com:8443/x'), undefined);
});
