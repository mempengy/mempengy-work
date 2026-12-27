import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { AppInfo, ComputerDriver, DriverResult, WindowInfo } from '@mempengy/features/computer/server/driver';
import { ControlLock } from '@mempengy/features/computer/server/guard';
import { computerTools, type ComputerDeps } from '@mempengy/features/computer/server/tools';

const NOTES = 'com.example.notes';
const CHROME = 'com.google.Chrome';

interface Placed {
  line: string;
  /** Left, top, width and height, on screen. */
  box: [left: number, top: number, width: number, height: number];
}

const FORM: Placed[] = [
  { line: 'AXWindow "Form"', box: [100, 100, 400, 300] },
  { line: 'AXScrollArea', box: [100, 100, 400, 200] },
  { line: 'AXTextArea', box: [110, 110, 380, 180] },
  { line: 'AXButton (Save)', box: [110, 350, 50, 20] },
  { line: 'AXButton (Send)', box: [200, 350, 50, 20] },
  { line: 'AXButton', box: [300, 350, 50, 20] },
  { line: 'AXImage "Map"', box: [400, 350, 50, 20] }
];

const windowOf = (windowId: number, pid: number, title: string): WindowInfo => ({
  windowId,
  pid,
  appName: title,
  title,
  layer: 0,
  onScreen: true,
  z: 1,
  x: 100,
  y: 100,
  width: 400,
  height: 300
});

/** Apps with the form in every window. Screenshots are twice the window's size in points. */
function desktop({
  placed = FORM,
  windows = [windowOf(1, 10, 'Form')],
  isLocked = false
}: { placed?: Placed[]; windows?: WindowInfo[]; isLocked?: boolean } = {}) {
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  let reads = 0;
  const apps: AppInfo[] = [
    { pid: 10, name: 'Notes', bundleId: NOTES, running: true },
    { pid: 20, name: 'Google Chrome', bundleId: CHROME, running: true },
    { pid: 0, name: 'Maps', bundleId: 'com.example.maps', running: false }
  ];
  const driver: ComputerDriver = {
    apps: async () => apps,
    windows: async () => windows,
    call: async (name, args): Promise<DriverResult> => {
      calls.push({ name, args });
      if (name !== 'get_window_state') {
        // oxlint-disable-next-line id-denylist -- a field of the driver result
        return isLocked ? { isError: true, errorCode: 'screen_locked', images: [], data: {} } : { isError: false, effect: 2, images: [], data: {} };
      }

      reads++;
      const elements = placed.map(({ line, box: [left, top, width, height] }, i) => ({
        element_token: `s${reads}:${i}`,
        element_index: i,
        role: line.split(' ')[0],
        frame: { x: left, y: top, w: width, h: height }
      }));

      return {
        isError: false,
        images: [{ mimeType: 'image/jpeg', base64: 'AAAA' }],
        // oxlint-disable-next-line id-denylist -- a field of the driver result
        data: { elements, tree_markdown: placed.map(({ line }, i) => `- [${i}] ${line}`).join('\n'), screenshot_width: 800, screenshot_height: 600 }
      };
    }
  };

  return { driver, calls, done: () => calls.filter((call) => call.name !== 'get_window_state') };
}

function toolsFor(driver: ComputerDriver, more: Partial<ComputerDeps> = {}) {
  const lock = new ControlLock();
  const tools = computerTools({ driver, lock, worksAlone: () => false, ownPid: 99, settleDelays: [0, 0], ...more });
  const run = async (name: string, args: object) =>
    JSON.stringify(
      await (tools.find((tool) => tool.name === name) as unknown as { invoke: (input: unknown, config: unknown) => Promise<unknown> }).invoke(args, {
        configurable: { thread_id: 't' }
      })
    );
  const plan = (...steps: object[]) => run('computer_do', { app: NOTES, window: 1, steps });

  return { run, plan, lock };
}

const ask = (apps: string[], high_risk_apps?: string[]) => ({ reason: 'To write a note.', apps, ...(high_risk_apps ? { high_risk_apps } : {}) });

test('access brings the only window of the app along, ready to act on', async () => {
  const { driver, done } = desktop();
  const { run } = toolsFor(driver);
  const answer = await run('computer_request_access', ask(['notes']));
  assert.match(answer, /You may use the computer/);
  assert.match(answer, /window 1 \\"Form\\"/);
  assert.match(answer, /\[e4\] Button \(Save\)/);
  assert.match(answer, /image_url/);
  await run('computer_click', { app: NOTES, window: 1, element: 'e4' });
  assert.equal(done()[0].args.element_token, 's1:3');
});

test('access names several windows without reading them, and says when an app has none', async () => {
  const { driver, calls } = desktop({ windows: [windowOf(1, 10, 'Form'), windowOf(2, 10, 'Other')] });
  const { run } = toolsFor(driver);
  const answer = await run('computer_request_access', ask(['Notes', 'Maps']));
  assert.match(answer, /window 1 .*window 2 /);
  assert.match(answer, /com\.example\.maps\) has no window open/);
  assert.match(await run('computer_request_access', ask(['Nowhere'])), /None of these apps/);
  assert.equal(calls.length, 0);
});

test('access shows nothing of a high-risk app that is not allowed, nor of any app when refused', async () => {
  const { driver, calls } = desktop({ windows: [windowOf(2, 20, 'My bank')] });
  const answer = await toolsFor(driver).run('computer_request_access', ask(['Google Chrome'], [CHROME]));
  assert.match(answer, /high-risk/);
  assert.ok(!answer.includes('My bank'));
  const denied = await toolsFor(driver, { access: () => 'denied', allowsApp: () => true }).run('computer_request_access', ask(['Google Chrome'], [CHROME]));
  assert.ok(!denied.includes('window 2') && !denied.includes('My bank'));
  assert.equal(calls.length, 0);
  assert.match(await toolsFor(driver, { allowsApp: () => true }).run('computer_request_access', ask([], [CHROME])), /My bank/);
});

test('the first look brings a screenshot, unless it is turned down or filtered', async () => {
  const look = { app: NOTES, window: 1 };
  const { run } = toolsFor(desktop().driver);
  assert.match(await run('computer_look', look), /image_url/);
  assert.doesNotMatch(await run('computer_look', look), /image_url/);
  assert.doesNotMatch(await toolsFor(desktop().driver).run('computer_look', { ...look, screenshot: false }), /image_url/);
  assert.doesNotMatch(await toolsFor(desktop().driver).run('computer_look', { ...look, query: 'save' }), /image_url/);
});

test('several lines go into a field in one step, and an unmarked Enter stops a plan before it starts', async () => {
  const { driver, done } = desktop();
  const { run, plan } = toolsFor(driver);
  await run('computer_look', { app: NOTES, window: 1 });
  const refused = await plan({ action: 'click', label: 'Save' }, { action: 'type', text: 'a\nb' });
  assert.match(refused, /none of the steps was done.*set_value/);
  assert.equal(done().length, 0);
  assert.match(await plan({ action: 'set_value', element: 'e3', value: 'Milk\nEggs\nBread' }), /Did all 1 steps/);
  assert.equal(done()[0].args.value, 'Milk\nEggs\nBread');
});

test('a point in a plan clicks the control under it, found again after the window is read', async () => {
  const { driver, done } = desktop();
  const { run, plan } = toolsFor(driver);
  await run('computer_look', { app: NOTES, window: 1 });
  // Screenshot pixels, two to a point, from the window's corner: in the text area, then on Save.
  assert.match(await plan({ action: 'click', x: 200, y: 100 }, { action: 'click', x: 40, y: 520 }), /Did all 2 steps/);
  assert.deepEqual(
    done().map(({ args }) => [String(args.element_token).split(':')[1], args.x]),
    [
      ['2', undefined],
      ['3', undefined]
    ]
  );
});

test('a point that may send, or that hits nothing certain, is not clicked', async () => {
  const { driver, done } = desktop();
  const { run, plan } = toolsFor(driver);
  assert.match(await plan({ action: 'click', x: 40, y: 520 }), /No screenshot/);
  await run('computer_look', { app: NOTES, window: 1 });
  assert.match(await plan({ action: 'click', x: 220, y: 520 }), /may send, pay or delete/);
  // A button with no name, a picture, and nothing at all.
  assert.match(await plan({ action: 'click', x: 420, y: 520 }), /no name/);
  assert.match(await plan({ action: 'click', x: 620, y: 520 }), /no known control/);
  assert.match(await plan({ action: 'click', x: 120, y: 440 }), /no known control/);
  assert.match(await plan({ action: 'type', text: 'x', x: 200, y: 100 }), /only click does/);
  assert.equal(done().length, 0);
  const withSheet = desktop({ placed: [...FORM, { line: 'AXSheet "Sure?"', box: [100, 320, 400, 80] }] });
  const sheet = toolsFor(withSheet.driver);
  await sheet.run('computer_look', { app: NOTES, window: 1 });
  assert.match(await sheet.plan({ action: 'click', x: 40, y: 520 }), /dialog is open/);
  assert.equal(withSheet.done().length, 0);
});

test('a locked screen ends the use of the computer until the next turn', async () => {
  const { driver, calls } = desktop({ isLocked: true });
  const { run, plan, lock } = toolsFor(driver);
  await run('computer_look', { app: NOTES, window: 1 });
  assert.match(await run('computer_click', { app: NOTES, window: 1, element: 'e4' }), /ask the user to unlock/);
  const before = calls.length;
  assert.match(await run('computer_look', { app: NOTES, window: 1 }), /screen is locked/);
  assert.match(await plan({ action: 'key', key: 'tab' }), /screen is locked/);
  assert.equal(calls.length, before);
  lock.release('t');
  assert.match(await run('computer_look', { app: NOTES, window: 1 }), /Button \(Save\)/);
  // Inside a plan too, which stops there.
  assert.match(await plan({ action: 'click', label: 'Save' }, { action: 'key', key: 'tab' }), /Stopped at step 1 of 2.*screen is locked/);
  assert.match(await run('computer_list', {}), /screen is locked/);
});
