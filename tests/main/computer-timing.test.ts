import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ComputerDriver, DriverResult } from '@mempengy/features/computer/server/driver';
import { ControlLock } from '@mempengy/features/computer/server/guard';
import { TimingLog, type CallTiming } from '@mempengy/features/computer/server/timing';
import { computerTools } from '@mempengy/features/computer/server/tools';

const APP = 'com.example.notes';
const wait = (durationMs: number) => new Promise((done) => setTimeout(done, durationMs));

/** A window whose reads take 20 ms and whose actions take 40 ms. */
const slowDriver: ComputerDriver = {
  apps: async () => [{ pid: 10, name: 'Notes', bundleId: APP, running: true }],
  windows: async () => [{ windowId: 1, pid: 10, appName: 'Notes', title: 'Private', layer: 0, onScreen: true, z: 1, x: 0, y: 0, width: 400, height: 300 }],
  call: async (name): Promise<DriverResult> => {
    const isRead = name === 'get_window_state';
    await wait(isRead ? 20 : 40);
    const lines = ['A', 'B', 'C', 'D', 'E', 'F'].map((label, i) => `- [${i}] AXButton "${label}"`);
    const elements = lines.map((_, i) => ({ element_token: `s:${i}`, element_index: i, role: 'AXButton' }));

    // oxlint-disable-next-line id-denylist -- a field of the driver result
    return { isError: false, effect: 2, images: [], data: isRead ? { elements, tree_markdown: lines.join('\n') } : {} };
  }
};

test('a call says what its time went on, and so does each step of a plan', async () => {
  const timings: CallTiming[] = [];
  const tools = computerTools({
    driver: slowDriver,
    lock: new ControlLock(),
    worksAlone: () => false,
    ownPid: 99,
    settleDelays: [10, 10],
    show: async () => void (await wait(15)),
    onTiming: (call) => timings.push(call)
  });
  const run = (name: string, args: object) =>
    (tools.find((tool) => tool.name === name) as unknown as { invoke: (input: unknown, config: unknown) => Promise<unknown> }).invoke(
      { type: 'tool_call', id: 'c', name, args: { app: APP, window: 1, ...args } },
      { configurable: { thread_id: 't' } }
    );
  await run('computer_look', {});
  await run('computer_do', {
    steps: [
      { action: 'click', label: 'A' },
      { action: 'type', text: 'secret' }
    ]
  });
  await run('computer_click', { element: 'gone' });

  const [look, plan, failed] = timings;
  assert.deepEqual(
    timings.map((timing) => [timing.name, timing.threadId]),
    [
      ['computer_look', 't'],
      ['computer_do', 't'],
      ['computer_click', 't']
    ]
  );
  assert.ok(look.parts.read! >= 18 && look.parts.act === undefined);
  assert.deepEqual(
    plan.steps.map((step) => step.name),
    ['click', 'type']
  );
  for (const step of plan.steps) {
    assert.ok(step.parts.act! >= 38 && step.parts.settle! >= 18 && step.parts.read! >= 38 && step.parts.overlay! >= 13, JSON.stringify(step));
  }

  // The steps' parts are in the plan's own, and no part is counted twice.
  assert.ok(plan.parts.act! >= 76);
  assert.ok(Object.values(plan.parts).reduce((sum, spentMs) => sum + spentMs, 0) <= plan.totalMs + 1);
  assert.equal(failed.steps.length, 0);
  assert.doesNotMatch(JSON.stringify(timings), /secret|Private/);
});

test('the log gives the time between calls, and a new turn does not count the time since the last', () => {
  const lines: string[] = [];
  const log = new TimingLog((line) => lines.push(line));
  const call = (startedAt: number): CallTiming => ({
    name: 'computer_click',
    threadId: 't',
    startedAt,
    totalMs: 100,
    parts: { act: 60, settle: 30 },
    steps: []
  });
  log.start();
  log.add(call(1000));
  log.add(call(3100));
  log.finish();
  log.start();
  log.add(call(90_000));
  assert.deepEqual(lines, [
    'computer_click 100 ms (act 60 ms, settle 30 ms, other 10 ms)',
    'computer_click 100 ms (act 60 ms, settle 30 ms, other 10 ms), 2000 ms after the last call',
    'Turn: 2 calls, 200 ms (act 120 ms, settle 60 ms, other 20 ms), 2000 ms between calls',
    'computer_click 100 ms (act 60 ms, settle 30 ms, other 10 ms)'
  ]);
});
