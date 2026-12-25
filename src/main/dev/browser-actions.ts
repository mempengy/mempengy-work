// Part of the browser check (PENGY_SPIKE=browser): tabs that are not on screen, screenshots, the cursor and multi-step.
import { type BrowserWindow, nativeImage } from 'electron';
import { BrowserManager } from '../../../contrib/browser/server/manager';
import { browserTools } from '../../../contrib/browser/server/tools';

export const FORM = `<!doctype html><meta http-equiv="Content-Security-Policy" content="require-trusted-types-for 'script'; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<title>Form</title><body style="margin:0;font:16px sans-serif">
<form onsubmit="event.preventDefault()"><label>Name <input aria-label="Name" value="old"></label>
<label>Size <select aria-label="Size"><option>Small</option><option>Large</option></select></label>
<button type="button" id="save">Save</button><button type="submit">Send order</button></form>
<div id="out"></div>
<canvas width="200" height="100" style="position:absolute;left:600px;top:500px;background:rgb(0,0,255)"></canvas>
<button style="position:absolute;left:40px;top:300px" id="under">Under</button><div style="position:absolute;left:0;top:280px;width:300px;height:80px;background:#eee">Banner</div>
<script>
const out = document.getElementById('out')
document.getElementById('save').onclick = () => { out.textContent = 'Saved ' + document.querySelector('input').value + ' ' + document.querySelector('select').value }
document.querySelector('canvas').onclick = () => { out.textContent = 'Canvas clicked' }
</script>`;

type Check = (name: string, fn: () => Promise<boolean | string>) => Promise<void>;

interface Spike {
  manager: BrowserManager;
  win: BrowserWindow;
  check: Check;
  base: string;
  run: (name: string, args: object) => Promise<string>;
  /** The form page as last read, for its refs. */
  page: string;
}

const refOf = (page: string, pattern: string) => page.match(new RegExp(`\\[(ref_\\d+)\\] ${pattern}`))?.[1] ?? '';

function createSpike(win: BrowserWindow, check: Check, base: string): Spike {
  const manager = new BrowserManager(win, () => {}, { allowLocal: true });
  const tools = browserTools(() => manager);
  const run = async (name: string, args: object) => {
    // A union of tools has no one signature to call.
    const found = tools.find((tool) => tool.name === name) as unknown as { invoke: (input: object, config: object) => Promise<unknown> };
    const result = await found.invoke(args, { configurable: { thread_id: 'S', vision: true } });

    // A tool that returns a picture gives a list of parts.
    return typeof result === 'string' ? result : JSON.stringify(result);
  };

  return { manager, win, check, base, run, page: '' };
}

/** Steps on a form, and what they refuse. */
async function checkForm(spike: Spike) {
  const { check, run, manager, base } = spike;
  await check('a tab that is not on screen has a normal size', async () => {
    spike.page = await run('browser_navigate', { url: `${base}/form` });
    const svc = manager.use('S').svc;
    const size = (await svc.wc.executeJavaScript('[innerWidth, innerHeight]')) as number[];

    return size[0] === 1280 && size[1] === 800 && spike.page.includes('button "Save"') ? true : `${size.join('x')} ${spike.page.slice(0, 200)}`;
  });
  await check('steps fill in the form and press Save', async () => {
    const result = await run('browser_do', {
      steps: [
        { action: 'type', label: 'Name', text: 'Ada' },
        { action: 'select', label: 'Size', option: 'Large' },
        { action: 'click', role: 'button', label: 'Save' },
        { action: 'expect', text: 'Saved Ada Large' }
      ]
    });

    return result.includes('Did all 4 steps') && result.includes('Saved Ada Large') ? true : result;
  });
  await check('a ref stays with its element across reads', async () => {
    const again = await run('browser_snapshot', {});

    return refOf(again, 'button "Save"') === refOf(spike.page, 'button "Save"');
  });
  await check('steps do not send an order', async () => {
    const clicked = await run('browser_do', { steps: [{ action: 'click', label: 'Send order' }] });
    const entered = await run('browser_do', { steps: [{ action: 'type', label: 'Name', text: 'x', submit: true }] });

    return clicked.includes('Ask the user') && entered.includes('Ask the user') ? true : `${clicked} | ${entered}`;
  });
  await check('a covered button is not clicked', async () => {
    const result = await run('browser_click', { ref: refOf(spike.page, 'button "Under"') });

    return result.includes('covers') ? true : result;
  });
}

/** The agent’s cursor, and the keyboard staying with the app. */
async function checkCursorAndSteps(spike: Spike) {
  const { check, run, manager, base } = spike;
  await check('the cursor is drawn on a strict page, and leaves with the turn', async () => {
    const svc = manager.use('S').svc;
    const has = () => svc.wc.executeJavaScriptInIsolatedWorld(1207, [{ code: "!!document.querySelector('[popover]:popover-open')" }]) as Promise<boolean>;
    await run('browser_click', { ref: refOf(spike.page, 'button "Save"') });
    const isShown = await has();
    manager.endTurn('S');
    await new Promise((resolve) => setTimeout(resolve, 200));

    return isShown && !(await has());
  });
  await check('the cursor comes back on the next page', async () => {
    const svc = manager.use('S').svc;
    await run('browser_click', { ref: refOf(await run('browser_snapshot', {}), 'button "Save"') });
    await run('browser_navigate', { url: `${base}/two` });
    const isThere = (await svc.wc.executeJavaScriptInIsolatedWorld(1207, [{ code: "!!document.querySelector('[popover]:popover-open')" }])) as boolean;
    spike.page = await run('browser_navigate', { url: `${base}/form` });

    return isThere;
  });
  await check('a parked page does not take the keyboard from the app', async () => {
    const { win } = spike;
    win.show();
    win.focus();
    await win.webContents.loadURL('data:text/html,<input autofocus>');
    win.webContents.focus();
    await new Promise((resolve) => setTimeout(resolve, 500));
    spike.page = await run('browser_navigate', { url: `${base}/form` });
    await run('browser_click', { ref: refOf(spike.page, 'button "Save"') });
    await run('browser_type', { ref: refOf(spike.page, 'textbox "Name"'), text: 'Bo', submit: false });
    const stolen = manager.use('S').svc.wc.isFocused();
    const kept = win.webContents.isFocused();
    win.hide();

    return !stolen && kept ? true : `page focused: ${stolen}, app focused: ${kept}`;
  });
}

/** Screenshots, the other actions, and calls made at once. */
async function checkShots(spike: Spike) {
  const { check, run, base } = spike;
  await check('a screenshot shows the whole viewport, and a point in it can be clicked', async () => {
    const result = await run('browser_screenshot', {});
    const url = result.match(/data:image\/jpeg;base64,([A-Za-z0-9+/=]+)/)?.[1] ?? '';
    const image = nativeImage.createFromBuffer(Buffer.from(url, 'base64'));
    const { width, height } = image.getSize();
    const at = (width * 550 + 700) * 4;
    const [blue, green, red] = image.toBitmap().subarray(at, at + 3);
    const clicked = await run('browser_click', { x: 700, y: 550 });

    return width === 1280 && height === 800 && blue > 200 && red < 60 && green < 60 && clicked.includes('Canvas clicked')
      ? true
      : `${width}x${height} ${blue},${green},${red} ${clicked.slice(0, 200)}`;
  });
  await check('full page and element screenshots', async () => {
    const full = await run('browser_screenshot', { full_page: true });
    const element = await run('browser_screenshot', { ref: refOf(spike.page, 'button "Save"') });

    return full.includes('image_url') && element.includes('image_url') ? true : `${full.slice(0, 200)} | ${element.slice(0, 200)}`;
  });
  await check('keys, scrolling, back and waiting', async () => {
    const results = [
      await run('browser_key', { key: 'tab' }),
      await run('browser_scroll', { direction: 'down' }),
      await run('browser_wait', { text: 'never', seconds: 1 }),
      await run('browser_navigate', { url: `${base}/two` }),
      await run('browser_back', {})
    ];

    return results.every((result) => !result.startsWith('Error')) && results[4].includes('Form') ? true : results.join(' | ').slice(0, 600);
  });
  await check('two calls at once run in turn, and only the last shows the page', async () => {
    const both = await Promise.all([run('browser_key', { key: 'tab' }), run('browser_key', { key: 'tab' })]);

    return !both[0].includes('The page now') && both[1].includes('The page now') ? true : both.join(' | ').slice(0, 300);
  });
}

export async function checkActions(win: BrowserWindow, check: Check, base: string) {
  const spike = createSpike(win, check, base);
  await checkForm(spike);
  await checkCursorAndSteps(spike);
  await checkShots(spike);
  spike.manager.destroy();
}
