import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ComputerDriver, DriverResult } from '@mempengy/features/computer/server/driver';
import { blockedMenu, ControlLock } from '@mempengy/features/computer/server/guard';
import { computerTools } from '@mempengy/features/computer/server/tools';

const APP = 'com.example.notes';

/**
 * A form with two fields and two buttons. Every read gives its elements new tokens, as the driver does, and Save adds a line
 * saying so. `opensWindowOn` names a call that makes a second window appear.
 */
function form(opensWindowOn?: string) {
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  const fields: Record<string, string> = {};
  let reads = 0;
  let isSaved = false;
  let isOpen = false;
  const names = ['AXWindow "Form"', 'AXTextField "Name"', 'AXTextField "City"', 'AXButton (Save)', 'AXButton (Delete)', 'AXButton "Help"', 'AXButton "More"'];
  const window = (windowId: number) => ({
    windowId,
    pid: 10,
    appName: 'Notes',
    title: 'Form',
    layer: 0,
    onScreen: true,
    z: 1,
    x: 0,
    y: 0,
    width: 400,
    height: 300
  });
  // oxlint-disable-next-line id-denylist -- `data` is a field of the driver result
  const ok = (data: Record<string, unknown> = {}, images: DriverResult['images'] = []): DriverResult => ({
    isError: false,
    effect: 2,
    images,
    // oxlint-disable-next-line id-denylist -- `data` is a field of the driver result
    data
  });
  const driver: ComputerDriver = {
    apps: async () => [{ pid: 10, name: 'Notes', bundleId: APP, running: true }],
    windows: async () => (isOpen ? [window(1), window(2)] : [window(1)]),
    call: async (name, args) => {
      calls.push({ name, args });
      isOpen ||= name === opensWindowOn;
      if (name === 'set_value') {
        fields[String(args.element_token).split(':')[1]] = String(args.value);
      }

      isSaved ||= name === 'click' && String(args.element_token).endsWith(':3');
      if (name !== 'get_window_state') {
        return ok();
      }

      reads++;
      const elements = names.map((line, i) => ({ element_token: `s${reads}:${i}`, element_index: i, role: line.split(' ')[0] }));
      const lines = names.map((line, i) => `- [${i}] ${line}${fields[i] ? ` = "${fields[i]}"` : ''}`);
      const tree_markdown = [...lines, ...(isSaved ? ['- AXStaticText = "Saved"'] : [])].join('\n');

      // oxlint-disable-next-line id-denylist -- `data` is a field of the driver result
      return ok({ elements, tree_markdown, screenshot_width: 400, screenshot_height: 300 }, [{ mimeType: 'image/jpeg', base64: 'AAAA' }]);
    }
  };
  const tools = computerTools({ driver, lock: new ControlLock(), worksAlone: () => false, ownPid: 99, settleDelays: [0, 0] });
  const run = async (name: string, args: object) =>
    JSON.stringify(
      await (tools.find((tool) => tool.name === name) as unknown as { invoke: (input: unknown, config: unknown) => Promise<unknown> }).invoke(
        { app: APP, window: 1, ...args },
        { configurable: { thread_id: 't' } }
      )
    );
  const done = () => calls.filter((call) => call.name !== 'get_window_state');

  return { run, calls, done };
}

test('steps run in order, finding their targets again though every read renames them', async () => {
  const { run, done } = form();
  await run('computer_look', {});
  const result = await run('computer_do', {
    steps: [
      { action: 'set_value', element: 'e2', value: 'Ada' },
      { action: 'set_value', element: 'e3', value: 'London' },
      { action: 'click', role: 'Button', label: 'Save' },
      { action: 'expect', text: 'saved' }
    ]
  });
  assert.match(result, /Did all 4 steps/);
  assert.deepEqual(
    done().map((call) => [call.name, String(call.args.element_token).split(':')[1]]),
    [
      ['set_value', '1'],
      ['set_value', '2'],
      ['click', '3']
    ]
  );
  // The second field was aimed at with its token from a later read, not the model's.
  assert.notEqual(done()[1].args.element_token, 's1:2');
});

test('steps stop at the first that fails, and say which', async () => {
  const { run, done } = form();
  await run('computer_look', {});
  const result = await run('computer_do', {
    steps: [
      { action: 'click', label: 'Nowhere' },
      { action: 'key', key: 'tab' }
    ]
  });
  assert.match(result, /Stopped at step 1 of 2/);
  assert.equal(done().length, 0);
  assert.match(await run('computer_do', { steps: [{ action: 'expect', text: 'never' }] }), /did not appear/);
});

test('a control that may delete is left for the user to agree to', async () => {
  const { run, done } = form();
  await run('computer_look', {});
  assert.match(await run('computer_do', { steps: [{ action: 'click', element: 'e5' }] }), /Ask the user/);
  assert.equal(done().length, 0);
});

test('an Enter not marked harmless is left out of a plan, as a key or a line break', async () => {
  const { run, done } = form();
  await run('computer_look', {});
  for (const step of [
    { action: 'key', key: 'return' },
    { action: 'key', key: 'Enter', modifiers: ['cmd'] },
    { action: 'type', text: 'on my way\n' }
  ]) {
    assert.match(await run('computer_do', { steps: [step] }), /Enter may send/);
  }

  assert.equal(done().length, 0);
});

test('an Enter marked harmless is pressed and the plan goes on', async () => {
  const { run, done } = form();
  await run('computer_look', {});
  const result = await run('computer_do', {
    steps: [
      { action: 'type', text: 'milk\neggs', isHarmless: true },
      { action: 'key', key: 'return', isHarmless: true },
      { action: 'key', key: 'tab' }
    ]
  });
  assert.match(result, /Did all 3 steps/);
  assert.deepEqual(
    done().map((call) => call.name),
    ['type_text', 'press_key', 'press_key']
  );
});

test('another window stops the steps', async () => {
  const { run, done } = form('press_key');
  const result = await run('computer_do', {
    steps: [
      { action: 'key', key: 'tab' },
      { action: 'type', text: 'x' }
    ]
  });
  assert.match(result, /opened another window/);
  assert.deepEqual(
    done().map((call) => call.name),
    ['press_key']
  );
});

test('a plan with a system shortcut does none of its steps', async () => {
  const { run, calls } = form();
  const result = await run('computer_do', {
    steps: [
      { action: 'type', text: 'x' },
      { action: 'key', key: 'q', modifiers: ['cmd', 'shift'] }
    ]
  });
  assert.match(result, /not allowed/);
  assert.equal(calls.length, 0);
});

test('menu commands go to the app, and those that reach past it are refused', async () => {
  const { run, done } = form();
  assert.match(await run('computer_menu', { path: ['File', 'Export…'] }), /The window now/);
  assert.deepEqual(done()[0].args.path, ['File', 'Export…']);
  for (const path of [
    ['Apple', 'Shut Down…'],
    ['Notes', 'Quit Notes'],
    ['Notes', 'Services', 'Run Script'],
    ['Apple', 'Sleep']
  ]) {
    assert.ok(blockedMenu(path), path.join(' > '));
    assert.match(await run('computer_menu', { path }), /not allowed/);
  }

  assert.equal(done().length, 1);
});

test('a look after the first sends text alone when the elements are enough, and filters it on request', async () => {
  const { run, calls } = form();
  assert.match(await run('computer_look', {}), /image_url/);
  const plain = await run('computer_look', {});
  assert.ok(!plain.includes('image_url'));
  assert.equal(calls.length, 2);
  assert.match(await run('computer_look', { screenshot: true }), /image_url/);
  const filtered = await run('computer_look', { query: 'textfield' });
  assert.match(filtered, /2 of 7 lines match/);
  assert.ok(!filtered.includes('Help'));
});
