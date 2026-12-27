import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MAX_TIMEOUT_SEC, shellTools } from '@mempengy/core/agent/tools/shell-tools';

function run(input: Record<string, unknown>) {
  const seen: (number | undefined)[] = [];
  const sandboxManager = {
    async execute(req: { timeoutSec?: number }) {
      seen.push(req.timeoutSec);

      return { output: '', exitCode: 0, truncated: false, sandboxed: true };
    }
  };
  const bash = shellTools({
    networkApprovals: { isAllowed: () => false },
    sandboxManager: sandboxManager as never,
    getSandboxSettings: () => ({ enabled: true, network: false }),
    rootOf: () => '/w'
  })[0];

  return bash.invoke({ command: 'true', ...input }, { configurable: { workspace: '/w' } } as never).then(() => seen[0]);
}

test('bash runs for 60 seconds unless told otherwise, and never longer than the maximum', async () => {
  assert.equal(await run({}), 60);
  assert.equal(await run({ timeout_sec: 300 }), 300);
  assert.equal(await run({ timeout_sec: 99999 }), MAX_TIMEOUT_SEC);
  assert.equal(await run({ timeout_sec: 0 }), 1);
});

test('bash forwards the tool cancellation signal to sandbox execution', async () => {
  const controller = new AbortController();
  let received: AbortSignal | undefined;
  const bash = shellTools({
    networkApprovals: { isAllowed: () => false },
    sandboxManager: {
      async execute(req: { signal?: AbortSignal }) {
        received = req.signal;

        return { output: '', exitCode: 0, truncated: false, sandboxed: true };
      }
    } as never,
    getSandboxSettings: () => ({ enabled: true, network: false }),
    rootOf: () => '/w'
  })[0];

  await bash.invoke({ command: 'true' }, { configurable: { workspace: '/w' }, signal: controller.signal } as never);
  assert.equal(received, controller.signal);
});
