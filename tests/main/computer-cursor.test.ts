import { test } from 'node:test';
import assert from 'node:assert/strict';
import { frameFor, WindowCursor, type CursorSurface, type Point } from '@mempengy/features/computer/server/cursor';
import type { WindowInfo } from '@mempengy/features/computer/server/driver';

const SIZE = { width: 300, height: 96, margin: 28 };
const sleep = (durationMs: number) => new Promise((done) => setTimeout(done, durationMs));

/** One window that a test can move, and a record of where the cursor was drawn. */
function setup() {
  const target: WindowInfo = { windowId: 1, pid: 10, appName: '', title: '', layer: 0, onScreen: true, z: 1, x: 100, y: 100, width: 400, height: 300 };
  const state = { windows: [target], tips: [] as Point[], stacked: 0, presses: [] as (Point | undefined)[], isShown: false, isGone: false };
  const surface: CursorSurface = {
    place: (tip) => void state.tips.push(tip),
    stackAbove: () => {
      if (state.isGone) {
        throw new Error('Invalid media source id');
      }

      state.stacked++;
      state.isShown = true;
    },
    setLabel: () => {},
    press: () => void state.presses.push(state.tips.at(-1)),
    hide: () => void (state.isShown = false),
    close: () => {}
  };
  const cursor = new WindowCursor(surface, async () => state.windows.map((window) => ({ ...window })));

  return { cursor, state, target };
}

test('the cursor follows its window to another display, and is stacked again each time', async () => {
  const { cursor, state, target } = setup();
  await cursor.show({ windowId: 1, offset: { x: 40, y: 50 }, text: '', isClick: true });
  await sleep(50);
  assert.deepEqual(state.presses, [{ x: 140, y: 150 }]);
  const before = state.stacked;
  Object.assign(target, { x: -400, y: -1000 });
  await sleep(250);
  assert.deepEqual(state.tips.at(-1), { x: -360, y: -950 });
  assert.ok(state.stacked > before);
  cursor.close();
});

test('the window is looked up at each step, so one that moved in between is found where it is', async () => {
  const { cursor, state, target } = setup();
  await cursor.show({ windowId: 1, offset: { x: 40, y: 50 }, text: '', isClick: true });
  Object.assign(target, { x: 2000, y: 0 });
  await cursor.show({ windowId: 1, offset: { x: 10, y: 10 }, text: '' });
  await sleep(300);
  assert.deepEqual(state.tips.at(-1), { x: 2010, y: 10 });
  cursor.close();
});

test('a window the caller has just seen is not looked up again, and the follow-up look still corrects the cursor', async () => {
  const { cursor, state, target } = setup();
  let lookups = 0;
  const counting = new WindowCursor(
    {
      place: (tip) => void state.tips.push(tip),
      stackAbove: () => {},
      setLabel: () => {},
      press: () => {},
      hide: () => {},
      close: () => {}
    },
    async () => {
      lookups++;

      return [{ ...target }];
    }
  );
  cursor.close();
  await counting.show({ windowId: 1, offset: { x: 40, y: 50 }, text: '', seen: { x: 100, y: 100, onScreen: true } });
  assert.equal(lookups, 0);
  await sleep(250);
  assert.deepEqual(state.tips.at(-1), { x: 140, y: 150 });
  Object.assign(target, { x: 300, y: 300 });
  await sleep(350);
  assert.ok(lookups > 0);
  assert.deepEqual(state.tips.at(-1), { x: 340, y: 350 });
  counting.close();
});

test('the cursor hides with its window and comes back with it', async () => {
  const { cursor, state, target } = setup();
  await cursor.show({ windowId: 1, offset: { x: 1, y: 1 }, text: '' });
  assert.ok(state.isShown);
  target.onScreen = false;
  await sleep(250);
  assert.ok(!state.isShown);
  target.onScreen = true;
  await sleep(250);
  assert.ok(state.isShown);
  state.isGone = true;
  await sleep(250);
  assert.ok(!state.isShown);
  cursor.close();
});

test('a drag of the window itself leaves the cursor where the drag let go', async () => {
  const { cursor, state, target } = setup();
  await cursor.show({ windowId: 1, offset: { x: 40, y: 10 }, text: '', isClick: true, dragTo: { x: 240, y: 110 } });
  Object.assign(target, { x: 300, y: 200 });
  await sleep(800);
  assert.deepEqual(state.tips.at(-1), { x: 340, y: 210 });
  assert.equal(state.presses.length, 1);
  cursor.close();
});

test('a closed cursor draws nothing more', async () => {
  const { cursor, state } = setup();
  await cursor.show({ windowId: 1, offset: { x: 1, y: 1 }, text: '' });
  cursor.close();
  const drawn = state.tips.length;
  await cursor.show({ windowId: 1, offset: { x: 5, y: 5 }, text: '' });
  await sleep(250);
  assert.equal(state.tips.length, drawn);
  assert.ok(!state.isShown);
});

test('the cursor window stays on the display its tip is on', () => {
  const display = { x: -408, y: -1080, width: 1920, height: 1080 };
  assert.deepEqual(frameFor({ x: 0, y: -500 }, display, SIZE), { corner: { x: -28, y: -528 }, tip: { x: 28, y: 28 } });
  assert.deepEqual(frameFor({ x: 1510, y: -2 }, display, SIZE), { corner: { x: 1212, y: -96 }, tip: { x: 298, y: 94 } });
  assert.deepEqual(frameFor({ x: -408, y: -1080 }, display, SIZE), { corner: { x: -408, y: -1080 }, tip: { x: 0, y: 0 } });
});
