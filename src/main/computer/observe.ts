/** The computer tools' handlers that only look or open: listing apps, opening one, screenshots and zooming. */
import { isOffLimitsApp, LIST_GRANT } from '../../shared/computer';
import { grant } from './guard';
import { imageParts, untrusted, type Part } from './results';
import { checkApp, mayUseApp, type ComputerSession } from './session';
import { lookAt } from './window-state';

function zoomWith({ deps, aim }: Pick<ComputerSession, 'deps' | 'aim'>) {
  return async (args: { app: string; window: number; x1: number; y1: number; x2: number; y2: number }, threadId: string): Promise<Part[]> => {
    const { ids } = await aim(threadId, args);
    const result = await deps.driver.call('zoom', { ...ids, x1: args.x1, y1: args.y1, x2: args.x2, y2: args.y2 });
    if (result.isError || !result.images.length) {
      throw new Error(`Could not zoom (${result.errorCode ?? 'no image'}). Look at the window with screenshot: true first.`);
    }

    return [{ type: 'text', text: 'Zoomed. Coordinates for other tools are still those of the full screenshot.' }, ...imageParts(result)];
  };
}

export function createObservers({ deps, shown, show, stepFor, aim }: ComputerSession) {
  const list = async (_: unknown, threadId: string) => {
    grant(threadId, LIST_GRANT);
    const running = await deps.driver.apps();
    const apps = running.filter((app) => app.running && app.pid !== deps.ownPid && !isOffLimitsApp(app.bundleId));
    const allWindows = await deps.driver.windows();
    const windows = allWindows.filter((window) => window.layer === 0 && window.width > 50 && window.height > 50);
    const lines = apps.flatMap((app) => {
      const own = windows.filter((window) => window.pid === app.pid);

      // The titles of a high-risk app's windows (a page, a file, an account) stay unread until it is allowed.
      const isOpen = mayUseApp(deps, threadId, app.bundleId!);
      const title = (window: (typeof own)[number]) => (isOpen && window.title ? ` "${window.title.slice(0, 100)}"` : '');

      return own.length
        ? [
            `${app.name} (${app.bundleId})${isOpen ? '' : ' [high-risk: ask for it before using it]'}`,
            ...own.map((window) => `  window ${window.windowId}${title(window)}${window.onScreen ? '' : ' (not on screen)'}`)
          ]
        : [];
    });

    return lines.length ? untrusted(lines.join('\n')) : 'No app that may be used has a window open. Start one with computer_open_app.';
  };

  const open = async ({ app }: { app: string }, threadId: string) => {
    if (isOffLimitsApp(app)) {
      throw new Error(`${app} is off limits to computer use.`);
    }

    checkApp(deps, threadId, app);
    grant(threadId, app);
    await show({ text: `Opening ${app.split('.').pop()}` });
    const result = await deps.driver.call('launch_app', { bundle_id: app });
    if (result.isError) {
      throw new Error(`${app} could not be started (${result.errorCode ?? 'unknown error'}).`);
    }

    return 'Started in the background. Call computer_list to find its window.';
  };

  const look = async (args: { app: string; window: number; screenshot?: boolean; query?: string }, threadId: string): Promise<Part[]> => {
    const target = await aim(threadId, args);
    await show(stepFor(threadId, target, { text: `Looking at ${target.appName}` }));

    const read = { driver: deps.driver, shown, key: `${threadId}\0${args.window}`, window: target.window };

    return lookAt(read, { wantsScreenshot: args.screenshot, query: args.query });
  };

  return { list, open, look, zoom: zoomWith({ deps, aim }) };
}
