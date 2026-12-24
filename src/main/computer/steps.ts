/**
 * `computer_do`: several steps in one window from one model call. The window is read after each step, so later steps find their
 * targets by role and label, and it stops as soon as something is not as expected.
 */
import { z } from 'zod';
import { isConsequential } from '../../shared/consequential';
import { errorMessage } from '../../shared/errors';
import { isEnter } from '../browser/input';
import { systemChord } from './guard';
import type { DriverResult } from './driver';
import { actionText, type Item, type Part } from './results';
import { newWindows, type Acting, type Target } from './session';
import { timeWhole } from './timing';
import { EARLY_SETTLE_DELAYS_MS, readSettled, SETTLE_DELAYS_MS, viewAfter, type Recorded, type Shown, type WindowRead } from './window-state';

export const MAX_STEPS = 25;

/** How long to wait between reads for expected text. */
const EXPECT_DELAYS_MS = [60, 90, 200, 350, 700, 1000];

export const stepSchema = z.object({
  action: z.enum(['click', 'type', 'key', 'set_value', 'scroll', 'expect']),
  element: z.string().optional().describe('Element token from the latest view of this window.'),
  role: z.string().optional().describe('Role as the view shows it, for example Button.'),
  label: z.string().optional().describe('The element’s label, instead of a token.'),
  x: z.number().optional().describe('For click, with y, instead of an element: X in pixels of the latest screenshot.'),
  y: z.number().optional(),
  text: z.string().optional().describe('For type: what to type. For expect: text that must appear.'),
  value: z.string().optional().describe('For set_value: all the field should hold. Line breaks are fine.'),
  key: z.string().optional(),
  modifiers: z.array(z.enum(['cmd', 'shift', 'option', 'ctrl', 'fn'])).optional(),
  direction: z.enum(['up', 'down', 'left', 'right']).optional(),
  isHarmless: z.boolean().optional().describe('For an Enter key, or typed text with a line break: true when it cannot send, pay or delete.')
});

export type PlanStep = z.infer<typeof stepSchema>;

const DOING: Record<PlanStep['action'], string> = {
  click: 'Clicking',
  type: 'Typing',
  key: 'Pressing a key',
  set_value: 'Filling in a field',
  scroll: 'Scrolling',
  expect: 'Waiting'
};

/** Whether a step names its target, instead of going to whatever has the focus. */
const isAimed = (step: PlanStep) => !!(step.element || step.label || step.role);

const isPoint = (step: PlanStep) => step.x !== undefined && step.y !== undefined;

/** Refuses an Enter that may send, pay or delete: a window does not say what Enter will do there, so the model must have marked it harmless. */
function checkEnter(step: PlanStep): void {
  const isEnterKey = step.action === 'key' && isEnter(step.key!);
  const hasLineBreak = step.action === 'type' && /[\r\n]/.test(step.text!);
  if ((isEnterKey || hasLineBreak) && !step.isHarmless) {
    const alone = isEnterKey ? 'computer_key' : 'computer_type';
    throw new Error(
      `Enter may send, pay or delete, so none of the steps was done. To put several lines in a field, use set_value, which presses no key. If this Enter cannot do harm, mark the step isHarmless. If it might, ask the user, then use ${alone} on it alone.`
    );
  }
}

/** Throws for a plan that could not or should not run, before any of it does. */
function checkSteps(steps: PlanStep[]): void {
  steps.forEach((step, i) => {
    const isTargeted = isAimed(step);
    const needs: Record<PlanStep['action'], boolean> = {
      click: isTargeted || isPoint(step),
      type: step.text !== undefined,
      key: !!step.key,
      set_value: isTargeted && step.value !== undefined,
      scroll: !!step.direction,
      expect: !!step.text
    };
    if (!needs[step.action]) {
      throw new Error(`Step ${i + 1} (${step.action}) is missing what it needs.`);
    }

    if (step.action !== 'click' && (step.x !== undefined || step.y !== undefined)) {
      throw new Error(`Step ${i + 1} (${step.action}) cannot take x and y; only click does.`);
    }

    checkEnter(step);
    if (step.action === 'key' && systemChord(step.key!, step.modifiers)) {
      throw new Error('That shortcut acts on the whole computer, so it is not allowed.');
    }
  });
}

/** The names an element goes by: what is quoted or bracketed in its words, or the words themselves. */
function namesOf({ words }: Item): string[] {
  const named = [...words.matchAll(/"([^"]*)"|\(([^()]*)\)/g)].map((found) => found[1] ?? found[2]);

  return (named.length ? named : [words]).map((name) => name.trim().toLowerCase());
}

const sameRole = (item: Item, role: string) => item.role.toLowerCase() === role.toLowerCase().replace(/^ax/, '');

function findByLabel(items: Item[], { role, label }: PlanStep): Item {
  const ofRole = role ? items.filter((item) => sameRole(item, role)) : items;
  const wanted = label?.trim().toLowerCase();
  const exact = wanted ? ofRole.filter((item) => namesOf(item).includes(wanted)) : ofRole;
  const found = exact.length || !wanted ? exact : ofRole.filter((item) => item.words.toLowerCase().includes(wanted));
  if (found.length !== 1) {
    const what = `${role ?? 'element'} "${label ?? ''}"`;
    throw new Error(found.length ? `${found.length} elements match ${what}; name one by its token.` : `No ${what} in the window.`);
  }

  return found[0];
}

/**
 * The element a token stood for, in a later read, which gives every element a new token: the same role and words in the same
 * order. A field’s words change as it is filled in, so for anything but a click its place among its role will do.
 */
function findAgain(token: string, before: Item[], now: Item[], isClick: boolean): Item {
  const old = before.find((item) => item.token === token);
  if (!old) {
    throw new Error(`Element ${token} is not from the latest view of this window.`);
  }

  const alike = (item: Item) => item.role === old.role && item.words === old.words;
  const same = now.filter(alike)[before.filter(alike).indexOf(old)];
  const ofRole = (items: Item[]) => items.filter((item) => item.role === old.role);
  const placed = !isClick && ofRole(now).length === ofRole(before).length ? ofRole(now)[ofRole(before).indexOf(old)] : undefined;
  const found = same ?? placed;
  if (!found) {
    throw new Error(`The element for ${token} changed or went away.`);
  }

  return found;
}

/** Elements that only hold others, so the one a point is meant for is inside them. */
const CONTAINERS = new Set(['Window', 'Group', 'ScrollArea', 'SplitGroup', 'LayoutArea', 'Toolbar', 'TabGroup', 'WebArea']);
const TEXT_FIELDS = new Set(['TextField', 'TextArea', 'SearchField', 'ComboBox']);
/** What does the same wherever in it the click lands. */
const CONTROLS = new Set([...TEXT_FIELDS, 'Button', 'CheckBox', 'RadioButton', 'PopUpButton', 'MenuButton', 'DisclosureTriangle', 'Link']);

/**
 * The element under a point of the latest screenshot. A plan clicks that instead of the point, so it is checked like any other
 * and found again if the window changes. Throws when it is not certain what the click would hit.
 */
function elementAt({ x, y }: { x: number; y: number }, view: Shown | undefined): Item {
  const refuse = (why: string) => new Error(`${why} at ${x}, ${y}, so none of the steps was done. Use computer_click for that point on its own.`);
  if (!view?.scale) {
    throw refuse('No screenshot says what is');
  }

  // A sheet lies over controls that are still listed, and the list does not say which is on top.
  if (view.sheets) {
    throw refuse('A dialog is open, so it is not certain what is');
  }

  const point = { x: x / view.scale, y: y / view.scale };
  const area = (item: Item) => view.boxes.get(item.token)!.w * view.boxes.get(item.token)!.h;
  const hit = view.items
    .filter((item) => {
      const box = view.boxes.get(item.token);

      return !!box && !CONTAINERS.has(item.role) && point.x >= box.x && point.x <= box.x + box.w && point.y >= box.y && point.y <= box.y + box.h;
    })
    .sort((first, second) => area(first) - area(second))[0];
  if (!hit || !CONTROLS.has(hit.role)) {
    throw refuse('There is no known control');
  }

  if (!hit.words && !TEXT_FIELDS.has(hit.role)) {
    throw refuse(`There is a ${hit.role} with no name`);
  }

  return hit;
}

interface Plan {
  acting: Acting;
  threadId: string;
  target: Target;
  read: WindowRead;
  /** What the model was shown before the plan began. */
  before: Item[];
  /** The window has been read since, so the model's tokens no longer stand. */
  isReread: boolean;
  last: Recorded | undefined;
  /** `last` was read once the window had its full time to settle, and nothing was done since. */
  isSettled: boolean;
  /** How many dialog sheets the window showed at the last read. */
  sheets: number;
}

const itemsOf = ({ read }: Plan) => read.shown.get(read.key)?.items ?? [];

/** The element a step acts on, or none for one that goes to whatever has the focus. */
function targetOf(plan: Plan, step: PlanStep): Item | undefined {
  if (step.element) {
    const isClick = step.action === 'click';

    return plan.isReread ? findAgain(step.element, plan.before, itemsOf(plan), isClick) : findAgain(step.element, plan.before, plan.before, isClick);
  }

  return step.label || step.role ? findByLabel(itemsOf(plan), step) : undefined;
}

/** The driver call for a step. */
function callFor(step: PlanStep, item: Item | undefined): { name: string; args: Record<string, unknown> } {
  const aimed = item ? { element_token: item.token } : {};
  const calls: Record<Exclude<PlanStep['action'], 'expect'>, { name: string; args: Record<string, unknown> }> = {
    click: { name: 'click', args: aimed },
    type: { name: 'type_text', args: { ...aimed, text: step.text } },
    key: { name: 'press_key', args: { key: step.key, ...(step.modifiers?.length ? { modifiers: step.modifiers } : {}) } },
    set_value: { name: 'set_value', args: { ...aimed, value: step.value } },
    scroll: { name: 'scroll', args: { ...aimed, direction: step.direction } }
  };
  const call = calls[step.action as Exclude<PlanStep['action'], 'expect'>];

  return { name: call.name, args: { ...call.args, ...(step.action === 'set_value' ? {} : { delivery_mode: 'background' }) } };
}

const delaysOf = ({ deps }: Acting) => deps.settleDelays ?? SETTLE_DELAYS_MS;

const outlineOf = ({ read }: Plan) => read.shown.get(read.key)?.outline;

const isShowing = ({ last }: Plan, text: string) => !!last?.text.toLowerCase().includes(text.toLowerCase());

/** Gives the window its full time to settle. */
async function settle(plan: Plan): Promise<void> {
  const { acting, threadId, read } = plan;
  plan.last = await readSettled(read, { delays: delaysOf(acting), signal: acting.signalled.get(threadId) });
  plan.isReread = true;
  plan.isSettled = true;
}

/**
 * Waits for a step to take hold, only as long as the next one needs. A step with a named target may start as soon as a change has
 * shown and held still: if its target is not there yet, it waits for the rest. One that goes to whatever has the focus, and the
 * end of the plan, get the full time, since a dialog that is still opening would take the keys.
 */
async function settleFor(plan: Plan, next: PlanStep | undefined): Promise<void> {
  // An earlier view may be from before the model's turn, so only one read during this plan says what the step changed.
  if (!plan.isReread || !next || !isAimed(next)) {
    return settle(plan);
  }

  const { acting, threadId, read } = plan;
  const delays = acting.deps.settleDelays ?? EARLY_SETTLE_DELAYS_MS;
  plan.last = await readSettled(read, { delays, signal: acting.signalled.get(threadId), before: outlineOf(plan) });
}

/** Throws when a dialog or another window is there that was not when the plan began. */
async function checkNothingOpened({ acting, target, read, sheets }: Plan): Promise<void> {
  if ((read.shown.get(read.key)?.sheets ?? 0) > sheets) {
    throw new Error('A dialog opened.');
  }

  if (await newWindows(acting.deps, target.window.pid, target.windows)) {
    throw new Error('The app opened another window.');
  }
}

/** Reads until the expected text shows. */
async function expectText(plan: Plan, text: string, next: PlanStep | undefined): Promise<void> {
  const delays = plan.acting.deps.settleDelays ?? EXPECT_DELAYS_MS;
  plan.isSettled = false;
  for (const delay of delays) {
    plan.last = await readSettled(plan.read, { delays: [delay], signal: plan.acting.signalled.get(plan.threadId) });
    plan.isReread = true;
    if (isShowing(plan, text)) {
      break;
    }
  }

  const hasAppeared = isShowing(plan, text);
  if (hasAppeared && next && next.action !== 'expect' && !isAimed(next)) {
    await settle(plan);
  }

  await checkNothingOpened(plan);
  if (!hasAppeared) {
    throw new Error(`"${text}" did not appear.`);
  }
}

/** The element a step acts on. When it is not there and the window was not given its full time, it is given that first. */
async function findTarget(plan: Plan, step: PlanStep): Promise<Item | undefined> {
  try {
    return targetOf(plan, step);
  } catch (e) {
    if (!plan.isReread || plan.isSettled) {
      throw e;
    }
  }

  await settle(plan);
  await checkNothingOpened(plan);

  return targetOf(plan, step);
}

/** Refuses a click that may send, pay or delete. */
function checkConsequential(step: PlanStep, item: Item | undefined): void {
  if (step.action === 'click' && isConsequential(`${item?.words} ${step.label ?? ''}`)) {
    throw new Error('This control may send, pay or delete. Ask the user, then use computer_click on it alone.');
  }
}

/** Shows what a step is about to do, unless it should not be done as part of a plan. */
async function announce(plan: Plan, step: PlanStep, { item, progress }: { item: Item | undefined; progress: string }): Promise<void> {
  const { acting, threadId, target, read } = plan;
  checkConsequential(step, item);
  const offset = item ? read.shown.get(read.key)?.centres.get(item.token) : undefined;
  const text = `${progress}: ${DOING[step.action]} in ${target.appName}`;
  await acting.show(acting.stepFor(threadId, target, { text, offset, isClick: step.action === 'click' }));
  if (acting.signalled.get(threadId)?.aborted) {
    throw new Error('Stopped by the user.');
  }
}

/** Reads the window after a step, and throws when what happened means the rest of the plan should not run. */
async function checkOutcome(plan: Plan, result: DriverResult, next: PlanStep | undefined): Promise<void> {
  if (result.isError || result.effect === 4) {
    throw new Error(actionText(result));
  }

  // The next step waits for text that is not there yet, and then makes these checks itself.
  if (next?.action === 'expect' && plan.isReread && !isShowing(plan, next.text!)) {
    return;
  }

  const previous = plan.last?.text;
  await settleFor(plan, next);
  // The driver can be wrong that nothing happened, so the window has the last word.
  if (result.effect === 3 && previous !== undefined && previous === plan.last?.text) {
    throw new Error(actionText(result));
  }

  await checkNothingOpened(plan);
}

/** Does one step, or throws saying why the plan cannot go on. */
async function runStep(plan: Plan, step: PlanStep, { next, progress }: { next: PlanStep | undefined; progress: string }): Promise<void> {
  if (step.action === 'expect') {
    return expectText(plan, step.text!, next);
  }

  const item = await findTarget(plan, step);
  await announce(plan, step, { item, progress });
  const { name, args } = callFor(step, item);
  plan.isSettled = false;
  await checkOutcome(plan, await plan.acting.deps.driver.call(name, { ...plan.target.ids, ...args }), next);
}

/** How it went, then the window as it is now. */
async function report(plan: Plan, outcome: string): Promise<Part[]> {
  const { acting, threadId, target, read } = plan;
  const parts: Part[] = [{ type: 'text', text: outcome }];
  try {
    const signal = acting.signalled.get(threadId);
    parts.push(...(await viewAfter(read, { delays: delaysOf(acting), signal, needsScreenshot: false, settled: plan.isSettled ? plan.last : undefined })));
    const opened = await newWindows(acting.deps, target.window.pid, target.windows);
    if (opened) {
      parts.push({ type: 'text', text: opened });
    }
  } catch (e) {
    console.warn('[computer] Could not read the window after the steps:', errorMessage(e));
    parts.push({ type: 'text', text: 'The window could not be read afterwards; it may have closed. Call computer_list.' });
  }

  return parts;
}

export function createRunSteps(acting: Acting) {
  return async (args: { app: string; window: number; steps: PlanStep[] }, threadId: string): Promise<Part[]> => {
    checkSteps(args.steps);
    const target = await acting.aim(threadId, args);
    const read = { driver: acting.deps.driver, shown: acting.shown, key: `${threadId}\0${args.window}`, window: target.window };
    const before = acting.shown.get(read.key)?.items ?? [];
    const sheets = acting.shown.get(read.key)?.sheets ?? 0;
    const steps = args.steps.map((step) =>
      isPoint(step) && !isAimed(step) ? { ...step, element: elementAt({ x: step.x!, y: step.y! }, acting.shown.get(read.key)).token } : step
    );
    const plan: Plan = { acting, threadId, target, read, before, isReread: false, last: undefined, isSettled: false, sheets };
    for (const [i, step] of steps.entries()) {
      try {
        if (acting.signalled.get(threadId)?.aborted) {
          throw new Error('Stopped by the user.');
        }

        const progress = `Step ${i + 1} of ${args.steps.length}`;
        await timeWhole(step.action, () => runStep(plan, step, { next: steps[i + 1], progress }));
      } catch (e) {
        return report(plan, `Stopped at step ${i + 1} of ${args.steps.length} (${step.action}): ${errorMessage(e)} Steps before it were done.`);
      }
    }

    return report(plan, `Did all ${args.steps.length} steps. Check the window below for the result.`);
  };
}
