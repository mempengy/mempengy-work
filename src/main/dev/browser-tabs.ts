// Dev check (PENGY_SPIKE=browser-tabs): several tabs per task, tab-aware tools, isolation between tasks, events.
import type { AddressInfo } from 'node:net';
import type { StructuredToolInterface } from '@langchain/core/tools';
import { BrowserWindow, app } from 'electron';
import { createServer } from 'node:http';
import type { BrowserEvent } from '../../../contrib/browser/common/types';
import { BrowserManager, MAX_TABS_PER_TASK } from '../../../contrib/browser/server/manager';
import { browserTools } from '../../../contrib/browser/server/tools';

const PAGE = (title: string, body: string) => `<!doctype html><title>${title}</title><body>${body}</body>`;

interface Spike {
  check: (name: string, fn: () => Promise<boolean>) => Promise<void>;
  run: (name: string, args: object, thread?: string) => Promise<string>;
  mgr: BrowserManager;
  events: BrowserEvent[];
  base: string;
}

/** The two tabs the first task opens, filled in by the first checks. */
interface Tabs {
  firstTabId: string;
  secondTabId: string;
}

const idOf = (text: string) => text.match(/b_[0-9a-f]{6}/)?.[0] ?? '';

/** Opens two tabs for one task. */
async function checkTwoTabs({ check, run, base }: Spike, tabs: Tabs) {
  await check('open_tab with url returns an id and loads', async () => {
    const result = await run('browser_open_tab', { url: `${base}/` });
    tabs.firstTabId = idOf(result);

    return !!tabs.firstTabId && result.includes('Page A');
  });
  await check('a second tab is independent', async () => {
    tabs.secondTabId = idOf(await run('browser_open_tab', { url: `${base}/b` }));
    const sa = await run('browser_snapshot', { tab: tabs.firstTabId });
    const sb = await run('browser_snapshot', { tab: tabs.secondTabId });

    return (
      !!tabs.secondTabId &&
      tabs.secondTabId !== tabs.firstTabId &&
      sa.includes('Alpha') &&
      !sa.includes('Beta') &&
      sb.includes('Beta') &&
      sb.includes(`[tab ${tabs.secondTabId}]`)
    );
  });
}

/** Acting on one tab of several. */
async function checkTabUse({ check, run }: Spike, { firstTabId, secondTabId }: Tabs) {
  await check('omitting tab uses the last one used', async () => {
    const text = await run('browser_extract_text', {});

    return text.includes('Beta');
  });
  await check('refs are per tab', async () => {
    const sb = await run('browser_snapshot', { tab: secondTabId });
    const ref = sb.match(/\[(ref_\d+)\] button "Press B"/)?.[1]!;
    const wrong = await run('browser_click', { ref, tab: firstTabId }); // ref from B used on A
    const right = await run('browser_click', { ref, tab: secondTabId });

    return /^Error/.test(wrong) || wrong.includes('Clicked') ? right.includes('Clicked') : false;
  });
  await check('list shows both tabs with titles and urls', async () => {
    const listing = await run('browser_list_tabs', {});

    return listing.includes(firstTabId) && listing.includes(secondTabId) && listing.includes('Page A') && listing.includes('/b');
  });
}

/** Other tasks, blocked addresses, the tab limit, and the events and closing of the first task. */
async function checkIsolation({ check, run, mgr, events, base }: Spike, { firstTabId, secondTabId }: Tabs) {
  await check('another task cannot see or use these tabs', async () => {
    const other = await run('browser_snapshot', { tab: firstTabId }, 'T2');

    if (!other.startsWith('Error')) {
      return false;
    }

    const listing = await run('browser_list_tabs', {}, 'T2');

    return listing === 'There are no browser tabs.';
  });
  await check('blocked URL is returned to the model, not thrown', async () => {
    const reply = await run('browser_navigate', { url: 'file:///etc/hosts' }, 'T3');

    return reply.startsWith('Error: Blocked scheme');
  });
  await check('tab limit', async () => {
    for (let i = 0; i < MAX_TABS_PER_TASK; i++) {
      await run('browser_open_tab', { url: `${base}/p${i}` }, 'T4');
    }

    return /Too many/.test(await run('browser_open_tab', { url: `${base}/extra` }, 'T4'));
  });
  await check(
    'events: opened (by agent), state with title',
    async () =>
      events.some((e) => e.type === 'opened' && e.byAgent && e.id === firstTabId) &&
      events.some((e) => e.type === 'state' && e.id === firstTabId && e.title === 'Page A' && !e.loading)
  );
  await check('close_tab removes it and tells the UI', async () => {
    const result = await run('browser_close_tab', { tab: secondTabId });

    return result.includes('Closed') && !mgr.has(secondTabId) && events.some((e) => e.type === 'closed' && e.id === secondTabId);
  });
}

/** The manager itself: ids, bounds and closing a task. */
async function checkOwnership({ check, mgr, base }: Spike, { firstTabId }: Tabs) {
  await check("open() is idempotent for an existing id and rejects another task's id", async () => {
    const again = mgr.open('T1', firstTabId);
    let blocked = false;
    try {
      mgr.open('T9', firstTabId);
    } catch {
      blocked = true;
    }

    return again.id === firstTabId && blocked;
  });
  await check('two panes each show their own tab, and hide only that', async () => {
    const opened = mgr.open('T1', 'b_cccccc', `${base}/`);
    mgr.setBounds(firstTabId, { x: 0, y: 0, width: 400, height: 300 });
    mgr.setBounds(opened.id, { x: 400, y: 0, width: 400, height: 300 });
    const areBothShown = mgr.service(firstTabId)!.view.getVisible() && mgr.service(opened.id)!.view.getVisible();
    mgr.setBounds(firstTabId, null);

    return areBothShown && !mgr.service(firstTabId)!.view.getVisible() && mgr.service(opened.id)!.view.getVisible();
  });
  await check('closing a task closes its tabs', async () => {
    mgr.closeThread('T1');

    return mgr.list('T1').length === 0 && !mgr.has(firstTabId);
  });
}

/** The user taking over, showing and hiding, and reusing tabs. */
async function checkControl({ check, run, mgr, events, base }: Spike) {
  await check('busy while the agent works, and take over refuses the agent', async () => {
    const closedTabId = mgr.open('T5', 'b_dddddd', `${base}/`).id;
    await new Promise((resolve) => setTimeout(resolve, 500));
    const eventCount = events.length;
    await run('browser_snapshot', { tab: closedTabId }, 'T5');
    const mine = events.slice(eventCount).filter((e) => e.id === closedTabId && e.type === 'state');
    const sawBusy = mine.some((e) => e.busy) && !mine[mine.length - 1].busy;
    mgr.control(closedTabId, true);
    const refused = await run('browser_snapshot', { tab: closedTabId }, 'T5');
    mgr.control(closedTabId, false);

    if (!(sawBusy && refused.startsWith('Error: The user has taken over'))) {
      return false;
    }

    const afterRelease = await run('browser_snapshot', { tab: closedTabId }, 'T5');

    return afterRelease.includes('Alpha');
  });
  await check('show/hide are explicit events; open_tab show flag', async () => {
    const firstOpenedId = idOf(await run('browser_open_tab', {}, 'T6'));
    const bg = !events.some((e) => e.id === firstOpenedId && e.type === 'show');
    await run('browser_show', { tab: firstOpenedId }, 'T6');
    await run('browser_hide', { tab: firstOpenedId }, 'T6');
    const secondOpenedId = idOf(await run('browser_open_tab', { show: true }, 'T6'));

    return (
      bg &&
      events.some((e) => e.id === firstOpenedId && e.type === 'show') &&
      events.some((e) => e.id === firstOpenedId && e.type === 'hide') &&
      events.some((e) => e.id === secondOpenedId && e.type === 'show')
    );
  });
  await check('open_tab reuses a blank tab and a tab already on the page', async () => {
    const first = idOf(await run('browser_open_tab', {}, 'T7')); // blank
    const second = idOf(await run('browser_open_tab', { url: `${base}/` }, 'T7')); // reuses the blank one
    const third = await run('browser_open_tab', { url: `${base}/` }, 'T7'); // same page, no new tab
    const fourth = idOf(await run('browser_open_tab', { url: `${base}/b` }, 'T7')); // different page, new tab

    return second === first && idOf(third) === first && third.includes('Reused') && fourth !== first && mgr.list('T7').length === 2;
  });
}

export async function runBrowserTabsSpike() {
  const srv = createServer((req, response) => {
    response.setHeader('content-type', 'text/html');
    response.end(req.url === '/b' ? PAGE('Page B', '<h1>Beta</h1><button>Press B</button>') : PAGE('Page A', '<h1>Alpha</h1><button>Press A</button>'));
  });
  await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  const win = new BrowserWindow({ width: 900, height: 700, show: false });
  const events: BrowserEvent[] = [];
  const mgr = new BrowserManager(win, (e) => events.push(e), { allowLocal: true });
  const tools: Record<string, StructuredToolInterface> = Object.fromEntries(browserTools(() => mgr).map((tool) => [tool.name, tool]));
  const cfg = (thread: string) => ({ configurable: { thread_id: thread } });
  const run = (name: string, args: object, thread = 'T1') => tools[name].invoke(args, cfg(thread)) as Promise<string>;
  const results: [string, boolean, string?][] = [];
  const check = async (name: string, fn: () => Promise<boolean>) => {
    try {
      results.push([name, await fn()]);
    } catch (e) {
      results.push([name, false, String((e as { message?: unknown } | null | undefined)?.message ?? e)]);
    }
  };

  const spike: Spike = { check, run, mgr, events, base };
  const tabs: Tabs = { firstTabId: '', secondTabId: '' };
  await checkTwoTabs(spike, tabs);
  await checkTabUse(spike, tabs);
  await checkIsolation(spike, tabs);
  await checkOwnership(spike, tabs);
  await checkControl(spike);
  mgr.destroy();
  for (const [name, ok, e] of results) {
    console.log(`TABS> ${ok ? 'ok  ' : 'FAIL'} ${name}${e ? ` :: ${e}` : ''}`);
  }

  console.log(`TABS> ${results.every((result) => result[1]) ? 'ALL PASSED' : 'FAILURES'}`);
  srv.close();
  app.exit(results.every((result) => result[1]) ? 0 : 1);
}
