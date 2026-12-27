import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ComputerDriver, DriverResult, WindowInfo } from '@mempengy/features/computer/server/driver';
import { ControlLock } from '@mempengy/features/computer/server/guard';
import { computerTools } from '@mempengy/features/computer/server/tools';
import { Views } from '@mempengy/features/computer/server/views';
import { readSettled } from '@mempengy/features/computer/server/window-state';

const APP = 'com.example.notes';
const WINDOW: WindowInfo = { windowId: 1, pid: 10, appName: 'Notes', title: 'Form', layer: 0, onScreen: true, z: 1, x: 0, y: 0, width: 400, height: 300 };

/** A driver whose window shows what `linesNow` says at each read, with new tokens every time. */
function scripted(linesNow: (read: number) => string[], onAction: (name: string, args: Record<string, unknown>) => void = () => {}) {
  let reads = 0;
  const driver: ComputerDriver = {
    apps: async () => [{ pid: 10, name: 'Notes', bundleId: APP, running: true }],
    windows: async () => [WINDOW],
    call: async (name, args): Promise<DriverResult> => {
      const result = { isError: false, effect: 2, images: [] };
      if (name !== 'get_window_state') {
        onAction(name, args);

        // oxlint-disable-next-line id-denylist -- a field of the driver result
        return { ...result, data: {} };
      }

      const lines = linesNow(++reads);
      const elements = lines.map((line, i) => ({ element_token: `s${reads}:${i}`, element_index: i, role: line.split(' ')[0] }));

      // oxlint-disable-next-line id-denylist -- a field of the driver result
      return { ...result, data: { elements, tree_markdown: lines.map((line, i) => `- [${i}] ${line}`).join('\n') } };
    }
  };

  return { driver, readCount: () => reads };
}

const settleOn = async (
  linesNow: (read: number) => string[],
  { before, restless = [], ...settling }: { delays: number[]; before?: string; restless?: number[] }
) => {
  const { driver, readCount } = scripted(linesNow);
  const settled = await readSettled(
    { driver, shown: new Views(), key: 'k', window: WINDOW },
    {
      signal: undefined,
      ...settling,
      ...(before === undefined ? {} : { before: { outline: before, restless: new Set(restless) } })
    }
  );

  return { text: settled?.text ?? '', reads: readCount() };
};

const readsOn = async (...args: Parameters<typeof settleOn>) => {
  const { reads } = await settleOn(...args);

  return reads;
};

const DELAYS = [0, 0, 0, 0, 0, 0];

test('a number that changes on every read is not waited for', async () => {
  const { reads } = await settleOn((read) => ['AXButton "Stop"', `AXProgressIndicator = "${read * 10}%"`], { delays: DELAYS });
  assert.equal(reads, 3);
});

test('a number that changes once is, and so is text that keeps coming', async () => {
  const sum = await settleOn((read) => [`AXStaticText = "${read < 2 ? 7 : 12}"`], { delays: DELAYS });
  assert.equal(sum.reads, 3);
  assert.match(sum.text, /12/);
  const reply = await settleOn((read) => [`AXStaticText = "${'word '.repeat(read)}"`], { delays: DELAYS });
  assert.equal(reply.reads, DELAYS.length);
});

test('a window that has not changed yet is given its full time, and one that has is not', async () => {
  const before = '- [0] AXButton "Save"';
  const late = await settleOn((read) => [read < 4 ? 'AXButton "Save"' : 'AXButton "Saved"'], { delays: DELAYS, before });
  assert.match(late.text, /Saved/);
  const prompt = await settleOn(() => ['AXButton "Saved"'], { delays: DELAYS, before });
  assert.equal(prompt.reads, 2);
  const clock = await settleOn((read) => ['AXButton "Save"', `AXStaticText = "10:0${Math.min(read, 2)}"`], {
    delays: DELAYS,
    before: `${before}\n- [1] AXStaticText = "10:00"`
  });
  assert.equal(clock.reads, DELAYS.length);
});

test('a changed number ends the wait, unless it was changing by itself or is a time', async () => {
  const before = '- [0] AXButton "Add"\n- [1] AXStaticText = "1"';
  const shows = (text: string) => () => ['AXButton "Add"', `AXStaticText = "${text}"`];
  assert.equal(await readsOn(shows('12'), { delays: DELAYS, before }), 2);
  assert.equal(await readsOn(shows('12'), { delays: DELAYS, before, restless: [1] }), DELAYS.length);
  const time = '- [0] AXButton "Add"\n- [1] AXStaticText = "10:41"';
  assert.equal(await readsOn(shows('10:42'), { delays: DELAYS, before: time }), DELAYS.length);
  // A result next to a clock still counts.
  const both = (read: number) => [`AXStaticText = "10:4${read}"`, 'AXStaticText = "12"'];
  assert.equal(await readsOn(both, { delays: DELAYS, before: '- [0] AXStaticText = "10:40"\n- [1] AXStaticText = "1"' }), 3);
});

test('a timer is remembered from one step to the next, until lines come or go', async () => {
  let lines = (read: number) => ['AXButton "Add"', `AXProgressIndicator = "${read}%"`, 'AXStaticText = "1"'];
  const { driver } = scripted((read) => lines(read));
  const shown = new Views();
  const settle = () => readSettled({ driver, shown, key: 'k', window: WINDOW }, { signal: undefined, delays: DELAYS });
  await settle();
  assert.deepEqual([...shown.get('k')!.restless], [1]);
  // It pauses, and is still known.
  lines = () => ['AXButton "Add"', 'AXProgressIndicator = "50%"', 'AXStaticText = "12"'];
  await settle();
  assert.deepEqual([...shown.get('k')!.restless], [1]);
  lines = () => ['AXButton "Add"', 'AXStaticText = "12"'];
  await settle();
  assert.equal(shown.get('k')!.restless.size, 0);
});

/** Runs a plan with the real waits, in a window that changes with time after its button "Go" is clicked. */
async function runPlan(linesAt: (msSinceGo: number) => string[], steps: object[]) {
  let wentAt: number | undefined;
  const actions: { name: string; at: number }[] = [];
  const { driver } = scripted(
    () => linesAt(wentAt === undefined ? -1 : performance.now() - wentAt),
    (name, args) => {
      // The second click is the one on Go; the first makes the plan read the window.
      if (name === 'click' && String(args.element_token).endsWith(':1')) {
        wentAt ??= performance.now();
      }

      actions.push({ name, at: wentAt === undefined ? 0 : performance.now() - wentAt });
    }
  );
  const tools = computerTools({ driver, lock: new ControlLock(), worksAlone: () => false, ownPid: 99 });
  const run = async (name: string, args: object) =>
    JSON.stringify(
      await (tools.find((tool) => tool.name === name) as unknown as { invoke: (input: unknown, config: unknown) => Promise<unknown> }).invoke(
        { app: APP, window: 1, ...args },
        { configurable: { thread_id: 't' } }
      )
    );
  await run('computer_look', {});
  const result = await run('computer_do', { steps: [{ action: 'click', label: 'First' }, { action: 'click', label: 'Go' }, ...steps] });

  return { result, actions };
}

const BASE = ['AXButton "First"', 'AXButton "Go"', 'AXButton "A"', 'AXButton "B"', 'AXButton "C"', 'AXButton "D"'];

test('a step with a named target starts once the change has shown', async () => {
  const { result, actions } = await runPlan((ms) => (ms < 0 ? BASE : [...BASE, 'AXButton "Next"']), [{ action: 'click', label: 'Next' }]);
  assert.match(result, /Did all 3 steps/);
  assert.ok(actions[2].at < 340, `took ${actions[2].at} ms`);
});

test('a step that changes only a number is over as soon as the number holds still', async () => {
  const display = (ms: number) => [...BASE, `AXStaticText = "${ms < 0 ? 1 : 12}"`];
  const { result, actions } = await runPlan(display, [{ action: 'click', label: 'A' }]);
  assert.match(result, /Did all 3 steps/);
  assert.ok(actions[2].at < 340, `took ${actions[2].at} ms`);
});

test('a target that comes later than the first change is waited for', async () => {
  const lines = (ms: number) => [...BASE, ...(ms >= 0 ? ['AXStaticText = "Loading"'] : []), ...(ms > 300 ? ['AXButton "Next"'] : [])];
  const { result } = await runPlan(lines, [{ action: 'click', label: 'Next' }]);
  assert.match(result, /Did all 3 steps/);
});

test('keys never go to a dialog that was still opening', async () => {
  const lines = (ms: number) => [...BASE, ...(ms >= 0 ? ['AXStaticText = "Working"'] : []), ...(ms > 250 ? ['AXSheet "Delete it?"'] : [])];
  const key = { action: 'key', key: 'return', isHarmless: true };
  for (const steps of [[key], [{ action: 'expect', text: 'Working' }, key]]) {
    const { result, actions } = await runPlan(lines, steps);
    assert.match(result, /A dialog opened/);
    assert.ok(!actions.some((action) => action.name === 'press_key'));
  }
});
