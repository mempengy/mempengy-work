import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isAgreeingToRisk } from '@mempengy/features/computer/server/risky-dialog';
import { actionText, elementTree } from '@mempengy/features/computer/server/results';
import type { SingleStep } from '@mempengy/features/computer/server/plan-steps';

/** Whether clicking the button, or pressing the key, agrees to a risk in a window with these lines. */
function agrees(lines: string[], { button, key }: { button?: string; key?: string }): boolean {
  const elements = lines.map((line, i) => ({ element_token: `t${i}`, element_index: i, role: line.trim().split(' ')[0] }));
  const { nodes } = elementTree(elements, lines.map((line, i) => `${/^ */.exec(line)![0]}- [${i}] ${line.trim()}`).join('\n'));
  const item = nodes.find((node) => node.role === 'Button' && node.words.includes(`(${button})`))?.item;
  assert.ok(key || item, `no button ${button}`);

  return isAgreeingToRisk((key ? { action: 'key', key } : { action: 'click' }) as SingleStep, item, nodes);
}

const sheet = (message: string, ...buttons: string[]) => [
  'AXWindow "Notes"',
  '  AXButton (Share)',
  '  AXSheet',
  `    AXStaticText = "${message}"`,
  ...buttons.map((name) => `    AXButton (${name})`)
];

test('agreeing to a dialog about a loss is risky, whatever its button says', () => {
  const lines = sheet('Are you sure? This can’t be undone.', 'Cancel', 'OK');
  assert.equal(agrees(lines, { button: 'OK' }), true);
  assert.equal(agrees(lines, { button: 'Cancel' }), false);
  assert.equal(agrees(lines, { key: 'return' }), true);
  assert.equal(agrees(lines, { key: 'space' }), true);
  assert.equal(agrees(lines, { key: 'tab' }), false);
  assert.equal(agrees(sheet('“a.txt” already exists.', 'Cancel', 'Continue'), { button: 'Continue' }), true);
  // An alert that is a window of its own.
  assert.equal(agrees(['AXWindow', '  AXStaticText = "Your changes will be lost."', '  AXButton (Cancel)', '  AXButton (Yes)'], { button: 'Yes' }), true);
});

test('refusing to save loses the work, other refusals do not', () => {
  const lines = sheet('Your changes will be lost if you don’t save them.', 'Don’t Save', 'Don’t Close', 'Cancel', 'Save');
  assert.equal(agrees(lines, { button: 'Don’t Save' }), true);
  assert.equal(agrees(lines, { button: 'Don’t Close' }), false);
});

test('ordinary dialogs and windows stay usable in a plan', () => {
  assert.equal(agrees(sheet('Choose a paper size.', 'Cancel', 'OK'), { button: 'OK' }), false);
  // A page or a file name may say anything.
  const save = [...sheet('Save as:', 'Cancel', 'Continue'), '    AXTable', '      AXRow', '        AXStaticText = "Deleted files.txt"'];
  assert.equal(agrees(save, { button: 'Continue' }), false);
  // Not a dialog: nothing to back out of.
  assert.equal(agrees(['AXWindow "Mail"', '  AXStaticText = "Your files were deleted."', '  AXButton (Reply)'], { button: 'Reply' }), false);
});

test('a wrong menu title is answered with the right ones, as data', () => {
  const message = 'invoke_menu: path segment 1 "Nope" was not found under "View". Items there: "Basic", "Scientific"';
  // oxlint-disable-next-line id-denylist -- a field of the driver result
  const refused = { isError: true, errorCode: 'menu_path_unavailable', images: [], data: { refusal: { message } } };
  const text = actionText(refused);
  assert.match(text, /Use the exact titles:\n<window-content[^>]*>\npath segment 1 "Nope".*"Basic", "Scientific"/);
  assert.ok(!text.includes('Look at the window'));
  // oxlint-disable-next-line id-denylist -- a field of the driver result
  assert.match(actionText({ ...refused, data: {} }), /menu_path_unavailable/);
});
