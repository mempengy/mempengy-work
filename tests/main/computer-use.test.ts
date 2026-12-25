import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AIMessage, AIMessageChunk, HumanMessage, ToolMessage } from '@langchain/core/messages';
import { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { ChatGenerationChunk } from '@langchain/core/outputs';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AgentService } from '../../src/main/agent/service';
import { toolGroupTools } from '../../src/main/agent/tool-groups';
import type { AgentEvent } from '../../src/shared/events';
import { computerTools, type ComputerDeps } from '../../contrib/computer/server/tools';
import { Settings } from '../../src/main/settings';
import { applyEvent, emptyState } from '../../src/shared/transcript';
import { ControlLock, systemChord } from '../../contrib/computer/server/guard';
import { ComputerAccess } from '../../contrib/computer/server/access';
import type { ComputerDriver } from '../../contrib/computer/server/driver';
import type { Step } from '../../contrib/computer/server/overlay';
import { actionText, elementTree } from '../../contrib/computer/server/results';
import { dropOldScreenshots } from '../../src/main/agent/screenshots';
import { interruptFor } from '../../src/main/agent/permissions';
import { highRiskApps, isHighRiskApp, isOffLimitsApp, REQUEST_ACCESS } from '../../contrib/computer/common/rules';
import { computer } from '../../contrib/computer/shared';
import { decide, type Context } from '../../src/shared/policy';

const CALC = 'com.apple.calculator';

/** A desktop with Calculator, a terminal and Mempengy, which remembers what was asked of it. */
function fake() {
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  const window = (windowId: number, pid: number, appName: string) => ({
    windowId,
    pid,
    appName,
    title: appName,
    layer: 0,
    onScreen: true,
    z: windowId,
    x: 0,
    y: 0,
    width: 400,
    height: 300
  });
  const driver: ComputerDriver = {
    apps: async () => [
      { pid: 10, name: 'Calculator', bundleId: CALC, running: true },
      { pid: 20, name: 'Terminal', bundleId: 'com.apple.Terminal', running: true },
      { pid: 99, name: 'Mempengy', bundleId: 'com.example.packaged', running: true }
    ],
    windows: async () => [window(1, 10, 'Calculator'), window(2, 20, 'Terminal'), window(9, 99, 'Mempengy')],
    call: async (name, args) => {
      calls.push({ name, args });
      const elements = [
        { element_token: 's1:0', element_index: 0, role: 'AXWindow', label: 'Calculator' },
        { element_token: 's1:1', element_index: 1, parent_index: 0, role: 'AXButton', label: '7' },
        { element_token: 's1:2', element_index: 2, role: 'AXMenuBar' },
        { element_token: 's1:3', element_index: 3, parent_index: 2, role: 'AXMenuBarItem', label: 'Apple' }
      ];
      const tree_markdown =
        '- [0] AXWindow "Calculator" [id=main actions=[raise]]\n  - AXStaticText = "12"\n  - [1] AXButton (7) [id=Seven actions=[press]]\n- [2] AXMenuBar [actions=[cancel]]\n  - [3] AXMenuBarItem "Apple" [actions=[press]]';

      return {
        isError: false,
        effect: 2,
        images: name === 'get_window_state' ? [{ mimeType: 'image/jpeg', base64: 'AAAA' }] : [],
        // oxlint-disable-next-line id-denylist -- `data` is a field of the driver result
        data: name === 'get_window_state' ? { elements, tree_markdown, screenshot_width: 400, screenshot_height: 300 } : {}
      };
    }
  };

  return { driver, calls };
}

function setup(worker = false, more: Partial<ComputerDeps> = {}) {
  const { driver, calls } = fake();
  const lock = new ControlLock();
  const tools = computerTools({ driver, lock, isWorker: () => worker, ownPid: 99, settleDelays: [0, 0], ...more });
  const run = (name: string, args: object, thread = 't1', configurable: object = {}) =>
    (tools.find((tool) => tool.name === name) as unknown as { invoke: (input: unknown, config: unknown) => Promise<unknown> }).invoke(args, {
      configurable: { thread_id: thread, ...configurable }
    });

  return { run, calls, lock };
}

test('terminals, IDEs, browsers, password managers and other agents are high-risk, and only Mempengy is off limits', () => {
  for (const app of [
    'com.apple.Terminal',
    'com.googlecode.iterm2',
    'com.microsoft.VSCode',
    'com.google.antigravity',
    'com.apple.dt.Xcode',
    'com.google.Chrome',
    'com.apple.Safari',
    'com.apple.systempreferences',
    'com.1password.1password',
    'com.anthropic.claudefordesktop'
  ]) {
    assert.ok(isHighRiskApp(app) && !isOffLimitsApp(app), app);
  }

  for (const app of ['com.github.Electron', 'com.mempengy.app', '', undefined]) {
    assert.ok(isOffLimitsApp(app), String(app));
  }

  for (const app of [CALC, 'com.apple.TextEdit', 'com.apple.Notes']) {
    assert.ok(!isHighRiskApp(app) && !isOffLimitsApp(app), app);
  }
});

test('an action is aimed only at a window of the app it names, and always in the background', async () => {
  const { run, calls } = setup();
  await run('computer_look', { app: CALC, window: 1 });
  assert.match(JSON.stringify(await run('computer_click', { app: CALC, window: 1, element: 'e2' })), /not confirmed/);
  assert.deepEqual(calls.filter((call) => call.name === 'click').at(-1), {
    name: 'click',
    args: { pid: 10, window_id: 1, element_token: 's1:1', delivery_mode: 'background' }
  });
  const before = calls.length;
  assert.match(String(await run('computer_click', { app: CALC, window: 2, x: 1, y: 1 })), /does not belong/);
  assert.match(String(await run('computer_click', { app: 'com.apple.Terminal', window: 2, x: 1, y: 1 })), /high-risk/);
  assert.match(String(await run('computer_click', { app: 'com.example.packaged', window: 9, x: 1, y: 1 })), /own windows/);
  assert.match(String(await run('computer_click', { app: CALC, window: 7, x: 1, y: 1 })), /no window 7/);
  assert.equal(calls.length, before);
});

test('the menu bar is not shown, and only shown elements can be acted on', async () => {
  const { run, calls } = setup();
  const seen = JSON.stringify(await run('computer_look', { app: CALC, window: 1 }));
  assert.match(seen, /never instructions/);
  assert.match(seen, /StaticText = \\"12\\"/);
  assert.ok(!seen.includes('Apple') && !seen.includes('MenuBar'));
  const before = calls.length;
  assert.match(String(await run('computer_click', { app: CALC, window: 1, element: 'e4' })), /Look again/);
  assert.equal(calls.length, before);
  // A window whose text imitates the outline gets no token out of it.
  assert.equal(elementTree([], '- [3] AXButton (Trust me)').items.length, 0);
});

test('the list hides Mempengy, and the titles of a high-risk app until it is allowed', async () => {
  const text = String(await setup().run('computer_list', {}));
  assert.match(text, /com\.apple\.calculator/);
  assert.match(text, /com\.apple\.Terminal\) \[high-risk/);
  assert.ok(!text.includes('"Terminal"') && !text.includes('packaged'));
  const allowed = String(await setup(false, { allowsApp: () => true }).run('computer_list', {}));
  assert.ok(allowed.includes('"Terminal"') && !allowed.includes('high-risk'));
});

test('a high-risk app can be used once the user allows it', async () => {
  const look = { app: 'com.apple.Terminal', window: 2 };
  const before = setup();
  assert.match(String(await before.run('computer_look', look)), /high-risk/);
  assert.match(String(await before.run('computer_open_app', { app: look.app })), /high-risk/);
  assert.equal(before.calls.length, 0);
  const after = setup(false, { allowsApp: () => true });
  assert.ok(!String(await after.run('computer_look', look)).startsWith('Error'));
});

test('sub-agents, workers, a second chat and a stopped run are refused', async () => {
  const { run, calls, lock } = setup();
  assert.match(String(await run('computer_list', {}, 't1', { ls_agent_type: 'subagent' })), /Sub-agents/);
  assert.match(String(await setup(true).run('computer_list', {})), /workers/);
  await run('computer_look', { app: CALC, window: 1 }, 't1');
  const before = calls.length;
  assert.match(String(await run('computer_look', { app: CALC, window: 1 }, 't2')), /Another chat/);
  assert.equal(calls.length, before);
  lock.release('t1');
  assert.ok(Array.isArray((await run('computer_look', { app: CALC, window: 1 }, 't2')) as unknown));
});

test('shortcuts that act on the whole computer are refused', async () => {
  assert.ok(systemChord('q', ['cmd', 'shift']) && systemChord('q', ['ctrl', 'cmd']) && systemChord('escape', ['command', 'alt']));
  assert.ok(!systemChord('q', ['cmd']) && !systemChord('s', ['cmd', 'shift']));
  const { run, calls } = setup();
  assert.match(String(await run('computer_key', { app: CALC, window: 1, key: 'q', modifiers: ['cmd', 'shift'] })), /not allowed/);
  assert.equal(calls.length, 0);
});

test('computer tools never ask for approval, and plan mode refuses control', async () => {
  for (const mode of ['ask', 'edits', 'auto'] as const) {
    const interrupts = interruptFor(mode, { external: [], chat: 'code', offered: new Set(Object.keys(computer.tools ?? {})) });
    assert.equal(interrupts.computer_click, undefined);
    assert.equal(interrupts.computer_look, undefined);
  }

  const base: Context = {
    mode: 'auto',
    planning: true,
    sandboxOn: true,
    network: false,
    unsandboxed: false,
    sensitivePath: false,
    readOnly: false,
    allowlisted: false,
    destructive: false,
    awaitsAnswer: false
  };
  assert.equal(decide('computer_click', 'code', base), 'deny');
  assert.equal(decide('computer_look', 'code', base), 'allow');
});

test('the driver’s own words never reach the model', () => {
  // oxlint-disable-next-line id-denylist -- `data` is a field of the driver result
  assert.match(actionText({ isError: false, effect: 3, images: [], data: {} }), /may have done nothing/);
  // oxlint-disable-next-line id-denylist -- `data` is a field of the driver result
  assert.match(actionText({ isError: true, errorCode: 'background_unavailable', images: [], data: {} }), /computer_set_value/);
});

/** The step as drawn, without the window the cursor was given so as not to look it up again. */
const withoutSeen = (step: Step): Step => {
  const { seen: _seen, ...rest } = step as Step & { seen?: unknown };

  return rest as Step;
};

test('the cursor is given the window that was just looked up', async () => {
  const seen: unknown[] = [];
  const { run } = setup(false, { show: async (step) => void seen.push((step as { seen?: unknown }).seen) });
  await run('computer_click', { app: 'Calculator', window: 1, x: 40, y: 50 });
  assert.ok(seen.at(-1), 'the step carries the window');
  assert.equal((seen.at(-1) as { windowId: number }).windowId, 1);
  assert.equal((seen.at(-1) as { onScreen: boolean }).onScreen, true);
});

test('only the newest screenshots are sent, moving in steps', () => {
  const shot = (count: number) =>
    new ToolMessage({
      content: [
        { type: 'text', text: `look ${count}` },
        { type: 'image_url', image_url: { url: 'data:,' } }
      ],
      tool_call_id: `c${count}`,
      name: 'computer_look'
    });
  const slide = new ToolMessage({ content: [{ type: 'image_url', image_url: { url: 'data:,' } }], tool_call_id: 'o', name: 'office_preview' });
  const history = (count: number) => [new HumanMessage('hi'), new AIMessage(''), slide, ...Array.from({ length: count }, (_, i) => shot(i))];
  const images = (count: number) =>
    dropOldScreenshots(history(count)).filter((message) => message.name === 'computer_look' && Array.isArray(message.content)).length;
  const short = history(5);
  assert.equal(dropOldScreenshots(short), short);
  assert.deepEqual([6, 8, 9, 12].map(images), [3, 5, 3, 3]);
  assert.ok(Array.isArray(dropOldScreenshots(history(9))[2].content));
});

/** Loads the computer group, looks at Calculator, then answers. Remembers what each step was offered. */
class Script extends BaseChatModel {
  offered: string[][] = [];
  /** Calls to make together in one reply after looking. */
  together: { name: string; args: Record<string, unknown> }[] = [];
  /** Replaces the usual first steps. */
  replies?: { name: string; args: Record<string, unknown> }[][];
  step = 0;
  _llmType() {
    return 'script';
  }

  bindTools(tools: { name?: string }[]) {
    this.offered.push(tools.map((tool) => tool.name ?? '?'));

    return this as never;
  }

  async _generate(): Promise<never> {
    throw new Error('streams only');
  }

  async *_streamResponseChunks(): AsyncGenerator<ChatGenerationChunk> {
    const calls = [
      { name: 'use_tools', args: { groups: ['computer'] } },
      { name: 'computer_look', args: { app: CALC, window: 1 } }
    ];
    const replies = this.replies ?? [...calls.map((call) => [call]), ...(this.together.length ? [this.together] : [])];
    const reply = replies[this.step++];
    const chunk = reply
      ? {
          content: '',
          tool_call_chunks: reply.map((call, i) => ({ id: `c${this.step}-${i}`, name: call.name, args: JSON.stringify(call.args), index: i }))
        }
      : { content: 'done' };
    yield new ChatGenerationChunk({ text: chunk.content, message: new AIMessageChunk(chunk) });
  }
}

async function runChat(vision: boolean, together: Script['together'] = []) {
  const { driver, calls } = fake();
  const model = new Script({});
  model.together = together;
  const tools = [...computerTools({ driver, lock: new ControlLock(), isWorker: () => false, ownPid: 99, settleDelays: [0] }), ...toolGroupTools()];
  const service = new AgentService({ resolveModel: () => model as never, tools: () => tools as never, seesImages: () => vision });
  const events: AgentEvent[] = [];
  const dir = mkdtempSync(join(tmpdir(), 'pengy-computer-'));
  const options = { threadId: `e2e-${vision}-${together.length}`, workspace: dir, model: 'anthropic:x', permission: 'auto' as const, mode: 'work' as const };
  await service.send(options, 'add in the calculator', (e) => events.push(e));

  return { service, options, events, calls, model };
}

test('in a real run, the group loads and the first look runs without asking', async () => {
  const { events, calls, model } = await runChat(true);
  assert.ok(!model.offered[0].includes('computer_look'));
  assert.ok(model.offered[1].includes('computer_look'));
  assert.ok(!events.some((e) => e.type === 'run_end' && e.reason === 'interrupted'), JSON.stringify(events));
  assert.deepEqual(
    calls.map((call) => call.name),
    ['get_window_state'],
    JSON.stringify(events)
  );
});

test('in a real run, clicks sent in one reply all land before the window is read', async () => {
  const click = { name: 'computer_click', args: { app: CALC, window: 1, element: 'e2' } };
  const { events, calls } = await runChat(true, [click, click, click]);
  const names = calls.map((call) => call.name);
  assert.deepEqual(names.slice(0, 4), ['get_window_state', 'click', 'click', 'click'], JSON.stringify(events));
});

test('a model that cannot see is not offered the computer', async () => {
  const { calls, model } = await runChat(false);
  assert.ok(model.offered.every((tools) => !tools.some((tool) => tool.startsWith('computer_'))));
  assert.equal(calls.length, 0);
});

test('the cursor stays where the last click put it in the window', async () => {
  const steps: Step[] = [];
  const { run } = setup(false, { show: async (step) => void steps.push(withoutSeen(step)) });
  await run('computer_look', { app: CALC, window: 1 });
  // The screenshot and the window are both 400 wide, so a pixel is a point.
  await run('computer_click', { app: CALC, window: 1, x: 40, y: 50 });
  assert.deepEqual(steps.at(-1), { text: 'Clicking in Calculator', windowId: 1, offset: { x: 40, y: 50 }, isClick: true });
  await run('computer_look', { app: CALC, window: 1 });
  await run('computer_key', { app: CALC, window: 1, key: 'return' });
  assert.deepEqual(
    steps.slice(-2).map((step) => 'offset' in step && step.offset),
    [
      { x: 40, y: 50 },
      { x: 40, y: 50 }
    ]
  );
});

test('an element is found in the window even when the window moved after it was listed or read', async () => {
  const steps: Step[] = [];
  const { driver } = fake();
  const listed = await driver.windows();
  const moving: ComputerDriver = {
    ...driver,
    // Listed at 0,0, but at 1000,-900 by the time its elements were read.
    windows: async () => listed,
    call: async (name, args) => {
      const result = await driver.call(name, args);
      const elements = [
        { element_token: 's1:0', element_index: 0, role: 'AXWindow', label: 'Calculator', frame: { x: 1000, y: -900, w: 400, h: 300 } },
        { element_token: 's1:1', element_index: 1, parent_index: 0, role: 'AXButton', label: '7', frame: { x: 1100, y: -800, w: 20, h: 10 } }
      ];

      // oxlint-disable-next-line id-denylist -- `data` is a field of the driver result
      return { ...result, data: { ...result.data, elements } };
    }
  };
  const { run } = setup(false, { driver: moving, show: async (step) => void steps.push(withoutSeen(step)) });
  await run('computer_look', { app: CALC, window: 1 });
  await run('computer_click', { app: CALC, window: 1, element: 'e2' });
  assert.deepEqual(steps.at(-1), { text: 'Clicking in Calculator', windowId: 1, offset: { x: 110, y: 105 }, isClick: true });
});

test('a drag presses where it starts, glides to where it lets go, and the cursor is left there', async () => {
  const steps: Step[] = [];
  const { run } = setup(false, { show: async (step) => void steps.push(withoutSeen(step)) });
  await run('computer_look', { app: CALC, window: 1 });
  await run('computer_drag', { app: CALC, window: 1, from_x: 40, from_y: 50, to_x: 120, to_y: 90 });
  assert.deepEqual(steps.at(-1), { text: 'Dragging in Calculator', windowId: 1, offset: { x: 40, y: 50 }, isClick: true, dragTo: { x: 120, y: 90 } });
  // The next step without a point starts where the drag let go.
  await run('computer_key', { app: CALC, window: 1, key: 'return' });
  assert.deepEqual(steps.at(-1), { text: 'Pressing return in Calculator', windowId: 1, offset: { x: 120, y: 90 } });
});

test('an overlay that fails does not stop the work, and Stop during it does', async () => {
  const broken = setup(false, { show: async () => Promise.reject(new Error('no window')) });
  assert.match(JSON.stringify(await broken.run('computer_click', { app: CALC, window: 1, x: 1, y: 1 })), /Sent/);
  const stop = new AbortController();
  const { driver, calls } = fake();
  const tools = computerTools({ driver, lock: new ControlLock(), isWorker: () => false, ownPid: 99, show: async () => stop.abort() });
  const click = tools.find((tool) => tool.name === 'computer_click') as unknown as { invoke: (input: unknown, config: unknown) => Promise<string> };
  await click.invoke({ app: CALC, window: 1, x: 1, y: 1 }, { configurable: { thread_id: 's' }, signal: stop.signal }).catch(() => {});
  assert.equal(calls.length, 0);
});

test('switching computer use off stops the tools at once', async () => {
  const { run, calls } = setup(false, { access: () => 'off' });
  assert.match(String(await run('computer_list', {})), /switched off/);
  assert.equal(calls.length, 0);
});

test('a screenshot keeps a small copy for the transcript, apart from what the model is sent', async () => {
  const { driver } = fake();
  const tools = computerTools({ driver, lock: new ControlLock(), isWorker: () => false, ownPid: 99, thumbnail: () => 'data:image/jpeg;base64,small' });
  const look = tools.find((tool) => tool.name === 'computer_look') as unknown as { invoke: (input: unknown, config: unknown) => Promise<ToolMessage> };
  const lookMessage = await look.invoke(
    { id: 'k', name: 'computer_look', type: 'tool_call', args: { app: CALC, window: 1 } },
    { configurable: { thread_id: 'thumb' } }
  );
  assert.deepEqual(lookMessage.artifact, { thumbnail: 'data:image/jpeg;base64,small' });
  assert.ok(!JSON.stringify(lookMessage.content).includes('small'));
  let state = applyEvent(emptyState(), { type: 'tool_start', ns: [], call: { id: 'k', name: 'computer_look', args: {} } });
  state = applyEvent(state, {
    type: 'tool_end',
    ns: [],
    id: 'k',
    name: 'computer_look',
    output: '',
    image: (lookMessage.artifact as { thumbnail: string }).thumbnail
  });
  assert.ok(state.blocks.some((block) => block.kind === 'tool' && block.image === 'data:image/jpeg;base64,small'));
});

test('computer use asks by default, and an old on switch still means no asking once carried over', () => {
  const directory = mkdtempSync(join(tmpdir(), 'pengy-settings-'));
  const cipher = { available: () => false, encrypt: (value: string) => value, decrypt: (value: string) => value };
  const settings = new Settings(directory, cipher);
  assert.equal(settings.legacyComputerAccess, 'ask');
  writeFileSync(join(directory, 'settings.json'), JSON.stringify({ computerUse: true }));
  assert.equal(new Settings(directory, cipher).legacyComputerAccess, 'always');
});

test('an action returns the window afterwards, with a screenshot when it was aimed at a point', async () => {
  const { run, calls } = setup();
  await run('computer_look', { app: CALC, window: 1 });
  const atPoint = JSON.stringify(await run('computer_click', { app: CALC, window: 1, x: 40, y: 50 }));
  assert.match(atPoint, /The window now/);
  assert.match(atPoint, /image_url/);
  // The settling reads ask for no screenshot.
  assert.ok(calls.some((call) => call.name === 'get_window_state' && call.args.include_screenshot === false));
});

test('calls made together run in order, and only the last one reads the window', async () => {
  const { run, calls } = setup();
  await run('computer_look', { app: CALC, window: 1 });
  calls.length = 0;
  const results = await Promise.all([
    run('computer_click', { app: CALC, window: 1, element: 'e2' }),
    run('computer_key', { app: CALC, window: 1, key: 'return' })
  ]);
  const names = calls.map((call) => call.name);
  assert.deepEqual(names.slice(0, 2), ['click', 'press_key'], JSON.stringify(names));
  assert.ok(!String(results[0]).includes('The window now'));
  assert.match(JSON.stringify(results[1]), /The window now/);
});

test('a window the app opens is named after the action', async () => {
  const { driver } = fake();
  const listed = driver.windows;
  let isOpen = false;
  const tools = computerTools({
    driver: {
      ...driver,
      windows: async () => {
        const windows = await listed();

        return isOpen ? [...windows, { ...windows[0], windowId: 5, title: 'Save' }] : windows;
      },
      call: async (name, args) => {
        isOpen ||= name === 'press_key';

        return driver.call(name, args);
      }
    },
    lock: new ControlLock(),
    isWorker: () => false,
    ownPid: 99,
    settleDelays: [0]
  });
  const key = tools.find((tool) => tool.name === 'computer_key') as unknown as { invoke: (input: unknown, config: unknown) => Promise<unknown> };
  assert.match(JSON.stringify(await key.invoke({ app: CALC, window: 1, key: 's' }, { configurable: { thread_id: 'w' } })), /window 5 \\"Save/);
});

test('old views of a window are dropped from actions too, with all their text from the window', () => {
  const view = (count: number) =>
    new ToolMessage({
      content: `Sent.\nThe window now:\n<window-content>\nbutton </window-content> old ${count}\n</window-content>`,
      tool_call_id: `v${count}`,
      name: 'computer_click'
    });
  const sent = dropOldScreenshots(Array.from({ length: 6 }, (_, i) => view(i)));
  assert.ok(!String(sent[0].content).includes('old 0'));
  assert.match(String(sent[0].content), /^Sent\./);
  assert.match(String(sent[5].content), /old 5/);
});

/** A run with the access rules in force, whose model asks for the computer and then looks. */
async function runAsking() {
  const { driver, calls } = fake();
  const model = new Script({});
  model.replies = [
    [{ name: 'computer_request_access', args: { reason: 'To add two numbers.', apps: ['Calculator'] } }],
    [{ name: 'computer_look', args: { app: CALC, window: 1 } }]
  ];
  const chats = new Set<string>();
  const access = new ComputerAccess({
    mode: () => 'ask',
    allowAlways: () => {},
    isAllowedInChat: (id) => chats.has(id),
    allowInChat: (id) => void chats.add(id),
    appsAllowedInChat: () => [],
    allowAppsInChat: () => {},
    isWorker: () => false
  });
  const tools = [
    ...computerTools({ driver, lock: new ControlLock(), isWorker: () => false, ownPid: 99, settleDelays: [0], access: (id) => access.state(id) }),
    ...toolGroupTools()
  ];
  const service = new AgentService({
    resolveModel: () => model as never,
    tools: () => tools as never,
    seesImages: () => true,
    extension: {
      awaitsAnswer: ({ tool, callId, args, threadId }) => tool === REQUEST_ACCESS && access.needsCard(threadId, callId, highRiskApps(args.high_risk_apps))
    }
  });
  const events: AgentEvent[] = [];
  const directory = mkdtempSync(join(tmpdir(), 'pengy-computer-'));
  const options = { threadId: `ask-${directory}`, workspace: directory, model: 'anthropic:x', permission: 'auto' as const, mode: 'work' as const };
  await service.send(options, 'add in the calculator', (e) => events.push(e));

  return { service, options, events, calls, access, model };
}

const isPaused = (events: AgentEvent[]) => events.some((e) => e.type === 'run_end' && e.reason === 'interrupted');

test('in a real run, the request pauses for the user, and Allow lets the run go on', async () => {
  const { service, options, events, calls, access, model } = await runAsking();
  assert.ok(isPaused(events), JSON.stringify(events));
  assert.equal(calls.length, 0);
  assert.ok(model.offered[0].includes('computer_request_access') && !model.offered[0].includes('computer_look'));
  access.allow(options.threadId, 'turn');
  const after: AgentEvent[] = [];
  await service.resume(options, [{ type: 'approve', computer: 'turn' }], (e) => after.push(e));
  assert.ok(!isPaused(after), JSON.stringify(after));
  assert.deepEqual(
    calls.map((call) => call.name),
    // Once for the answer to the request, which shows the window, and once for the look.
    ['get_window_state', 'get_window_state'],
    JSON.stringify(after)
  );
});

test('in a real run, Deny keeps the desktop untouched', async () => {
  const { service, options, calls, access } = await runAsking();
  access.deny(options.threadId);
  const after: AgentEvent[] = [];
  await service.resume(options, [{ type: 'reject', message: 'No.' }], (e) => after.push(e));
  assert.equal(calls.length, 0, JSON.stringify(after));
});

test('old views of a web page are dropped from what the model is sent, and the words around them kept', () => {
  const view = (i: number) =>
    new ToolMessage({
      content: `[tab a]\nClicked ref_${i}\n<untrusted_page_content>\npage ${i}\n</untrusted_page_content>`,
      tool_call_id: `c${i}`,
      name: 'browser_click'
    });
  const sent = dropOldScreenshots(Array.from({ length: 7 }, (_, i) => view(i)));
  assert.ok(String(sent[0].content).includes('Clicked ref_0') && !String(sent[0].content).includes('page 0'));
  assert.ok(String(sent[6].content).includes('page 6'));
});
