/**
 * The agent's computer tools. Every one that touches an app names it by bundle id (which the approval card shows and the grant
 * is recorded under) and one of its windows, checked again here just before acting. Delivery is always in the background.
 */
import { tool } from '@langchain/core/tools';
import { accessTool } from './access-tool';
import { blockedMenu, systemChord } from './guard';
import { createRunSteps } from './steps';
import { createObservers } from './observe';
import { timedDriver } from './timing';
import { createSession, type ComputerDeps, type ComputerSession } from './session';
import { COMPUTER_TOOL_DEFS } from './tool-defs';

export type { ComputerDeps } from './session';
export { MAX_IMAGE } from './window-state';

const background = { delivery_mode: 'background' };

/** The tools that ask for access, list, open and look. */
function lookTools(session: ComputerSession) {
  const { guarded, picture } = session;
  const observers = createObservers(session);
  const { list, open, look, zoom } = observers;

  return [
    accessTool(session, observers),
    tool(guarded(list), COMPUTER_TOOL_DEFS.computer_list),
    tool(guarded(open), COMPUTER_TOOL_DEFS.computer_open_app),
    tool(picture(look), COMPUTER_TOOL_DEFS.computer_look),
    tool(picture(zoom), COMPUTER_TOOL_DEFS.computer_zoom)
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
      COMPUTER_TOOL_DEFS.computer_click
    ),
    tool(
      picture((args: { app: string; window: number; from_x: number; from_y: number; to_x: number; to_y: number }, target) =>
        act(target, args, {
          name: 'drag',
          args: { from_x: args.from_x, from_y: args.from_y, to_x: args.to_x, to_y: args.to_y, ...background },
          doing: 'Dragging'
        })
      ),
      COMPUTER_TOOL_DEFS.computer_drag
    ),
    tool(
      picture((args: { app: string; window: number; element?: string; x?: number; y?: number; direction: string; amount?: number }, target) =>
        act(target, args, {
          name: 'scroll',
          args: { ...at(target, args, false), direction: args.direction, ...(args.amount ? { amount: args.amount } : {}), ...background },
          doing: 'Scrolling'
        })
      ),
      COMPUTER_TOOL_DEFS.computer_scroll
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
      COMPUTER_TOOL_DEFS.computer_type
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
      COMPUTER_TOOL_DEFS.computer_key
    ),
    tool(
      picture((args: { app: string; window: number; element: string; value: string }, target) =>
        act(target, args, { name: 'set_value', args: { ...at(target, args), value: args.value }, doing: 'Filling in a field' })
      ),
      COMPUTER_TOOL_DEFS.computer_set_value
    )
  ];
}

/** The tools that do more than one thing at a time: a list of steps, and a command from the menu bar. */
function planTools({ picture, act, acting }: ComputerSession) {
  const runSteps = createRunSteps(acting);

  return [
    tool(picture(runSteps), COMPUTER_TOOL_DEFS.computer_do),
    tool(
      picture((args: { app: string; window: number; path: string[] }, threadId) => {
        if (blockedMenu(args.path)) {
          throw new Error('That menu command acts beyond this app, so it is not allowed.');
        }

        return act(threadId, args, { name: 'invoke_menu', args: { path: args.path, ...background }, doing: `Choosing ${args.path.join(' > ')}` });
      }),
      COMPUTER_TOOL_DEFS.computer_menu
    )
  ];
}

export function computerTools(deps: ComputerDeps) {
  const session = createSession({ ...deps, driver: timedDriver(deps.driver) });

  return [...lookTools(session), ...pointerTools(session), ...keyboardTools(session), ...planTools(session)];
}
