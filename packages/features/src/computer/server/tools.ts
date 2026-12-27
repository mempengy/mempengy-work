/**
 * The agent's computer tools. Every one that touches an app names it by bundle id (which the approval card shows and the grant
 * is recorded under) and one of its windows, checked again here just before acting. Delivery is always in the background.
 */
import { tool } from '@langchain/core/tools';
import { z } from 'zod';
import { accessTool } from './access-tool';
import { blockedMenu, systemChord } from './guard';
import { MAX_STEPS, stepSchema } from './plan-steps';
import { createRunSteps } from './steps';
import { createObservers } from './observe';
import { timedDriver } from './timing';
import { createSession, type ComputerDeps, type ComputerSession } from './session';

export type { ComputerDeps } from './session';
export { MAX_IMAGE } from './window-state';

const app = z.string().describe('Bundle id of the app, as computer_list shows it, for example com.apple.calculator.');
const window = z.number().int().describe('Window id from computer_list.');
const target = { app, window };
const element = z.string().optional().describe('Element id as last shown for this window, like e12. Preferred over x and y.');
const xSchema = z.number().optional().describe('X in pixels of the latest screenshot of this window.');
const ySchema = z.number().optional().describe('Y in pixels of the latest screenshot of this window.');
const modifiers = z.array(z.enum(['cmd', 'shift', 'option', 'ctrl', 'fn'])).optional();

const background = { delivery_mode: 'background' };

/** The tools that ask for access, list, open and look. */
function lookTools(session: ComputerSession) {
  const { guarded, picture } = session;
  const observers = createObservers(session);
  const { list, open, look, zoom } = observers;

  return [
    accessTool(session, observers),
    tool(guarded(list), {
      name: 'computer_list',
      description: 'List all running apps and their windows, when computer_request_access did not show the one you need.',
      schema: z.object({})
    }),
    tool(guarded(open), { name: 'computer_open_app', description: 'Start an app in the background, by bundle id.', schema: z.object({ app }) }),
    tool(picture(look), {
      name: 'computer_look',
      responseFormat: 'content_and_artifact',
      description:
        'All elements of one window with their ids. A screenshot comes too the first time, when the elements say little, or with screenshot: true, which you need to act by x and y or to see layout, colour or pictures. query keeps only the lines with those words.',
      schema: z.object({ ...target, screenshot: z.boolean().optional(), query: z.string().optional().describe('Words to look for, separated by |.') })
    }),
    tool(picture(zoom), {
      name: 'computer_zoom',
      responseFormat: 'content_and_artifact',
      description: 'A part of a window at full resolution, to read small text. Corners are in screenshot pixels.',
      schema: z.object({ ...target, x1: z.number(), y1: z.number(), x2: z.number(), y2: z.number() })
    })
  ];
}

/** The tools that work the mouse. */
function pointerTools({ picture, at, act }: ComputerSession) {
  return [
    tool(
      picture((args: { app: string; window: number; element?: string; x?: number; y?: number; button?: string; count?: number }, target) =>
        act(target, args, {
          name: 'click',
          args: { ...at(target, args), ...(args.button ? { button: args.button } : {}), ...(args.count ? { count: args.count } : {}), ...background },
          doing: 'Clicking'
        })
      ),
      {
        name: 'computer_click',
        responseFormat: 'content_and_artifact',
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
      picture((args: { app: string; window: number; from_x: number; from_y: number; to_x: number; to_y: number }, target) =>
        act(target, args, {
          name: 'drag',
          args: { from_x: args.from_x, from_y: args.from_y, to_x: args.to_x, to_y: args.to_y, ...background },
          doing: 'Dragging'
        })
      ),
      {
        name: 'computer_drag',
        responseFormat: 'content_and_artifact',
        description: 'Drag from one point to another, in screenshot pixels.',
        schema: z.object({ ...target, from_x: z.number(), from_y: z.number(), to_x: z.number(), to_y: z.number() })
      }
    ),
    tool(
      picture((args: { app: string; window: number; element?: string; x?: number; y?: number; direction: string; amount?: number }, target) =>
        act(target, args, {
          name: 'scroll',
          args: { ...at(target, args, false), direction: args.direction, ...(args.amount ? { amount: args.amount } : {}), ...background },
          doing: 'Scrolling'
        })
      ),
      {
        name: 'computer_scroll',
        responseFormat: 'content_and_artifact',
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
    )
  ];
}

/** The tools that work the keyboard and fill in fields. */
function keyboardTools({ picture, at, act }: ComputerSession) {
  return [
    tool(
      picture((args: { app: string; window: number; element?: string; x?: number; y?: number; text: string }, target) =>
        act(target, args, { name: 'type_text', args: { ...at(target, args, false), text: args.text, ...background }, doing: 'Typing' })
      ),
      {
        name: 'computer_type',
        responseFormat: 'content_and_artifact',
        description: 'Type text into a field (an element or point), or into whatever has the window’s focus.',
        schema: z.object({ ...target, element, x: xSchema, y: ySchema, text: z.string() })
      }
    ),
    tool(
      picture((args: { app: string; window: number; key: string; modifiers?: string[] }, target) => {
        if (systemChord(args.key, args.modifiers)) {
          throw new Error('That shortcut acts on the whole computer, so it is not allowed.');
        }

        return act(target, args, {
          name: 'press_key',
          args: { key: args.key, ...(args.modifiers?.length ? { modifiers: args.modifiers } : {}), ...background },
          doing: `Pressing ${[...(args.modifiers ?? []), args.key].join('+')}`
        });
      }),
      {
        name: 'computer_key',
        responseFormat: 'content_and_artifact',
        description: 'Press a key, with modifiers for a shortcut: return, tab, escape, a letter.',
        schema: z.object({ ...target, key: z.string(), modifiers })
      }
    ),
    tool(
      picture((args: { app: string; window: number; element: string; value: string }, target) =>
        act(target, args, { name: 'set_value', args: { ...at(target, args), value: args.value }, doing: 'Filling in a field' })
      ),
      {
        name: 'computer_set_value',
        responseFormat: 'content_and_artifact',
        description:
          'Replace everything in a field in one step, line breaks included, without pressing a key. The best way to fill in a field or replace its text; type instead to add to what is there or to keep its formatting.',
        schema: z.object({ ...target, element: z.string(), value: z.string() })
      }
    )
  ];
}

/** The tools that do more than one thing at a time: a list of steps, and a command from the menu bar. */
function planTools({ picture, act, acting }: ComputerSession) {
  const runSteps = createRunSteps(acting);

  return [
    tool(picture(runSteps), {
      name: 'computer_do',
      responseFormat: 'content_and_artifact',
      description:
        'Do several steps in one window, in order, and get the window back at the end. It stops at the first step that fails, or when a dialog or another window opens. Name a target by element id, or by label (with role if needed) for one that is not there yet; a click may take x and y instead. To write several lines in a field, use set_value. For alike elements in a list, near names text in the same row. Use expect to wait for text to appear. Use read to get what an element or text holds: you are told each value, and later steps can use it. Use repeat to do the same steps for many rows of values, instead of many calls. Do not include sending, buying or deleting: ask the user, then do that step on its own. An Enter key, or a line break in typed text, needs isHarmless: true on its step, such as for running a search or starting a new line in a note. Never set it for an Enter that may send, pay or delete, and leave it off when unsure.',
      schema: z.object({ ...target, steps: z.array(stepSchema).min(1).max(MAX_STEPS) })
    }),
    tool(
      picture((args: { app: string; window: number; path: string[] }, threadId) => {
        if (blockedMenu(args.path)) {
          throw new Error('That menu command acts beyond this app, so it is not allowed.');
        }

        return act(threadId, args, { name: 'invoke_menu', args: { path: args.path, ...background }, doing: `Choosing ${args.path.join(' > ')}` });
      }),
      {
        name: 'computer_menu',
        responseFormat: 'content_and_artifact',
        description:
          'Choose a command from the app’s menu bar by its exact titles, for example ["File", "Export…"]. If a title is wrong, you are told the ones that are there.',
        schema: z.object({ ...target, path: z.array(z.string().min(1)).min(2).max(5) })
      }
    )
  ];
}

export function computerTools(deps: ComputerDeps) {
  const session = createSession({ ...deps, driver: timedDriver(deps.driver) });

  return [...lookTools(session), ...pointerTools(session), ...keyboardTools(session), ...planTools(session)];
}
