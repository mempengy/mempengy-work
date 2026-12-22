// Dev check (PENGY_SPIKE=browser-tabs): several tabs per task, tab-aware tools, isolation between tasks, events.
import { BrowserWindow, app } from 'electron';
import { createServer } from 'node:http';
import type { BrowserEvent } from '../../shared/ipc';
import { BrowserManager, MAX_TABS_PER_TASK } from '../browser/manager';
import { browserTools } from '../browser/tools';

const PAGE = (title: string, body: string) => `<!doctype html><title>${title}</title><body>${body}</body>`;

export async function runBrowserTabsSpike() {
  const srv = createServer((req, res) => {
    res.setHeader('content-type', 'text/html');
    res.end(req.url === '/b' ? PAGE('Page B', '<h1>Beta</h1><button>Press B</button>') : PAGE('Page A', '<h1>Alpha</h1><button>Press A</button>'));
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(srv.address() as any).port}`;
  const win = new BrowserWindow({ width: 900, height: 700, show: false });
  const events: BrowserEvent[] = [];
  const mgr = new BrowserManager(win, (e) => events.push(e), { allowLocal: true });
  const tools: any = Object.fromEntries(browserTools(() => mgr).map((t: any) => [t.name, t]));
  const cfg = (thread: string) => ({ configurable: { thread_id: thread } });
  const run = (name: string, args: object, thread = 'T1') => tools[name].invoke(args, cfg(thread)) as Promise<string>;
  const results: [string, boolean, string?][] = [];
  const t = async (name: string, fn: () => Promise<boolean>) => {
    try {
      results.push([name, await fn()]);
    } catch (e: any) {
      results.push([name, false, String(e?.message ?? e)]);
    }
  };

  const idOf = (s: string) => s.match(/b_[0-9a-f]{6}/)?.[0] ?? '';

  let a = '',
    b = '';
  await t('open_tab with url returns an id and loads', async () => {
    const r = await run('browser_open_tab', { url: `${base}/` });
    a = idOf(r);

    return !!a && r.includes('Page A');
  });
  await t('a second tab is independent', async () => {
    b = idOf(await run('browser_open_tab', { url: `${base}/b` }));
    const sa = await run('browser_snapshot', { tab: a });
    const sb = await run('browser_snapshot', { tab: b });

    return !!b && b !== a && sa.includes('Alpha') && !sa.includes('Beta') && sb.includes('Beta') && sb.includes('[tab ' + b + ']');
  });
  await t('omitting tab uses the last one used', async () => (await run('browser_extract_text', {})).includes('Beta'));
  await t('refs are per tab', async () => {
    const sb = await run('browser_snapshot', { tab: b });
    const ref = sb.match(/\[(ref_\d+)\] button "Press B"/)?.[1]!;
    const wrong = await run('browser_click', { ref, tab: a }); // ref from B used on A
    const right = await run('browser_click', { ref, tab: b });

    return /^Error/.test(wrong) || wrong.includes('Clicked') ? right.includes('Clicked') : false;
  });
  await t('list shows both tabs with titles and urls', async () => {
    const l = await run('browser_list_tabs', {});

    return l.includes(a) && l.includes(b) && l.includes('Page A') && l.includes('/b');
  });
  await t('another task cannot see or use these tabs', async () => {
    const other = await run('browser_snapshot', { tab: a }, 'T2');

    return other.startsWith('Error') && (await run('browser_list_tabs', {}, 'T2')) === 'There are no browser tabs.';
  });
  await t('blocked URL is returned to the model, not thrown', async () =>
    (await run('browser_navigate', { url: 'file:///etc/hosts' }, 'T3')).startsWith('Error: Blocked scheme')
  );
  await t('tab limit', async () => {
    for (let i = 0; i < MAX_TABS_PER_TASK; i++) {
      await run('browser_open_tab', { url: `${base}/p${i}` }, 'T4');
    }

    return /Too many/.test(await run('browser_open_tab', { url: `${base}/extra` }, 'T4'));
  });
  await t(
    'events: opened (by agent), state with title',
    async () =>
      events.some((e) => e.type === 'opened' && e.byAgent && e.id === a) &&
      events.some((e) => e.type === 'state' && e.id === a && e.title === 'Page A' && !e.loading)
  );
  await t('close_tab removes it and tells the UI', async () => {
    const r = await run('browser_close_tab', { tab: b });

    return r.includes('Closed') && !mgr.has(b) && events.some((e) => e.type === 'closed' && e.id === b);
  });
  await t("open() is idempotent for an existing id and rejects another task's id", async () => {
    const again = mgr.open('T1', a);
    let blocked = false;
    try {
      mgr.open('T9', a);
    } catch {
      blocked = true;
    }

    return again.id === a && blocked;
  });
  await t('bounds show one tab at a time', async () => {
    const c = mgr.open('T1', 'b_cccccc', `${base}/`);
    mgr.setBounds(a, { x: 0, y: 0, width: 400, height: 300 });
    mgr.setBounds(c.id, { x: 0, y: 0, width: 400, height: 300 });

    return !mgr.service(a)!.view.getVisible() && mgr.service(c.id)!.view.getVisible();
  });
  await t('closing a task closes its tabs', async () => {
    mgr.closeThread('T1');

    return mgr.list('T1').length === 0 && !mgr.has(a);
  });
  await t('busy while the agent works, and take over refuses the agent', async () => {
    const x = mgr.open('T5', 'b_dddddd', `${base}/`).id;
    await new Promise((r) => setTimeout(r, 500));
    const n = events.length;
    await run('browser_snapshot', { tab: x }, 'T5');
    const mine = events.slice(n).filter((e) => e.id === x && e.type === 'state');
    const sawBusy = mine.some((e) => e.busy) && !mine[mine.length - 1].busy;
    mgr.control(x, true);
    const refused = await run('browser_snapshot', { tab: x }, 'T5');
    mgr.control(x, false);

    return sawBusy && refused.startsWith('Error: The user has taken over') && (await run('browser_snapshot', { tab: x }, 'T5')).includes('Alpha');
  });
  await t('show/hide are explicit events; open_tab show flag', async () => {
    const x = idOf(await run('browser_open_tab', {}, 'T6'));
    const bg = !events.some((e) => e.id === x && e.type === 'show');
    await run('browser_show', { tab: x }, 'T6');
    await run('browser_hide', { tab: x }, 'T6');
    const y = idOf(await run('browser_open_tab', { show: true }, 'T6'));

    return (
      bg &&
      events.some((e) => e.id === x && e.type === 'show') &&
      events.some((e) => e.id === x && e.type === 'hide') &&
      events.some((e) => e.id === y && e.type === 'show')
    );
  });
  await t('open_tab reuses a blank tab and a tab already on the page', async () => {
    const first = idOf(await run('browser_open_tab', {}, 'T7')); // blank
    const second = idOf(await run('browser_open_tab', { url: `${base}/` }, 'T7')); // reuses the blank one
    const third = await run('browser_open_tab', { url: `${base}/` }, 'T7'); // same page, no new tab
    const fourth = idOf(await run('browser_open_tab', { url: `${base}/b` }, 'T7')); // different page, new tab

    return second === first && idOf(third) === first && third.includes('Reused') && fourth !== first && mgr.list('T7').length === 2;
  });
  mgr.destroy();
  for (const [n, ok, e] of results) {
    console.log(`TABS> ${ok ? 'ok  ' : 'FAIL'} ${n}${e ? ' :: ' + e : ''}`);
  }

  console.log(`TABS> ${results.every((r) => r[1]) ? 'ALL PASSED' : 'FAILURES'}`);
  srv.close();
  app.exit(results.every((r) => r[1]) ? 0 : 1);
}
