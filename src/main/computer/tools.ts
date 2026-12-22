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
const x = z.number().optional().describe('X in pixels of the latest screenshot of this window.');
const y = z.number().optional().describe('Y in pixels of the latest screenshot of this window.');
const modifiers = z.array(z.enum(['cmd', 'shift', 'option', 'ctrl', 'fn'])).optional();

export const MAX_IMAGE = 1280;

export function computerTools(d: ComputerDeps) {
  /** What was last shown of each chat's window: only those elements can be acted on. The rest places the cursor. */
  const shown = new Map<string, { tokens: Set<string>; centres: Map<string, { x: number; y: number }>; scale: number }>();

  /** Each chat's stop signal, checked again after the overlay has taken its moment. */
  const signalled = new Map<string, AbortSignal>();

  /** What the user is shown must never stop the work. */
  const show = async (step: Step) => {
    try {
      // A window closed mid-animation (Stop) may never answer, so this does not wait for ever.
      await Promise.race([d.show?.(step), new Promise((done) => setTimeout(done, 2000).unref())]);
    } catch (e) {
      console.warn('[computer] Could not draw the overlay:', errorMessage(e));
    }
  };

  /** Errors go back to the model as text, like every other tool's. */
  const guarded =
    <A>(f: (args: A, threadId: string) => Promise<string | Part[]>) =>
    async (args: A, cfg: Config): Promise<string | Part[]> => {
      try {
        const threadId = threadOf(cfg);
        if (cfg.configurable?.ls_agent_type === 'subagent') {
          throw new Error('Sub-agents cannot use the computer. Do it in the main chat.');
        }

        if (d.isWorker(threadId)) {
          throw new Error('Background workers cannot use the computer.');
        }

        if (d.enabled && !d.enabled()) {
          throw new Error('Computer use is switched off in Settings.');
        }

        if (cfg.signal?.aborted) {
          throw new Error('Stopped by the user.');
        }

        d.lock.acquire(threadId);
        if (cfg.signal) {
          signalled.set(threadId, cfg.signal);
        }

        return await f(args, threadId);
      } catch (e) {
        return `Error: ${errorMessage(e)}`;
      }
    };

  /** Checks the target, records the grant (the call only got here once allowed), and gives the ids the driver wants. */
  const aim = async (threadId: string, a: { app: string; window: number }) => {
    const t = await targetWindow(d.driver, a.app, a.window, d.ownPid);
    grant(threadId, a.app);

    return { ...t, ids: { pid: t.window.pid, window_id: t.window.windowId } };
  };

  /** Either a shown element or a point, as the driver takes it. */
  const at = (threadId: string, a: { window: number; element?: string; x?: number; y?: number }, needed = true) => {
    if (a.element) {
      if (!shown.get(`${threadId}\0${a.window}`)?.tokens.has(a.element)) {
        throw new Error(`Element ${a.element} is not from the latest computer_look of window ${a.window}. Look again.`);
      }

      return { element_token: a.element };
    }

    if (a.x !== undefined && a.y !== undefined) {
      return { x: a.x, y: a.y };
    }

    if (needed) {
      throw new Error('Give an element, or both x and y.');
    }

    return {};
  };

  const act = async (threadId: string, a: { app: string; window: number }, name: string, args: Record<string, unknown>, doing: string) => {
    const t = await aim(threadId, a);
    const last = shown.get(`${threadId}\0${a.window}`);
    const px = (args.x ?? args.from_x) as number | undefined;
    const py = (args.y ?? args.from_y) as number | undefined;
    const point =
      typeof args.element_token === 'string'
        ? last?.centres.get(args.element_token)
        : px !== undefined && py !== undefined && last?.scale
          ? { x: t.window.x + px / last.scale, y: t.window.y + py / last.scale }
          : undefined;
    await show({
      text: `${doing} in ${t.appName}`,
      ...(point && t.window.onScreen ? { point, windowId: t.window.windowId, occluders: occluders(t.windows, t.window) } : {})
    });
    if (signalled.get(threadId)?.aborted) {
      throw new Error('Stopped by the user.');
    }

    return actionText(await d.driver.call(name, { ...t.ids, ...args }));
  };

  const list = async (_: unknown, threadId: string) => {
    grant(threadId, LIST_GRANT);
    const apps = (await d.driver.apps()).filter((p) => p.running && p.pid !== d.ownPid && !refusedApp(p.bundleId));
    const windows = (await d.driver.windows()).filter((w) => w.layer === 0 && w.width > 50 && w.height > 50);
    const lines = apps.flatMap((p) => {
      const own = windows.filter((w) => w.pid === p.pid);

      return own.length
        ? [
            `${p.name} (${p.bundleId})`,
            ...own.map((w) => `  window ${w.windowId}${w.title ? ` "${w.title.slice(0, 100)}"` : ''}${w.onScreen ? '' : ' (not on screen)'}`)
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
    const r = await d.driver.call('launch_app', { bundle_id: app });
    if (r.isError) {
      throw new Error(`${app} could not be started (${r.errorCode ?? 'unknown error'}).`);
    }

    return 'Started in the background. Call computer_list to find its window.';
  };

  const look = async (a: { app: string; window: number }, threadId: string): Promise<Part[]> => {
    const t = await aim(threadId, a);
    await show({ text: `Looking at ${t.appName}` });
    const r = await d.driver.call('get_window_state', {
      ...t.ids,
      tree_format: 'both',
      max_image_dimension: MAX_IMAGE,
      screenshot_format: 'jpeg',
      screenshot_quality: 75
    });
    if (r.isError) {
      throw new Error(`The window could not be read (${r.errorCode ?? 'unknown error'}).`);
    }

    const elements = (r.data.elements ?? []) as Element[];
    const tree = elementTree(elements, String(r.data.tree_markdown ?? ''));
    const centres = new Map(
      elements.flatMap((e) => (e.frame ? [[e.element_token, { x: e.frame.x + e.frame.w / 2, y: e.frame.y + e.frame.h / 2 }] as const] : []))
    );
    shown.set(`${threadId}\0${a.window}`, { tokens: tree.tokens, centres, scale: t.window.width ? Number(r.data.screenshot_width ?? 0) / t.window.width : 0 });
    const size = r.data.screenshot_width
      ? `Screenshot ${r.data.screenshot_width}×${r.data.screenshot_height}.`
      : `No screenshot: the user may need to allow Screen Recording for ${theme.brand.shortName} and restart it.`;

    return [{ type: 'text', text: `${size}\n${untrusted(tree.text || '(no elements)')}` }, ...imageParts(r)];
  };

  const zoom = async (a: { app: string; window: number; x1: number; y1: number; x2: number; y2: number }, threadId: string): Promise<Part[]> => {
    const r = await d.driver.call('zoom', { ...(await aim(threadId, a)).ids, x1: a.x1, y1: a.y1, x2: a.x2, y2: a.y2 });
    if (r.isError || !r.images.length) {
      throw new Error(`Could not zoom (${r.errorCode ?? 'no image'}). Look at the window first.`);
    }

    return [{ type: 'text', text: 'Zoomed. Coordinates for other tools are still those of the full screenshot.' }, ...imageParts(r)];
  };

  const background = { delivery_mode: 'background' };

  /** A tool that returns a picture also keeps a small copy of it beside the result, for the transcript; the model gets the full one. */
  const picture =
    <A>(f: (args: A, threadId: string) => Promise<Part[]>) =>
    async (args: A, cfg: Config): Promise<[string | Part[], { thumbnail: string } | undefined]> => {
      const out = await guarded(f)(args, cfg);
      const image = Array.isArray(out) ? out.find((p) => p.type === 'image_url') : undefined;
      const thumbnail = image?.type === 'image_url' ? d.thumbnail?.(image.image_url.url.slice(image.image_url.url.indexOf(',') + 1)) : undefined;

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
      guarded((a: { app: string; window: number; element?: string; x?: number; y?: number; button?: string; count?: number }, t) =>
        act(t, a, 'click', { ...at(t, a), ...(a.button ? { button: a.button } : {}), ...(a.count ? { count: a.count } : {}), ...background }, 'Clicking')
      ),
      {
        name: 'computer_click',
        description: 'Click an element or a point in a window.',
        schema: z.object({ ...target, element, x, y, button: z.enum(['left', 'right', 'middle']).optional(), count: z.number().int().min(1).max(3).optional() })
      }
    ),
    tool(
      guarded((a: { app: string; window: number; from_x: number; from_y: number; to_x: number; to_y: number }, t) =>
        act(t, a, 'drag', { from_x: a.from_x, from_y: a.from_y, to_x: a.to_x, to_y: a.to_y, ...background }, 'Dragging')
      ),
      {
        name: 'computer_drag',
        description: 'Drag from one point to another, in screenshot pixels.',
        schema: z.object({ ...target, from_x: z.number(), from_y: z.number(), to_x: z.number(), to_y: z.number() })
      }
    ),
    tool(
      guarded((a: { app: string; window: number; element?: string; x?: number; y?: number; direction: string; amount?: number }, t) =>
        act(t, a, 'scroll', { ...at(t, a, false), direction: a.direction, ...(a.amount ? { amount: a.amount } : {}), ...background }, 'Scrolling')
      ),
      {
        name: 'computer_scroll',
        description: 'Scroll a window.',
        schema: z.object({ ...target, element, x, y, direction: z.enum(['up', 'down', 'left', 'right']), amount: z.number().int().min(1).max(50).optional() })
      }
    ),
    tool(
      guarded((a: { app: string; window: number; element?: string; x?: number; y?: number; text: string }, t) =>
        act(t, a, 'type_text', { ...at(t, a, false), text: a.text, ...background }, 'Typing')
      ),
      {
        name: 'computer_type',
        description: 'Type text into a field (an element or point), or into whatever has the window’s focus.',
        schema: z.object({ ...target, element, x, y, text: z.string() })
      }
    ),
    tool(
      guarded((a: { app: string; window: number; key: string; modifiers?: string[] }, t) => {
        if (systemChord(a.key, a.modifiers)) {
          throw new Error('That shortcut acts on the whole computer, so it is not allowed.');
        }

        return act(
          t,
          a,
          'press_key',
          { key: a.key, ...(a.modifiers?.length ? { modifiers: a.modifiers } : {}), ...background },
          `Pressing ${[...(a.modifiers ?? []), a.key].join('+')}`
        );
      }),
      {
        name: 'computer_key',
        description: 'Press a key, with modifiers for a shortcut: return, tab, escape, a letter.',
        schema: z.object({ ...target, key: z.string(), modifiers })
      }
    ),
    tool(
      guarded((a: { app: string; window: number; element: string; value: string }, t) =>
        act(t, a, 'set_value', { ...at(t, a), value: a.value }, 'Filling in a field')
      ),
      {
        name: 'computer_set_value',
        description: 'Replace the value of a field. Use it where typing is refused.',
        schema: z.object({ ...target, element: z.string(), value: z.string() })
      }
    )
  ];
}
