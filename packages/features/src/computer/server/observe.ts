/** The computer tools' handlers that only look or open: listing apps, opening one, screenshots and zooming. */
import { isOffLimitsApp, LIST_GRANT } from '@mempengy/shared/features/computer/common/rules';
import { errorMessage } from '@mempengy/shared/feature-api/shared';
import type { AppInfo, WindowInfo } from './driver';
import { bundleIdOf, type AppGrants } from './guard';
import { imageParts, untrusted, type Part } from './results';
import { checkApp, mayUseApp, type ComputerDeps, type ComputerSession } from './session';
import { lookAt } from './window-state';

function zoomWith({ deps, aim, shown }: Pick<ComputerSession, 'deps' | 'aim' | 'shown'>) {
  return async (args: { app: string; window: number; x1: number; y1: number; x2: number; y2: number }, threadId: string): Promise<Part[]> => {
    const { ids } = await aim(threadId, args);
    const result = await deps.driver.call('zoom', { ...ids, x1: args.x1, y1: args.y1, x2: args.x2, y2: args.y2 });
    if (result.isError || !result.images.length) {
      throw new Error(`Could not zoom (${result.errorCode ?? 'no image'}). Look at the window with screenshot: true first.`);
    }

    shown.countOther(`${threadId}\0${args.window}`);

    return [{ type: 'text', text: 'Zoomed. Coordinates for other tools are still those of the full screenshot.' }, ...imageParts(result)];
  };
}

/** Listing apps and windows, for `computer_list` and for the answer to a request for access. */
function createLists(deps: ComputerDeps, grants: AppGrants) {
  /** The apps that may be named to the model, and the windows worth showing. */
  const survey = async () => {
    const found = await deps.driver.apps();
    const allWindows = await deps.driver.windows();

    return {
      apps: found.filter((app) => app.pid !== deps.ownPid && !isOffLimitsApp(app.bundleId)),
      windows: allWindows.filter((window) => window.layer === 0 && window.width > 50 && window.height > 50)
    };
  };

  /** An app and its windows, or nothing for one with no window open. */
  const linesFor = (app: AppInfo, windows: WindowInfo[], threadId: string): string[] => {
    const own = app.running ? windows.filter((window) => window.pid === app.pid) : [];

    // The titles of a high-risk app's windows (a page, a file, an account) stay unread until it is allowed.
    const isOpen = mayUseApp(deps, threadId, app.bundleId);
    const title = (window: WindowInfo) => (isOpen && window.title ? ` "${window.title.slice(0, 100)}"` : '');

    return own.length
      ? [
          `${app.name} (${app.bundleId})${isOpen ? '' : ' [high-risk: ask for it before using it]'}`,
          ...own.map((window) => `  window ${window.windowId}${title(window)}${window.onScreen ? '' : ' (not on screen)'}`)
        ]
      : [];
  };

  const list = async (_: unknown, threadId: string) => {
    grants.grant(threadId, LIST_GRANT);
    const { apps, windows } = await survey();
    const lines = apps.flatMap((app) => linesFor(app, windows, threadId));

    return lines.length ? untrusted(lines.join('\n')) : 'No app that may be used has a window open. Start one with computer_open_app.';
  };

  return { survey, linesFor, list };
}

type Look = (args: { app: string; window: number }, threadId: string) => Promise<Part[]>;

/**
 * What there is to work with in the apps access was asked for, so the model need not list and look first: their windows, and what
 * is in it when there is only one.
 */
function createOpening({ deps, shown }: Pick<ComputerSession, 'deps' | 'shown'>, { survey, linesFor }: ReturnType<typeof createLists>, look: Look) {
  return async ({ names }: { names: string[] }, threadId: string): Promise<Part[]> => {
    const asked = new Set(names.map((name) => name.trim().toLowerCase()));
    const { apps, windows } = await survey();
    const named = apps.filter((app) => asked.has(app.name.toLowerCase()) || asked.has(app.bundleId.toLowerCase()));
    if (!named.length) {
      return [{ type: 'text', text: '\n\nNone of these apps was found by that name. Call computer_list.' }];
    }

    const lines = named.flatMap((app) => {
      const own = linesFor(app, windows, threadId);

      return own.length ? own : [`${app.name} (${app.bundleId}) has no window open. Start it with computer_open_app.`];
    });
    const parts: Part[] = [{ type: 'text', text: `\n\nThe windows of these apps:\n${untrusted(lines.join('\n'))}\n` }];
    const usable = named
      .filter((app) => app.running && mayUseApp(deps, threadId, app.bundleId))
      .flatMap((app) => windows.filter((window) => window.pid === app.pid).map((window) => ({ app: app.bundleId, window: window.windowId })));
    if (usable.length !== 1) {
      shown.countOther(threadId);

      return parts;
    }

    try {
      return [...parts, ...(await look(usable[0], threadId))];
    } catch (e) {
      // Access stands all the same.
      return [...parts, { type: 'text', text: `The window could not be read yet: ${errorMessage(e)}` }];
    }
  };
}

export function createObservers({ deps, grants, shown, show, stepFor, aim }: ComputerSession) {
  const lists = createLists(deps, grants);

  const open = async ({ app: asked }: { app: string }, threadId: string) => {
    const app = bundleIdOf(asked, await deps.driver.apps());
    if (isOffLimitsApp(app)) {
      throw new Error(`${app} is off limits to computer use.`);
    }

    checkApp(deps, threadId, app);
    grants.grant(threadId, app);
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

  return { list: lists.list, open, look, opening: createOpening({ deps, shown }, lists, look), zoom: zoomWith({ deps, aim, shown }) };
}
