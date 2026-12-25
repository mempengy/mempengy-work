/**
 * `computer_do`: several steps in one window from one model call. The window is read after each step, so later steps find their
 * targets by role and label, and it stops as soon as something is not as expected.
 */
import { isConsequential } from '../../../src/shared/consequential';
import { errorMessage } from '../../../src/shared/errors';
import { fillIn, isAimed, isPoint, planned, type PlacedStep, type PlanStep, type SingleStep } from './plan-steps';
import { contentOf, elementAt, targetOf, TEXT_FIELDS } from './plan-targets';
import { isAgreeingToRisk } from './risky-dialog';
import { actionText, untrusted, type Item, type Node, type Part } from './results';
import { centreOf, newWindows, type Acting, type Target } from './session';
import { timeWhole } from './timing';
import type { Shown } from './views';
import { EARLY_SETTLE_DELAYS_MS, readSettled, SETTLE_DELAYS_MS, viewAfter, type Recorded, type WindowRead } from './window-state';

/** How long to wait between reads for expected text. */
const EXPECT_DELAYS_MS = [60, 90, 200, 350, 700, 1000];

/** How much of what is read is passed on, of each value. */
const MAX_VALUE = 2000;

const DOING: Record<SingleStep['action'], string> = {
  click: 'Clicking',
  type: 'Typing',
  key: 'Pressing a key',
  set_value: 'Filling in a field',
  scroll: 'Scrolling',
  expect: 'Waiting',
  read: 'Reading'
};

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
  /** What the plan's read steps found, by name. */
  values: Map<string, string>;
  /** The same for the model, one for each read. */
  found: string[];
}

const viewOf = ({ read }: Plan) => read.shown.get(read.key);

type ActingStep = Exclude<SingleStep['action'], 'expect' | 'read'>;

/** The driver call for a step. */
function callFor(step: SingleStep, item: Item | undefined): { name: string; args: Record<string, unknown> } {
  const aimed = item ? { element_token: item.token } : {};
  const calls: Record<ActingStep, { name: string; args: Record<string, unknown> }> = {
    click: { name: 'click', args: aimed },
    type: { name: 'type_text', args: { ...aimed, text: step.text } },
    key: { name: 'press_key', args: { key: step.key, ...(step.modifiers?.length ? { modifiers: step.modifiers } : {}) } },
    set_value: { name: 'set_value', args: { ...aimed, value: step.value } },
    scroll: { name: 'scroll', args: { ...aimed, direction: step.direction } }
  };
  const call = calls[step.action as ActingStep];

  return { name: call.name, args: { ...call.args, ...(step.action === 'set_value' ? {} : { delivery_mode: 'background' }) } };
}

const delaysOf = ({ deps }: Acting) => deps.settleDelays ?? SETTLE_DELAYS_MS;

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
 * end of the plan, get the full time, since a dialog that is still opening would take the keys. So does one that reads, or it
 * might read a value on its way to another.
 */
const needsFullTime = (next: SingleStep | undefined) => !next || !isAimed(next) || next.action === 'read';

async function settleFor(plan: Plan, next: SingleStep | undefined): Promise<void> {
  // An earlier view may be from before the model's turn, so only one read during this plan says what the step changed.
  if (!plan.isReread || needsFullTime(next)) {
    return settle(plan);
  }

  const { acting, threadId, read } = plan;
  const delays = acting.deps.settleDelays ?? EARLY_SETTLE_DELAYS_MS;
  plan.last = await readSettled(read, { delays, signal: acting.signalled.get(threadId), before: viewOf(plan) });
}

/** Throws when a dialog or another window is there that was not when the plan began. */
async function checkNothingOpened(plan: Plan): Promise<void> {
  const { acting, target, sheets } = plan;
  if ((viewOf(plan)?.sheets ?? 0) > sheets) {
    throw new Error('A dialog opened.');
  }

  if (await newWindows(acting.deps, target.window.pid, target.windows)) {
    throw new Error('The app opened another window.');
  }
}

/** Reads until the expected text shows. */
async function expectText(plan: Plan, text: string, next: SingleStep | undefined): Promise<void> {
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
  if (hasAppeared && next && next.action !== 'expect' && needsFullTime(next)) {
    await settle(plan);
  }

  await checkNothingOpened(plan);
  if (!hasAppeared) {
    throw new Error(`"${text}" did not appear.`);
  }
}

/** What a step is aimed at. When it is not there and the window was not given its full time, it is given that first. */
async function findTarget(plan: Plan, step: SingleStep): Promise<Node | undefined> {
  try {
    return targetOf(step, viewOf(plan), plan.before);
  } catch (e) {
    if (!plan.isReread || plan.isSettled) {
      throw e;
    }
  }

  await settle(plan);
  await checkNothingOpened(plan);

  return targetOf(step, viewOf(plan), plan.before);
}

/** Keeps what an element or text holds, for later steps and for the model. */
async function readValue(plan: Plan, { step, round }: PlacedStep): Promise<void> {
  // What the model was shown may be from before its turn.
  if (!plan.isReread) {
    plan.last = await readSettled(plan.read, { delays: [0], signal: plan.acting.signalled.get(plan.threadId) });
    plan.isReread = true;
  }

  const node = await findTarget(plan, step);
  const value = contentOf(node!, viewOf(plan)!);
  plan.values.set(step.as!, value);
  plan.found.push(`${step.as}${round ? ` (row ${round})` : ''}: ${value.length > MAX_VALUE ? `${value.slice(0, MAX_VALUE)}…` : value}`);
}

/** The step with what was read before it filled in. */
function withValues(step: SingleStep, values: Map<string, string>): SingleStep {
  const text = step.text === undefined ? undefined : fillIn(step.text, values);
  // Marking the step harmless was a judgement about the text the model wrote, not about what a window says.
  if (step.action === 'type' && text !== step.text && /[\r\n]/.test(text!)) {
    throw new Error('What was read has a line break in it, and typing that presses Enter. Use set_value to put it in a field.');
  }

  return { ...step, ...(text === undefined ? {} : { text }), ...(step.value === undefined ? {} : { value: fillIn(step.value, values) }) };
}

/** Refuses a click that may send, pay or delete. */
function checkConsequential(step: SingleStep, item: Item | undefined, view: Shown | undefined): void {
  if (step.action === 'click' && isConsequential(`${item?.words} ${step.label ?? ''}`)) {
    throw new Error('This control may send, pay or delete. Ask the user, then use computer_click on it alone.');
  }

  if (view && isAgreeingToRisk(step, item, view.nodes)) {
    throw new Error('This answers a dialog about something that may not be undone. Ask the user, then do this step alone, outside computer_do.');
  }
}

/** Shows what a step is about to do, unless it should not be done as part of a plan. */
async function announce(plan: Plan, step: SingleStep, { item, place }: { item: Item | undefined; place: string }): Promise<void> {
  const { acting, threadId, target } = plan;
  checkConsequential(step, item, viewOf(plan));
  const offset = item ? centreOf(viewOf(plan), item.token) : undefined;
  const text = `${place}: ${DOING[step.action]} in ${target.appName}`;
  await acting.show(acting.stepFor(threadId, target, { text, offset, isClick: step.action === 'click' }));
  if (acting.signalled.get(threadId)?.aborted) {
    throw new Error('Stopped by the user.');
  }
}

/**
 * Whether the window shows that a step did nothing. Moving the focus, scrolling to where a list already is and most keys leave the
 * elements as they were though they worked, so those are not judged by it.
 */
function hasDoneNothing(plan: Plan, { step, item, before }: { step: SingleStep; item: Item | undefined; before: Shown | undefined }): boolean {
  const isVisible = step.action === 'type' || step.action === 'set_value' || (step.action === 'click' && !TEXT_FIELDS.has(item?.role ?? ''));
  const now = viewOf(plan);

  return isVisible && !!before && !!now && !before.isPartial && !now.isPartial && before.outline === now.outline;
}

/** Does one step, or throws saying why the plan cannot go on. */
async function runStep(plan: Plan, placed: PlacedStep, next: SingleStep | undefined): Promise<void> {
  if (placed.step.action === 'read') {
    return readValue(plan, placed);
  }

  const step = withValues(placed.step, plan.values);
  if (step.action === 'expect') {
    return expectText(plan, step.text!, next);
  }

  const target = await findTarget(plan, step);
  const item = target?.item;
  await announce(plan, step, { item, place: placed.place });
  const { name, args } = callFor(step, item);
  plan.isSettled = false;
  const result = await plan.acting.deps.driver.call(name, { ...plan.target.ids, ...args });
  if (result.isError || result.effect === 4) {
    throw new Error(actionText(result));
  }

  // The next step waits for text that is not there yet, and then makes these checks itself.
  if (next?.action === 'expect' && plan.isReread && !isShowing(plan, fillIn(next.text!, plan.values))) {
    return;
  }

  const before = plan.isReread ? viewOf(plan) : undefined;
  await settleFor(plan, next);
  // The driver can be wrong that nothing happened, so the window has the last word.
  if (result.effect === 3 && hasDoneNothing(plan, { step, item, before })) {
    throw new Error(actionText(result));
  }

  await checkNothingOpened(plan);
}

/** How it went, then the window as it is now. */
async function report(plan: Plan, outcome: string): Promise<Part[]> {
  const { acting, threadId, target, read } = plan;
  const values = plan.found.length ? `\nWhat was read:\n${untrusted(plan.found.join('\n'))}` : '';
  const parts: Part[] = [{ type: 'text', text: `${outcome}${values}\n` }];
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
    const written = planned(args.steps);
    const target = await acting.aim(threadId, args);
    const read = { driver: acting.deps.driver, shown: acting.shown, key: `${threadId}\0${args.window}`, window: target.window };
    const view = acting.shown.get(read.key);
    const steps = written.map((placed) => {
      const { step } = placed;

      return isPoint(step) && !isAimed(step) ? { ...placed, step: { ...step, element: elementAt({ x: step.x!, y: step.y! }, view).id } } : placed;
    });
    const plan: Plan = {
      acting,
      threadId,
      target,
      read,
      before: view?.items ?? [],
      isReread: false,
      last: undefined,
      isSettled: false,
      sheets: view?.sheets ?? 0,
      values: new Map(),
      found: []
    };
    for (const [i, placed] of steps.entries()) {
      try {
        if (acting.signalled.get(threadId)?.aborted) {
          throw new Error('Stopped by the user.');
        }

        await timeWhole(placed.step.action, () => runStep(plan, placed, steps[i + 1]?.step));
      } catch (e) {
        const place = placed.place.replace('Step', 'step');

        return report(plan, `Stopped at ${place} (${placed.step.action}): ${errorMessage(e)} Steps before it were done.`);
      }
    }

    return report(plan, `Did all ${args.steps.length} steps. Check the window below for the result.`);
  };
}
