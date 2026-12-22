/**
 * The agent's computer tools. Every one that touches an app names it by bundle id (which the approval card shows and the grant
 * is recorded under) and one of its windows, checked again here just before acting. Delivery is always in the background.
 */
import { tool } from '@langchain/core/tools';
import { z } from 'zod';
import { systemChord } from './guard';
import { createObservers } from './observe';
import { createSession, type ComputerDeps, type ComputerSession } from './session';

export type { ComputerDeps } from './session';
export { MAX_IMAGE } from './observe';

const app = z.string().describe('Bundle id of the app, as computer_list shows it, for example com.apple.calculator.');
const window = z.number().int().describe('Window id from computer_list.');
const target = { app, window };
const element = z.string().optional().describe('Element token from the latest computer_look of this window, like s00000001:4. Preferred over x and y.');
const xSchema = z.number().optional().describe('X in pixels of the latest screenshot of this window.');
const ySchema = z.number().optional().describe('Y in pixels of the latest screenshot of this window.');
const modifiers = z.array(z.enum(['cmd', 'shift', 'option', 'ctrl', 'fn'])).optional();

const background = { delivery_mode: 'background' };

/** The tools that list, open and look. */
function lookTools(session: ComputerSession) {
  const { guarded, picture } = session;
  const { list, open, look, zoom } = createObservers(session);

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
    })
  ];
}

/** The tools that work the mouse. */
function pointerTools({ guarded, at, act }: ComputerSession) {
  return [
    tool(
      guarded((args: { app: string; window: number; element?: string; x?: number; y?: number; button?: string; count?: number }, target) =>
        act(target, args, {
          name: 'click',
          args: { ...at(target, args), ...(args.button ? { button: args.button } : {}), ...(args.count ? { count: args.count } : {}), ...background },
          doing: 'Clicking'
        })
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
        act(target, args, {
          name: 'drag',
          args: { from_x: args.from_x, from_y: args.from_y, to_x: args.to_x, to_y: args.to_y, ...background },
          doing: 'Dragging'
        })
      ),
      {
        name: 'computer_drag',
        description: 'Drag from one point to another, in screenshot pixels.',
        schema: z.object({ ...target, from_x: z.number(), from_y: z.number(), to_x: z.number(), to_y: z.number() })
      }
    ),
    tool(
      guarded((args: { app: string; window: number; element?: string; x?: number; y?: number; direction: string; amount?: number }, target) =>
        act(target, args, {
          name: 'scroll',
          args: { ...at(target, args, false), direction: args.direction, ...(args.amount ? { amount: args.amount } : {}), ...background },
          doing: 'Scrolling'
        })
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
    )
  ];
}

/** The tools that work the keyboard and fill in fields. */
function keyboardTools({ guarded, at, act }: ComputerSession) {
  return [
    tool(
      guarded((args: { app: string; window: number; element?: string; x?: number; y?: number; text: string }, target) =>
        act(target, args, { name: 'type_text', args: { ...at(target, args, false), text: args.text, ...background }, doing: 'Typing' })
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

        return act(target, args, {
          name: 'press_key',
          args: { key: args.key, ...(args.modifiers?.length ? { modifiers: args.modifiers } : {}), ...background },
          doing: `Pressing ${[...(args.modifiers ?? []), args.key].join('+')}`
        });
      }),
      {
        name: 'computer_key',
        description: 'Press a key, with modifiers for a shortcut: return, tab, escape, a letter.',
        schema: z.object({ ...target, key: z.string(), modifiers })
      }
    ),
    tool(
      guarded((args: { app: string; window: number; element: string; value: string }, target) =>
        act(target, args, { name: 'set_value', args: { ...at(target, args), value: args.value }, doing: 'Filling in a field' })
      ),
      {
        name: 'computer_set_value',
        description: 'Replace the value of a field. Use it where typing is refused.',
        schema: z.object({ ...target, element: z.string(), value: z.string() })
      }
    )
  ];
}

export function computerTools(deps: ComputerDeps) {
  const session = createSession(deps);

  return [...lookTools(session), ...pointerTools(session), ...keyboardTools(session)];
}
