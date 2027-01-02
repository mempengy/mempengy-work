/**
 * Single source of truth for all Computer Use tool definitions (names, descriptions, responseFormat, and Zod schemas).
 * Pure data + Zod only (no Electron, Cua Driver, or overlay imports) so both Desktop and headless containers share it.
 */
import { z } from 'zod';
import { REQUEST_ACCESS } from '@mempengy/shared/features/computer/common/rules';
import { MAX_STEPS, stepSchema } from './plan-steps';

const app = z.string().describe('Bundle id of the app, as computer_list shows it, for example com.apple.calculator.');
const window = z.number().int().describe('Window id from computer_list.');
const target = { app, window };
const element = z.string().optional().describe('Element id as last shown for this window, like e12. Preferred over x and y.');
const xSchema = z.number().optional().describe('X in pixels of the latest screenshot of this window.');
const ySchema = z.number().optional().describe('Y in pixels of the latest screenshot of this window.');
const modifiers = z.array(z.enum(['cmd', 'shift', 'option', 'ctrl', 'fn'])).optional();

export interface ComputerToolDef<Schema extends z.ZodTypeAny = z.ZodTypeAny> {
  readonly name: string;
  readonly description: string;
  readonly schema: Schema;
  readonly responseFormat?: 'content_and_artifact';
}

export const COMPUTER_TOOL_DEFS = {
  computer_request_access: {
    name: REQUEST_ACCESS,
    responseFormat: 'content_and_artifact' as const,
    description:
      'Ask the user to let you see and control other apps on this computer, for work no file, command, connector or browser tool can do. Call it before any other computer_ tool, and again before using a high-risk app (a terminal, code editor, browser, password manager, System Settings or another AI agent); it answers at once when access is already allowed, and shows the windows of the apps you name. Never reach apps with osascript, open or screencapture instead.',
    schema: z.object({
      reason: z.string().max(200).describe('One plain sentence, shown to the user: what you need the computer for.'),
      apps: z.array(z.string().max(60)).max(6).describe('Names of the apps you expect to use, for example ["Calculator", "Notes"].'),
      high_risk_apps: z.array(z.string().max(100)).max(6).optional().describe('Bundle ids of the high-risk apps you need, for example ["com.google.Chrome"].')
    })
  },
  computer_list: {
    name: 'computer_list',
    description: 'List all running apps and their windows, when computer_request_access did not show the one you need.',
    schema: z.object({})
  },
  computer_open_app: {
    name: 'computer_open_app',
    description: 'Start an app in the background, by bundle id.',
    schema: z.object({ app })
  },
  computer_look: {
    name: 'computer_look',
    responseFormat: 'content_and_artifact' as const,
    description:
      'All elements of one window with their ids. A screenshot comes too the first time, when the elements say little, or with screenshot: true, which you need to act by x and y or to see layout, colour or pictures. query keeps only the lines with those words.',
    schema: z.object({ ...target, screenshot: z.boolean().optional(), query: z.string().optional().describe('Words to look for, separated by |.') })
  },
  computer_zoom: {
    name: 'computer_zoom',
    responseFormat: 'content_and_artifact' as const,
    description: 'A part of a window at full resolution, to read small text. Corners are in screenshot pixels.',
    schema: z.object({ ...target, x1: z.number(), y1: z.number(), x2: z.number(), y2: z.number() })
  },
  computer_click: {
    name: 'computer_click',
    responseFormat: 'content_and_artifact' as const,
    description: 'Click an element or a point in a window.',
    schema: z.object({
      ...target,
      element,
      x: xSchema,
      y: ySchema,
      button: z.enum(['left', 'right', 'middle']).optional(),
      count: z.number().int().min(1).max(3).optional()
    })
  },
  computer_drag: {
    name: 'computer_drag',
    responseFormat: 'content_and_artifact' as const,
    description: 'Drag from one point to another, in screenshot pixels.',
    schema: z.object({ ...target, from_x: z.number(), from_y: z.number(), to_x: z.number(), to_y: z.number() })
  },
  computer_scroll: {
    name: 'computer_scroll',
    responseFormat: 'content_and_artifact' as const,
    description: 'Scroll a window.',
    schema: z.object({
      ...target,
      element,
      x: xSchema,
      y: ySchema,
      direction: z.enum(['up', 'down', 'left', 'right']),
      amount: z.number().int().min(1).max(50).optional()
    })
  },
  computer_type: {
    name: 'computer_type',
    responseFormat: 'content_and_artifact' as const,
    description: 'Type text into a field (an element or point), or into whatever has the window’s focus.',
    schema: z.object({ ...target, element, x: xSchema, y: ySchema, text: z.string() })
  },
  computer_key: {
    name: 'computer_key',
    responseFormat: 'content_and_artifact' as const,
    description: 'Press a key, with modifiers for a shortcut: return, tab, escape, a letter.',
    schema: z.object({ ...target, key: z.string(), modifiers })
  },
  computer_set_value: {
    name: 'computer_set_value',
    responseFormat: 'content_and_artifact' as const,
    description:
      'Replace everything in a field in one step, line breaks included, without pressing a key. The best way to fill in a field or replace its text; type instead to add to what is there or to keep its formatting.',
    schema: z.object({ ...target, element: z.string(), value: z.string() })
  },
  computer_do: {
    name: 'computer_do',
    responseFormat: 'content_and_artifact' as const,
    description:
      'Do several steps in one window, in order, and get the window back at the end. It stops at the first step that fails, or when a dialog or another window opens. Name a target by element id, or by label (with role if needed) for one that is not there yet; a click may take x and y instead. To write several lines in a field, use set_value. For alike elements in a list, near names text in the same row. Use expect to wait for text to appear. Use read to get what an element or text holds: you are told each value, and later steps can use it. Use repeat to do the same steps for many rows of values, instead of many calls. Do not include sending, buying or deleting: ask the user, then do that step on its own. An Enter key, or a line break in typed text, needs isHarmless: true on its step, such as for running a search or starting a new line in a note. Never set it for an Enter that may send, pay or delete, and leave it off when unsure.',
    schema: z.object({ ...target, steps: z.array(stepSchema).min(1).max(MAX_STEPS) })
  },
  computer_menu: {
    name: 'computer_menu',
    responseFormat: 'content_and_artifact' as const,
    description:
      'Choose a command from the app’s menu bar by its exact titles, for example ["File", "Export…"]. If a title is wrong, you are told the ones that are there.',
    schema: z.object({ ...target, path: z.array(z.string().min(1)).min(2).max(5) })
  }
} as const satisfies Record<string, ComputerToolDef>;

export const COMPUTER_TOOL_LIST: readonly ComputerToolDef[] = Object.values(COMPUTER_TOOL_DEFS);
