import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ComputerDriver } from '@mempengy/features/computer/server/driver';
import { AppGrants, ControlLock } from '@mempengy/features/computer/server/guard';
import type { ComputerDeps } from '@mempengy/features/computer/server/session';
import { computerTools } from '@mempengy/features/computer/server/tools';

const TEXT = 'com.apple.TextEdit';
const TERMINAL = 'com.apple.Terminal';

/** Apps with one window each, whose id is the app's pid. */
const APPS = [
  { pid: 10, name: 'TextEdit', bundleId: TEXT, running: true },
  { pid: 20, name: 'Terminal', bundleId: TERMINAL, running: true },
  // Another copy of Mempengy, so its process is not the one the tools know as their own.
  { pid: 30, name: 'Mempengy', bundleId: 'com.mempengy.work', running: true },
  { pid: 40, name: 'Nameless', bundleId: '', running: true },
  { pid: 50, name: 'Notes', bundleId: 'com.example.notes', running: true },
  { pid: 0, name: 'Notes', bundleId: 'com.apple.Notes', running: false }
];

function setup(thread: string, more: Partial<ComputerDeps> = {}) {
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  const driver: ComputerDriver = {
    apps: async () => APPS,
    windows: async () =>
      APPS.filter((app) => app.running).map(({ pid, name }) => ({
        windowId: pid,
        pid,
        appName: name,
        title: name,
        layer: 0,
        onScreen: true,
        z: 1,
        x: 0,
        y: 0,
        width: 400,
        height: 300
      })),
    call: async (name, args) => {
      calls.push({ name, args });

      // oxlint-disable-next-line id-denylist -- a field of the driver result
      return { isError: false, effect: 2, images: [], data: { elements: [], tree_markdown: '' } };
    }
  };
  const grants = new AppGrants();
  const tools = computerTools({ driver, grants, lock: new ControlLock(), worksAlone: () => false, ownPid: 99, settleDelays: [0, 0], ...more });
  const run = async (name: string, args: object) => {
    const wanted = tools.find((tool) => tool.name === name) as unknown as { invoke: (input: unknown, config: unknown) => Promise<unknown> };

    return JSON.stringify(await wanted.invoke(args, { configurable: { thread_id: thread } }));
  };

  return { run, calls, grants };
}

const allowsTerminal = { allowsApp: (_: string, app: string) => app === TERMINAL };
const key = (app: string, window: number) => ({ app, window, key: 'tab' });

test('a window can be named by its app’s name, and access is recorded under the id', async () => {
  const { run, calls, grants } = setup('names');
  for (const app of [TEXT, 'TextEdit', 'textedit ']) {
    assert.match(await run('computer_key', key(app, 10)), /not confirmed/);
  }

  assert.equal(calls.filter((call) => call.name === 'press_key' || call.name === 'hotkey').length, 3);
  assert.ok(grants.granted('names', TEXT));
  assert.ok(!grants.granted('names', 'TextEdit'));
  assert.match(await run('computer_key', key('Calculator', 10)), /does not belong/);
  assert.match(await run('computer_key', key('Text', 10)), /does not belong/);
});

test('a name opens no app that its id would not', async () => {
  const { run, calls, grants } = setup('risk');
  assert.match(await run('computer_key', key('Terminal', 20)), /com\.apple\.Terminal is a high-risk app/);
  assert.match(await run('computer_look', { app: 'terminal', window: 20 }), /high-risk/);
  assert.match(await run('computer_do', { app: 'Terminal', window: 20, steps: [{ action: 'key', key: 'tab' }] }), /high-risk/);
  assert.match(await run('computer_open_app', { app: 'Terminal' }), /high-risk/);
  // The harmless app's name does not help with the other's window.
  assert.match(await run('computer_key', key('TextEdit', 20)), /does not belong/);
  assert.match(await run('computer_key', key('Mempengy', 30)), /off limits/);
  assert.match(await run('computer_open_app', { app: 'Mempengy' }), /off limits/);
  assert.match(await run('computer_key', key('Nameless', 40)), /off limits/);
  assert.equal(calls.length, 0);
  assert.ok(!grants.granted('risk', TERMINAL));

  const allowed = setup('risk-allowed', allowsTerminal);
  assert.match(await allowed.run('computer_key', key('Terminal', 20)), /not confirmed/);
  assert.match(await allowed.run('computer_open_app', { app: 'Terminal' }), /Started/);
  assert.deepEqual(allowed.calls.at(-1), { name: 'launch_app', args: { bundle_id: TERMINAL } });
});

test('an app is opened by name only when one app has it', async () => {
  const { run, calls } = setup('open');
  assert.match(await run('computer_open_app', { app: 'textedit' }), /Started/);
  assert.match(await run('computer_open_app', { app: 'Notes' }), /Several apps are called Notes: com\.example\.notes, com\.apple\.Notes/);
  assert.match(await run('computer_open_app', { app: 'com.apple.Notes' }), /Started/);
  // One the driver does not list is left for the system to look up.
  assert.match(await run('computer_open_app', { app: 'com.example.unlisted' }), /Started/);
  assert.deepEqual(
    calls.map((call) => call.args.bundle_id),
    [TEXT, 'com.apple.Notes', 'com.example.unlisted']
  );
});
