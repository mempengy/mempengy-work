import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ToolMessage } from '@langchain/core/messages';
import { dropOldScreenshots } from '@mempengy/core/agent/screenshots';
import type { ComputerDriver, DriverResult } from '@mempengy/features/computer/server/driver';
import { ControlLock } from '@mempengy/features/computer/server/guard';
import { computerTools } from '@mempengy/features/computer/server/tools';
import { assignIds, changedLines } from '@mempengy/features/computer/server/views';

const APP = 'com.example.notes';

/** A window whose lines the test sets, with new driver tokens at every read. `onAction` may change them. */
function app(first: string[], onAction: (call: { name: string; args: Record<string, unknown>; index: number }) => string[] | void = () => {}) {
  const state = { lines: first, effect: 2, isTruncated: false };
  const done: { name: string; args: Record<string, unknown> }[] = [];
  let reads = 0;
  const base = { pid: 10, appName: 'Notes', layer: 0, onScreen: true, z: 1, x: 0, y: 0, width: 400, height: 300 };
  const driver: ComputerDriver = {
    apps: async () => [{ pid: 10, name: 'Notes', bundleId: APP, running: true }],
    windows: async () => [
      { ...base, windowId: 1, title: 'One' },
      { ...base, windowId: 2, title: 'Two' }
    ],
    call: async (name, args): Promise<DriverResult> => {
      if (name !== 'get_window_state') {
        done.push({ name, args });
        state.lines = onAction({ name, args, index: Number(String(args.element_token).split(':')[1]) }) ?? state.lines;

        // oxlint-disable-next-line id-denylist -- a field of the driver result
        return { isError: false, effect: state.effect, images: [], data: {} };
      }

      reads++;
      const { lines } = state;
      // Plain text has no index in the outline, as with the real driver.
      const isPlain = (line: string) => line.trim().startsWith('AXStaticText');
      const elements = lines.flatMap((line, i) =>
        isPlain(line) ? [] : [{ element_token: `s${reads}:${i}`, element_index: i, role: line.trim().split(' ')[0] }]
      );
      const outline = lines.map((line, i) => `${/^ */.exec(line)![0]}- ${isPlain(line) ? '' : `[${i}] `}${line.trim()}`);

      return {
        isError: false,
        images: [{ mimeType: 'image/jpeg', base64: 'AAAA' }],
        // oxlint-disable-next-line id-denylist -- a field of the driver result
        data: { elements, tree_markdown: outline.join('\n'), screenshot_width: 400, screenshot_height: 300, truncated: state.isTruncated }
      };
    }
  };
  const lock = new ControlLock();
  const tools = computerTools({ driver, lock, worksAlone: () => false, ownPid: 99, settleDelays: [0, 0] });
  const run = async (name: string, args: object = {}) => {
    const out = await (tools.find((tool) => tool.name === name) as unknown as { invoke: (input: unknown, config: unknown) => Promise<unknown> }).invoke(
      { app: APP, window: 1, ...args },
      { configurable: { thread_id: 't' } }
    );

    return Array.isArray(out) ? out.map((part: { text?: string }) => part.text ?? '<image>').join('\n') : String(out);
  };

  const plan = (...steps: object[]) => run('computer_do', { steps });

  return { state, done, run, plan, lock };
}

const BUTTONS = Array.from({ length: 12 }, (_, i) => `  AXButton (Tool ${i + 1})`);
const FORM = ['AXWindow "Form"', '  AXTextField "Name" = "Ada"', '  AXStaticText = "Draft"', ...BUTTONS];

test('an action sends only what changed, and elements keep their ids', async () => {
  const { run, done } = app(FORM, ({ name, args }) => {
    if (name === 'set_value') {
      return [FORM[0], `  AXTextField "Name" = "${args.value}"`, '  AXStaticText = "Draft"', '  AXButton (Undo)', ...BUTTONS];
    }
  });
  assert.match(await run('computer_look'), /\[e2\] TextField "Name" = "Ada"/);
  const view = await run('computer_set_value', { element: 'e2', value: 'Bob' });
  assert.match(view, /~ {3}\[e2\] TextField "Name" = "Bob"/);
  assert.match(view, /\+ {3}\[e\d+\] Button \(Undo\)/);
  assert.ok(!view.includes('Tool 5'), view);
  assert.match(await run('computer_click', { element: 'e14' }), /nothing in its elements changed/);
  // The id from the first look still reaches the same button, under the driver's newest token.
  assert.match(String(done.at(-1)!.args.element_token), /^s\d+:15$/);
  assert.notEqual(done.at(-1)!.args.element_token, 's1:15');
});

test('changes are never sent without the view they build on still in the chat', async () => {
  let count = 0;
  const { run, lock } = app(FORM, () => [FORM[0], `  AXTextField "Name" = "v${++count}"`, ...FORM.slice(2)]);
  const messages: ToolMessage[] = [];
  const shownWindow: number[] = [];
  const say = (content: string, name: string, of = 1) => {
    shownWindow.push(of);
    messages.push(new ToolMessage({ content, name, tool_call_id: String(messages.length) }));
  };

  const isWhole = (text: string) => text.includes('Tool 7');
  let changes = 0;
  say(await run('computer_look'), 'computer_look');
  for (let i = 0; i < 40; i++) {
    // A look at another window and a filtered one push older views out of the chat too.
    const [name, args] = [
      ['computer_click', { element: 'e5' }],
      ['computer_click', { element: 'e6' }],
      ['computer_look', { window: 2 }],
      ['computer_look', { query: 'name' }],
      ['computer_key', { key: 'tab' }]
    ][(i * 7 + (i >> 2)) % 5] as [string, object];
    const text = await run(name, args);
    say(text, name, 'window' in args ? 2 : 1);
    if (text.includes('only what changed')) {
      changes++;
      const kept = dropOldScreenshots(messages);
      assert.ok(
        kept.some((message, at) => shownWindow[at] === 1 && isWhole(String(message.content))),
        `view ${i} has no whole view of its window before it`
      );
    }
  }

  assert.ok(changes > 3, `only ${changes} views were shortened`);
  await run('computer_click', { element: 'e5' });
  lock.release('t');
  // The user may have gone back in the chat, so a new turn starts from the whole window.
  assert.ok(isWhole(await run('computer_click', { element: 'e5' })));
});

test('ids are not carried over between lookalikes once there are more or fewer of them', () => {
  let last = 0;
  const items = (...words: string[]) => words.map((word) => ({ id: '', token: '', role: 'Button', words: word }));
  const newId = () => `e${++last}`;
  const first = items('(Edit)', '(Edit)', '(Save)');
  assignIds(first, [], newId);
  const same = items('(Edit)', '(Edit)', '(Save)');
  assignIds(same, first, newId);
  assert.deepEqual(
    same.map((item) => item.id),
    ['e1', 'e2', 'e3']
  );
  const fewer = items('(Edit)', '(Save)');
  assignIds(fewer, same, newId);
  assert.deepEqual(
    fewer.map((item) => item.id),
    ['e4', 'e3']
  );
  assert.deepEqual(changedLines(['a', '[e1] x', 'b'], ['a', '[e1] y', 'b', 'c']), ['  a', '~ [e1] y', '  b', '+ c']);
  assert.deepEqual(changedLines(['a', 'b'], ['b']), ['- a']);
});

test('a window that could only partly be listed says so, and is always sent as it is', async () => {
  const { run, state, plan } = app(FORM);
  await run('computer_look');
  state.isTruncated = true;
  assert.match(await run('computer_look'), /Only part of this window/);
  const view = await run('computer_click', { element: 'e5' });
  assert.match(view, /Only part of this window/);
  assert.match(view, /Tool 7/);
  assert.match(await plan({ action: 'click', label: 'Nowhere' }), /in the part of the window that could be listed/);
});

test('a plan stops when a step did nothing, but not for what never shows', async () => {
  const quiet = app(FORM);
  quiet.state.effect = 3;
  await quiet.run('computer_look');
  const stopped = await quiet.plan({ action: 'key', key: 'tab' }, { action: 'click', label: 'Tool 1' }, { action: 'click', label: 'Tool 2' });
  assert.match(stopped, /Stopped at step 2 of 3.*may have done nothing/);
  // Clicking into a field only moves the focus.
  assert.match(await quiet.plan({ action: 'key', key: 'tab' }, { action: 'click', label: 'Name' }, { action: 'scroll', direction: 'down' }), /Did all 3/);
  const cut = app(FORM);
  Object.assign(cut.state, { effect: 3, isTruncated: true });
  await cut.run('computer_look');
  assert.match(await cut.plan({ action: 'key', key: 'tab' }, { action: 'click', label: 'Tool 1' }), /Did all 2/);
});

const LIST = [
  'AXWindow "Shop"',
  '  AXTextField "Total" = ""',
  '  AXTable',
  '    AXRow',
  '      AXStaticText = "Milk"',
  '      AXCheckBox "Bought" = "0"',
  '    AXRow',
  '      AXStaticText = "Eggs"',
  '      AXCheckBox "Bought" = "0"',
  '    AXRow',
  '      AXStaticText = "Bread, no button"',
  '  AXScrollArea (Sum)',
  '    AXStaticText = "\u200e1,250"'
];

const shop = () => {
  let lines = LIST;

  return app(LIST, ({ name, args, index }) => {
    lines = lines.map((line, i) => (i === index && name !== 'type_text' ? line.replace(/= ".*"/, `= "${name === 'click' ? 1 : String(args.value)}"`) : line));

    return lines;
  });
};

test('a repeat does its steps for every row, telling alike elements apart by what is near them', async () => {
  const { run, plan, done } = shop();
  await run('computer_look');
  const tick = { action: 'click', role: 'CheckBox', near: '{item}' };
  const result = await plan({ action: 'repeat', names: ['item'], rows: [['Eggs'], ['Milk']], steps: [tick] });
  assert.match(result, /Did all 1 steps/);
  assert.deepEqual(
    done.map(({ args }) => String(args.element_token).split(':')[1]),
    ['8', '5']
  );
  assert.match(await plan({ action: 'click', role: 'CheckBox' }), /2 elements match.*say what it is near/);
  // Its row has no box, and the others' boxes are not in it.
  assert.match(
    await plan({ action: 'repeat', names: ['item'], rows: [['Bread, no button']], steps: [tick] }),
    /Stopped at step 1 of 1, row 1 of 1, its step 1/
  );
  assert.equal(done.length, 2);
});

test('what is read is told, and can be written into a field', async () => {
  const { run, plan, done } = shop();
  await run('computer_look');
  const result = await plan(
    { action: 'read', label: 'Sum', as: 'sum' },
    { action: 'set_value', label: 'Total', value: 'Sum: {sum} {other}' },
    { action: 'repeat', names: ['item'], rows: [['Milk'], ['Eggs']], steps: [{ action: 'read', role: 'CheckBox', near: '{item}', as: 'bought' }] }
  );
  assert.match(result, /What was read:\n<window-content[^>]*>\nsum: 1,250\nbought \(row 1\): 0\nbought \(row 2\): 0/);
  assert.equal(done[0].args.value, 'Sum: 1,250 {other}');
});

test('a value from the window cannot press Enter, choose a target, or be used before it is read', async () => {
  const lines = ['AXWindow "Form"', '  AXTextArea "Note" = "one', 'two"', '  AXButton (Go)'];
  const { run, plan, done } = app(lines.filter((line) => line !== 'two"').map((line) => (line.includes('Note') ? '  AXTextArea "Note" = "one\ntwo"' : line)));
  await run('computer_look');
  const read = { action: 'read', label: 'Note', as: 'note' };
  assert.match(await plan(read, { action: 'type', text: '{note}', isHarmless: true }), /typing that presses Enter/);
  assert.match(await plan(read, { action: 'click', label: '{note}' }), /to choose its target/);
  assert.match(await plan({ action: 'type', text: '{note}' }, read), /before it is read/);
  assert.equal(done.length, 0);
  assert.match(await plan(read, { action: 'set_value', label: 'Note', value: '{note}!' }), /Did all 2/);
  assert.equal(done[0].args.value, 'one\ntwo!');
});

test('a repeat is checked whole before its first step, and never sends or deletes', async () => {
  const { run, plan, done } = shop();
  await run('computer_look');
  const type = { action: 'type', text: '{line}' };
  assert.match(await plan({ action: 'repeat', names: ['line'], rows: [['a'], ['b\n']], steps: [type] }), /Enter may send/);
  assert.match(await plan({ action: 'repeat', names: ['line', 'x'], rows: [['a']], steps: [type] }), /1 values for 2 names/);
  assert.match(await plan({ action: 'repeat', steps: [type] }), /needs steps, names and rows/);
  const many = { action: 'repeat', names: ['line'], rows: Array.from({ length: 50 }, () => ['a']), steps: Array.from({ length: 5 }, () => type) };
  assert.match(await plan(many), /comes to 250 steps/);
  assert.equal(done.length, 0);
  const mail = app(['AXWindow "Mail"', '  AXButton (Send)']);
  await mail.run('computer_look');
  assert.match(await mail.plan({ action: 'repeat', names: ['b'], rows: [['Send']], steps: [{ action: 'click', label: '{b}' }] }), /may send, pay or delete/);
  assert.equal(mail.done.length, 0);
});

test('a plan does not say yes to a dialog about a loss, but may back out of it', async () => {
  const dialog = ['AXWindow "Notes"', '  AXSheet', '    AXStaticText = "This can’t be undone."', '    AXButton (Cancel)', '    AXButton (OK)'];
  const { run, plan, done } = app(dialog);
  await run('computer_look');
  assert.match(await plan({ action: 'click', label: 'OK' }), /Stopped at step 1 of 1 \(click\).*may not be undone\. Ask the user/);
  assert.match(await plan({ action: 'key', key: 'return', isHarmless: true }), /may not be undone/);
  assert.equal(done.length, 0);
  assert.match(await plan({ action: 'click', label: 'Cancel' }), /Did all 1/);
});
