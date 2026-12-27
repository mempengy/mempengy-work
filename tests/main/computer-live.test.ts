import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AppInfo, WindowInfo } from '@mempengy/features/computer/server/driver';
import { LiveComputer } from '@mempengy/features/computer/server/live';
import type { ComputerSessionState } from '@mempengy/shared/features/computer/common/rules';

const calculator: WindowInfo = { windowId: 7, pid: 1, appName: 'Calculator', title: '', layer: 0, onScreen: true, z: 0, x: 0, y: 0, width: 200, height: 300 };

function setup() {
  const windows = [{ ...calculator }];
  const apps: AppInfo[] = [{ pid: 1, name: 'Calculator', bundleId: 'com.apple.calculator', running: true }];
  const changes: (ComputerSessionState | null)[] = [];
  const live = new LiveComputer({ apps: async () => apps, windows: async () => windows }, (state) => changes.push(state), 5);

  return { windows, changes, live };
}

const later = () => new Promise((done) => setTimeout(done, 30));

test('names the window a step is in, and follows it off screen', async (context) => {
  const { windows, live } = setup();
  context.after(() => live.hold(null));
  live.hold('chat');
  await live.note({ text: 'Looking at Calculator', windowId: 7 });
  assert.deepEqual(live.state, {
    threadId: 'chat',
    doing: 'Looking at Calculator',
    window: { windowId: 7, appName: 'Calculator', bundleId: 'com.apple.calculator', isOnScreen: true }
  });

  windows[0].onScreen = false;
  await later();
  assert.equal(live.state?.window?.isOnScreen, false);

  windows.length = 0;
  await later();
  assert.equal(live.state?.window, undefined);
});

test('keeps the window through a step that names none', async (context) => {
  const { live } = setup();
  context.after(() => live.hold(null));
  live.hold('chat');
  await live.note({ text: 'Looking at Calculator', windowId: 7 });
  await live.note({ text: 'Opening textedit' });
  assert.equal(live.state?.window?.windowId, 7);
  assert.equal(live.state?.doing, 'Opening textedit');
});

test('has no window once the computer is let go, also for a step still being looked up', async () => {
  const { live, changes } = setup();
  live.hold('chat');
  const noted = live.note({ text: 'Looking at Calculator', windowId: 7 });
  live.hold(null);
  await noted;
  await later();
  assert.equal(live.state, null);
  assert.equal(changes.at(-1), null);
});

test('ignores a step when no chat holds the computer', async () => {
  const { live, changes } = setup();
  await live.note({ text: 'Clicking', windowId: 7 });
  assert.deepEqual(changes, []);
});
