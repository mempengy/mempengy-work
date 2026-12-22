/**
 * The agent's computer tools. Every one that touches an app names it by bundle id (which the approval card shows and the grant
 * is recorded under) and one of its windows, checked again here just before acting. Delivery is always in the background.
 */
import { tool } from '@langchain/core/tools';
import { z } from 'zod';
import { LIST_GRANT, refusedApp } from '../../shared/computer';
import { errorMessage } from '../../shared/errors';
import { threadOf, type ToolConfig } from '../agent/tools/tool-helpers';
import type { ComputerDriver } from './driver';
import { grant, occluders, systemChord, targetWindow, type ControlLock } from './guard';
import type { Step } from './overlay';
import { actionText, elementTree, imageParts, untrusted, type Element, type Part } from './results';
import { theme } from '../../themes/active';

export interface ComputerDeps {
  driver: ComputerDriver;
  lock: ControlLock;
  /** Background workers run unattended, so they get no desktop. */
  isWorker: (threadId: string) => boolean;
  /** Mempengy's own process. */
  ownPid: number;
  /** The setting, read on every call, so switching it off stops a run that is under way. */
  enabled?: () => boolean;
  /** Shows the user what is about to happen. */
  show?: (step: Step) => Promise<void>;
  /** A small copy of a screenshot for the transcript, as a data URL. */
  thumbnail?: (base64: string) => string | undefined;
}

type Config = ToolConfig & { configurable?: { ls_agent_type?: string } };

const app = z.string().describe('Bundle id of the app, as computer_list shows it, for example com.apple.calculator.');
const window = z.number().int().describe('Window id from computer_list.');
const target = { app, window };
const element = z.string().optional().describe('Element token from the latest computer_look of this window, like s00000001:4. Preferred over x and y.');
const xSchema = z.number().optional().describe('X in pixels of the latest screenshot of this window.');
const ySchema = z.number().optional().describe('Y in pixels of the latest screenshot of this window.');
const modifiers = z.array(z.enum(['cmd', 'shift', 'option', 'ctrl', 'fn'])).optional();

export const MAX_IMAGE = 1280;

export function computerTools(deps: ComputerDeps) {
  /** What was last shown of each chat's window: only those elements can be acted on. The rest places the cursor. */
  const shown = new Map<string, { tokens: Set<string>; centres: Map<string, { x: number; y: number }>; scale: number }>();

  /** Each chat's stop signal, checked again after the overlay has taken its moment. */
  const signalled = new Map<string, AbortSignal>();

  /** What the user is shown must never stop the work. */
  const show = async (step: Step) => {
    try {
      // A window closed mid-animation (Stop) may never answer, so this does not wait for ever.
      await Promise.race([deps.show?.(step), new Promise((done) => setTimeout(done, 2000).unref())]);
    } catch (e) {
      console.warn('[computer] Could not draw the overlay:', errorMessage(e));
    }
  };

  /** Errors go back to the model as text, like every other tool's. */
  const guarded =
    <Args>(handler: (args: Args, threadId: string) => Promise<string | Part[]>) =>
    async (args: Args, cfg: Config): Promise<string | Part[]> => {
      try {
        const threadId = threadOf(cfg);
        if (cfg.configurable?.ls_agent_type === 'subagent') {
          throw new Error('Sub-agents cannot use the computer. Do it in the main chat.');
        }

        if (deps.isWorker(threadId)) {
          throw new Error('Background workers cannot use the computer.');
        }

        if (deps.enabled && !deps.enabled()) {
          throw new Error('Computer use is switched off in Settings.');
        }

        if (cfg.signal?.aborted) {
          throw new Error('Stopped by the user.');
        }

        deps.lock.acquire(threadId);
        if (cfg.signal) {
          signalled.set(threadId, cfg.signal);
        }

        return await handler(args, threadId);
      } catch (e) {
        return `Error: ${errorMessage(e)}`;
      }
    };

  /** Checks the target, records the grant (the call only got here once allowed), and gives the ids the driver wants. */
  const aim = async (threadId: string, args: { app: string; window: number }) => {
    const target = await targetWindow(deps.driver, args.app, args.window, deps.ownPid);
    grant(threadId, args.app);

    return { ...target, ids: { pid: target.window.pid, window_id: target.window.windowId } };
  };

  /** Either a shown element or a point, as the driver takes it. */
  const at = (threadId: string, args: { window: number; element?: string; x?: number; y?: number }, needed = true) => {
    if (args.element) {
      if (!shown.get(`${threadId}\0${args.window}`)?.tokens.has(args.element)) {
        throw new Error(`Element ${args.element} is not from the latest computer_look of window ${args.window}. Look again.`);
      }

      return { element_token: args.element };
    }

    if (args.x !== undefined && args.y !== undefined) {
      return { x: args.x, y: args.y };
    }

    if (needed) {
      throw new Error('Give an element, or both x and y.');
    }

    return {};
  };

  const act = async (threadId: string, request: { app: string; window: number }, name: string, args: Record<string, unknown>, doing: string) => {
    const target = await aim(threadId, request);
    const last = shown.get(`${threadId}\0${request.window}`);
    const px = (args.x ?? args.from_x) as number | undefined;
    const py = (args.y ?? args.from_y) as number | undefined;
    let point: { x: number; y: number } | undefined;
    if (typeof args.element_token === 'string') {
      point = last?.centres.get(args.element_token);
    } else if (px !== undefined && py !== undefined && last?.scale) {
      point = { x: target.window.x + px / last.scale, y: target.window.y + py / last.scale };
    }

    await show({
      text: `${doing} in ${target.appName}`,
      ...(point && target.window.onScreen ? { point, windowId: target.window.windowId, occluders: occluders(target.windows, target.window) } : {})
    });
    if (signalled.get(threadId)?.aborted) {
      throw new Error('Stopped by the user.');
    }

    return actionText(await deps.driver.call(name, { ...target.ids, ...args }));
  };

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

  const zoom = async (args: { app: string; window: number; x1: number; y1: number; x2: number; y2: number }, threadId: string): Promise<Part[]> => {
    const { ids } = await aim(threadId, args);
    const result = await deps.driver.call('zoom', { ...ids, x1: args.x1, y1: args.y1, x2: args.x2, y2: args.y2 });
    if (result.isError || !result.images.length) {
      throw new Error(`Could not zoom (${result.errorCode ?? 'no image'}). Look at the window first.`);
    }

    return [{ type: 'text', text: 'Zoomed. Coordinates for other tools are still those of the full screenshot.' }, ...imageParts(result)];
  };

  const background = { delivery_mode: 'background' };

  /** A tool that returns a picture also keeps a small copy of it beside the result, for the transcript; the model gets the full one. */
  const picture =
    <Args>(handler: (args: Args, threadId: string) => Promise<Part[]>) =>
    async (args: Args, cfg: Config): Promise<[string | Part[], { thumbnail: string } | undefined]> => {
      const out = await guarded(handler)(args, cfg);
      const image = Array.isArray(out) ? out.find((part) => part.type === 'image_url') : undefined;
      const thumbnail = image?.type === 'image_url' ? deps.thumbnail?.(image.image_url.url.slice(image.image_url.url.indexOf(',') + 1)) : undefined;

      return [out, thumbnail ? { thumbnail } : undefined];
    };

  return [
    tool(guarded(list), { name: 'computer_list', description: 'List running apps and their windows. Start here.', schema: z.object({}) }),
    tool(guarded(open), { name: 'computer_open_app', description: 'Start an app in the background, by bundle id.', schema: z.object({ app }) }),
    tool(picture(look), {
      name: 'computer_look',
      responseFormat: 'content_and_artifact',
      description: 'Screenshot of one window and its elements with their tokens. Look again after acting.',
      schema: z.object(target)
    }),
    tool(picture(zoom), {
      name: 'computer_zoom',
      responseFormat: 'content_and_artifact',
      description: 'A part of a window at full resolution, to read small text. Corners are in screenshot pixels.',
      schema: z.object({ ...target, x1: z.number(), y1: z.number(), x2: z.number(), y2: z.number() })
    }),
    tool(
      guarded((args: { app: string; window: number; element?: string; x?: number; y?: number; button?: string; count?: number }, target) =>
        act(
          target,
          args,
          'click',
          { ...at(target, args), ...(args.button ? { button: args.button } : {}), ...(args.count ? { count: args.count } : {}), ...background },
          'Clicking'
        )
      ),
      {
        name: 'computer_click',
        description: 'Click an element or a point in a window.',
        schema: z.object({
          ...target,
          element,
          x: xSchema,
          y: ySchema,
          button: z.enum(['left', 'right', 'middle']).optional(),
          count: z.number().int().min(1).max(3).optional()
        })
      }
    ),
    tool(
      guarded((args: { app: string; window: number; from_x: number; from_y: number; to_x: number; to_y: number }, target) =>
        act(target, args, 'drag', { from_x: args.from_x, from_y: args.from_y, to_x: args.to_x, to_y: args.to_y, ...background }, 'Dragging')
      ),
      {
        name: 'computer_drag',
        description: 'Drag from one point to another, in screenshot pixels.',
        schema: z.object({ ...target, from_x: z.number(), from_y: z.number(), to_x: z.number(), to_y: z.number() })
      }
    ),
    tool(
      guarded((args: { app: string; window: number; element?: string; x?: number; y?: number; direction: string; amount?: number }, target) =>
        act(
          target,
          args,
          'scroll',
          { ...at(target, args, false), direction: args.direction, ...(args.amount ? { amount: args.amount } : {}), ...background },
          'Scrolling'
        )
      ),
      {
        name: 'computer_scroll',
        description: 'Scroll a window.',
        schema: z.object({
          ...target,
          element,
          x: xSchema,
          y: ySchema,
          direction: z.enum(['up', 'down', 'left', 'right']),
          amount: z.number().int().min(1).max(50).optional()
        })
      }
    ),
    tool(
      guarded((args: { app: string; window: number; element?: string; x?: number; y?: number; text: string }, target) =>
        act(target, args, 'type_text', { ...at(target, args, false), text: args.text, ...background }, 'Typing')
      ),
      {
        name: 'computer_type',
        description: 'Type text into a field (an element or point), or into whatever has the window’s focus.',
        schema: z.object({ ...target, element, x: xSchema, y: ySchema, text: z.string() })
      }
    ),
    tool(
      guarded((args: { app: string; window: number; key: string; modifiers?: string[] }, target) => {
        if (systemChord(args.key, args.modifiers)) {
          throw new Error('That shortcut acts on the whole computer, so it is not allowed.');
        }

        return act(
          target,
          args,
          'press_key',
          { key: args.key, ...(args.modifiers?.length ? { modifiers: args.modifiers } : {}), ...background },
          `Pressing ${[...(args.modifiers ?? []), args.key].join('+')}`
        );
      }),
      {
        name: 'computer_key',
        description: 'Press a key, with modifiers for a shortcut: return, tab, escape, a letter.',
        schema: z.object({ ...target, key: z.string(), modifiers })
      }
    ),
    tool(
      guarded((args: { app: string; window: number; element: string; value: string }, target) =>
        act(target, args, 'set_value', { ...at(target, args), value: args.value }, 'Filling in a field')
      ),
      {
        name: 'computer_set_value',
        description: 'Replace the value of a field. Use it where typing is refused.',
        schema: z.object({ ...target, element: z.string(), value: z.string() })
      }
    )
  ];
}
