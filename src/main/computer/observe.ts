/** The computer tools' handlers that only look or open: listing apps, opening one, screenshots and zooming. */
import { LIST_GRANT, refusedApp } from '../../shared/computer';
import { grant } from './guard';
import { elementTree, imageParts, untrusted, type Element, type Part } from './results';
import type { ComputerSession } from './session';
import { theme } from '../../themes/active';

export const MAX_IMAGE = 1280;

function zoomWith({ deps, aim }: Pick<ComputerSession, 'deps' | 'aim'>) {
  return async (args: { app: string; window: number; x1: number; y1: number; x2: number; y2: number }, threadId: string): Promise<Part[]> => {
    const { ids } = await aim(threadId, args);
    const result = await deps.driver.call('zoom', { ...ids, x1: args.x1, y1: args.y1, x2: args.x2, y2: args.y2 });
    if (result.isError || !result.images.length) {
      throw new Error(`Could not zoom (${result.errorCode ?? 'no image'}). Look at the window first.`);
    }

    return [{ type: 'text', text: 'Zoomed. Coordinates for other tools are still those of the full screenshot.' }, ...imageParts(result)];
  };
}

export function createObservers({ deps, shown, show, aim }: ComputerSession) {
  const list = async (_: unknown, threadId: string) => {
    grant(threadId, LIST_GRANT);
    const running = await deps.driver.apps();
    const apps = running.filter((app) => app.running && app.pid !== deps.ownPid && !refusedApp(app.bundleId));
    const allWindows = await deps.driver.windows();
    const windows = allWindows.filter((window) => window.layer === 0 && window.width > 50 && window.height > 50);
    const lines = apps.flatMap((app) => {
      const own = windows.filter((window) => window.pid === app.pid);

      return own.length
        ? [
            `${app.name} (${app.bundleId})`,
            ...own.map(
              (window) => `  window ${window.windowId}${window.title ? ` "${window.title.slice(0, 100)}"` : ''}${window.onScreen ? '' : ' (not on screen)'}`
            )
          ]
        : [];
    });

    return lines.length ? untrusted(lines.join('\n')) : 'No app that may be used has a window open. Start one with computer_open_app.';
  };

  const open = async ({ app }: { app: string }, threadId: string) => {
    if (refusedApp(app)) {
      throw new Error(`${app} is off limits to computer use.`);
    }

    grant(threadId, app);
    await show({ text: `Opening ${app.split('.').pop()}` });
    const result = await deps.driver.call('launch_app', { bundle_id: app });
    if (result.isError) {
      throw new Error(`${app} could not be started (${result.errorCode ?? 'unknown error'}).`);
    }

    return 'Started in the background. Call computer_list to find its window.';
  };

  const look = async (args: { app: string; window: number }, threadId: string): Promise<Part[]> => {
    const target = await aim(threadId, args);
    await show({ text: `Looking at ${target.appName}` });
    const result = await deps.driver.call('get_window_state', {
      ...target.ids,
      tree_format: 'both',
      max_image_dimension: MAX_IMAGE,
      screenshot_format: 'jpeg',
      screenshot_quality: 75
    });
    if (result.isError) {
      throw new Error(`The window could not be read (${result.errorCode ?? 'unknown error'}).`);
    }

    const elements = (result.data.elements ?? []) as Element[];
    const tree = elementTree(elements, String(result.data.tree_markdown ?? ''));
    const centres = new Map(
      elements.flatMap((e) => (e.frame ? [[e.element_token, { x: e.frame.x + e.frame.w / 2, y: e.frame.y + e.frame.h / 2 }] as const] : []))
    );
    shown.set(`${threadId}\0${args.window}`, {
      tokens: tree.tokens,
      centres,
      scale: target.window.width ? Number(result.data.screenshot_width ?? 0) / target.window.width : 0
    });
    const size = result.data.screenshot_width
      ? `Screenshot ${result.data.screenshot_width}×${result.data.screenshot_height}.`
      : `No screenshot: the user may need to allow Screen Recording for ${theme.brand.shortName} and restart it.`;

    return [{ type: 'text', text: `${size}\n${untrusted(tree.text || '(no elements)')}` }, ...imageParts(result)];
  };

  return { list, open, look, zoom: zoomWith({ deps, aim }) };
}
