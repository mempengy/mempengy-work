// Screenshots of the main screens, light and dark, against the fake backend. Used to check that a refactor changes nothing on screen.
// Start a fresh renderer first (`npx electron-vite dev --rendererOnly`; restart it after switching commits), then:
//   npx electron tools/scripts/capture-ui.cjs <out-dir> [<baseline-dir>]
// With a baseline directory, each screenshot is compared to it pixel by pixel and the run fails on any difference.
const { app, BrowserWindow, nativeImage, nativeTheme } = require('electron');
const { mkdirSync, mkdtempSync, writeFileSync, existsSync } = require('node:fs');
const { join, resolve } = require('node:path');
const { tmpdir } = require('node:os');

const URL_BASE = process.env.CAPTURE_URL || 'http://localhost:5173/';
const [out, baseline] = process.argv.slice(2).map((path) => resolve(path));
if (!out) {
  console.error('usage: electron tools/scripts/capture-ui.cjs <out-dir> [<baseline-dir>]');
  process.exit(2);
}

app.setPath('userData', mkdtempSync(join(tmpdir(), 'capture-ui-')));

// The same clock and the same "random" greeting on every run.
const preload = join(app.getPath('userData'), 'preload.js');
writeFileSync(
  preload,
  `
  Math.random = () => 0.25
  const Real = Date, start = Real.parse('2026-01-15T10:00:00'), t0 = performance.now()
  const now = () => start + Math.floor(performance.now() - t0)
  window.Date = class extends Real {
    constructor(...a) { a.length ? super(...a) : super(now()) }
    static now() { return now() }
  }
`
);

const STILL = '*, *::before, *::after { animation: none !important; transition: none !important; caret-color: transparent !important; }';
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

/** Clicks the first visible element matching `selector` whose text or aria-label is (or starts with) `text`. */
async function click(win, selector, text) {
  const at = await win.webContents.executeJavaScript(`(() => {
    const want = ${JSON.stringify(text)}
    const hit = [...document.querySelectorAll(${JSON.stringify(selector)})].find((e) => {
      const r = e.getBoundingClientRect()
      return r.width && r.height && (!want || (e.getAttribute('aria-label') || e.textContent.trim()).startsWith(want))
    })
    if (!hit) return null
    const r = hit.getBoundingClientRect()
    return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }
  })()`);
  if (!at) {
    throw new Error(`nothing to click: ${selector} "${text}"`);
  }

  for (const type of ['mouseDown', 'mouseUp']) {
    win.webContents.sendInputEvent({ type, button: 'left', clickCount: 1, ...at });
  }

  await sleep(700);
}

const settings = (tab) => async (win) => {
  await click(win, 'aside button:has(svg.lucide-settings)', '');
  await click(win, '[role=tab]', tab);
};

/** A short conversation with a finished tool call, put into the fake backend before the chat is opened. */
const CHAT = [
  { kind: 'user', text: 'Compare the three pricing plans and keep it short.' },
  ...[
    { type: 'run_start', threadId: 't1' },
    { type: 'tool_start', ns: [], call: { id: 'c1', name: 'read_file', args: { file_path: '/pricing-notes.md' } } },
    { type: 'tool_end', ns: [], id: 'c1', name: 'read_file', output: 'Free, Team, Enterprise' },
    {
      type: 'token',
      ns: [],
      text: '**Short answer:** pick the middle plan.\n\n| Plan | Seats |\n| --- | --- |\n| Free | 3 |\n| Team | 20 |\n\nRun `npm test` to check.'
    },
    { type: 'run_end', threadId: 't1', reason: 'done' }
  ].map((event) => ({ kind: 'event', event }))
];

async function openChat(win, items = CHAT) {
  await win.webContents.executeJavaScript(`import('/src/dev/fakeAgent.ts').then((m) => { m.fakeItems.t1 = ${JSON.stringify(items)} })`);
  await click(win, 'aside [role=button]', 'Q4 market research brief');
  // A dev server that has hot-reloaded serves this import as a second copy of the module, which the app never reads.
  const first = items[0]?.text;
  if (first && !(await win.webContents.executeJavaScript(`document.querySelector('main').textContent.includes(${JSON.stringify(first)})`))) {
    throw new Error('the chat stayed empty: restart the dev server');
  }
}

/** A shell command and what it printed, for the terminal block. */
const SHELL = [
  { kind: 'user', text: 'Run the tests.' },
  ...[
    { type: 'run_start', threadId: 't1' },
    { type: 'tool_start', ns: [], call: { id: 's1', name: 'bash', args: { command: 'npm test' } } },
    { type: 'tool_end', ns: [], id: 's1', name: 'bash', output: 'tests 12\npass 12' },
    { type: 'run_end', threadId: 't1', reason: 'done' }
  ].map((event) => ({ kind: 'event', event }))
];

/** The huddle's events travel in the envelope every feature's events share; the others are as they are. */
const MOMENTS = ['huddle_state', 'huddle_draft', 'huddle_replying'];
const inFeatureEnvelope = ({ type, ...body }) =>
  type.startsWith('huddle_')
    ? {
        type: 'feature',
        feature: 'huddle',
        name: type.slice('huddle_'.length),
        body,
        ...(MOMENTS.includes(type) ? { isMoment: true } : {}),
        ...(type === 'huddle_marker' ? { session: body.at === 'start' ? 'enter' : 'leave' } : {})
      }
    : { type, ...body };

/** A finished huddle: the persona and two members, in their colours. */
const HUDDLE = [
  { kind: 'user', text: 'Tighten the pricing brief.' },
  ...[
    { type: 'run_start', threadId: 't1' },
    { type: 'huddle_marker', at: 'start', huddleId: 'hd', goal: 'Tighten the pricing brief', ts: 1768460000000 },
    {
      type: 'huddle_state',
      huddle: {
        id: 'hd',
        threadId: 't1',
        goal: 'Tighten the pricing brief',
        status: 'running',
        budgetUsed: 60000,
        budgetLimit: 5000000,
        members: [
          { threadId: 'm1', hatId: 'critic', name: 'Critic', initials: 'Cr', color: 2, status: 'done', doing: '' },
          { threadId: 'm2', hatId: 'cfo', name: 'CFO', initials: 'CF', color: 3, status: 'blocked', doing: '' }
        ]
      }
    },
    { type: 'huddle_post', from: 'agent:m1', name: 'Critic', text: 'The churn figure is thin. @CFO can you check it?', mentions: ['CFO'] },
    { type: 'huddle_post', from: 'agent:m2', name: 'CFO', text: 'It needs a second source.', mentions: [] },
    { type: 'run_end', threadId: 't1', reason: 'done' }
  ].map((event) => ({ kind: 'event', event: inFeatureEnvelope(event) }))
];

/** Opens the chat with its side panel open, on `tab` if given. */
const openPanel = (tab) => async (win) => {
  const layout = tab && JSON.stringify({ open: [tab], active: `${tab.kind}:${tab.id}`, closed: [] });
  await win.webContents.executeJavaScript(
    `localStorage.setItem('pengy.pane.t1', '1'); ${layout ? `localStorage.setItem('pengy.tabs.t1', ${JSON.stringify(layout)})` : ''}`
  );
  await openChat(win);
  await sleep(1500);
};

const SCREENS = [
  { name: 'splash', js: false },
  { name: 'onboarding', query: '?onboarding' },
  { name: 'new-chat' },
  { name: 'new-chat-code', run: (win) => click(win, 'aside [role=tab]', 'Code') },
  { name: 'chat', run: openChat },
  // The side panel opens as the chat was left: these write that memory first, one per kind of editor.
  { name: 'slides', run: openPanel() },
  { name: 'document', run: openPanel({ kind: 'doc', id: 1 }) },
  {
    name: 'terminal',
    run: async (win) => {
      await openChat(win, SHELL);
      await click(win, 'main button.activity-row', '');
    }
  },
  { name: 'huddle', run: (win) => openChat(win, HUDDLE) },
  {
    name: 'plugin-catalog',
    run: async (win) => {
      await win.webContents.executeJavaScript(
        `import('/src/dev/fakeBackend.ts').then((m) => m.fake('plugins:addMarketplace', ['anthropics/claude-plugins-official']))`
      );
      await click(win, 'aside button', 'Plugins');
    }
  },
  { name: 'search', run: (win) => click(win, 'aside button', 'Search') },
  { name: 'plugins', run: (win) => click(win, 'aside button', 'Plugins') },
  ...['Providers', 'Models', 'Usage', 'Profile', 'Instructions', 'Memory', 'Computer use', 'Data', 'Advanced', 'Features', 'Huddle'].map((tab) => ({
    name: `settings-${tab.toLowerCase().replaceAll(' ', '-')}`,
    run: settings(tab)
  }))
];

async function capture(screen, theme) {
  nativeTheme.themeSource = theme;
  const js = screen.js !== false;
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    useContentSize: true,
    show: false,
    webPreferences: {
      partition: `capture-${screen.name}-${theme}`,
      javascript: js,
      preload: js ? preload : undefined,
      contextIsolation: false,
      sandbox: false,
      backgroundThrottling: false
    }
  });
  try {
    await win.loadURL(URL_BASE + (screen.query || ''));
    await win.webContents.insertCSS(STILL);
    await sleep(js ? 2500 : 500);
    if (screen.run) {
      await screen.run(win);
    }

    await sleep(800);

    return await win.webContents.capturePage();
  } finally {
    win.destroy();
  }
}

/** How many pixels differ between two images. */
function differing(first, second) {
  const firstPixels = first.toBitmap(),
    secondPixels = second.toBitmap();
  if (firstPixels.length !== secondPixels.length) {
    return Infinity;
  }

  // One level in one channel is rounding noise between two runs of the same build.
  const pixels = new Set();
  for (let i = 0; i < firstPixels.length; i++) {
    if (Math.abs(firstPixels[i] - secondPixels[i]) > 1) {
      pixels.add(i >> 2);
    }
  }

  return pixels.size;
}

app.on('window-all-closed', () => {});

/** Screenshots one screen and compares it with the baseline's. Returns whether it failed or differs. */
async function shoot(screen, theme) {
  const file = `${screen.name}.${theme}.png`;
  try {
    const image = await capture(screen, theme);
    writeFileSync(join(out, file), image.toPNG());
    if (!baseline) {
      console.log('saved', file);
    } else if (!existsSync(join(baseline, file))) {
      console.log('NEW ', file);
    } else {
      const differingPixels = differing(nativeImage.createFromBuffer(image.toPNG()), nativeImage.createFromPath(join(baseline, file)));
      console.log(differingPixels ? `DIFF ${file}: ${differingPixels} pixels` : `same ${file}`);

      return differingPixels > 0;
    }

    return false;
  } catch (e) {
    console.log(`FAIL ${file}: ${e.message}`);

    return true;
  }
}

app.whenReady().then(async () => {
  app.dock?.hide();
  mkdirSync(out, { recursive: true });
  let bad = 0;
  for (const theme of ['light', 'dark']) {
    for (const screen of SCREENS) {
      if (await shoot(screen, theme)) {
        bad++;
      }
    }
  }

  app.exit(bad ? 1 : 0);
});
