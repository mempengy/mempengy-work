/**
 * `browser_do`: several steps in one tab from one model call. The page is read after each step, so later steps find new elements
 * by role and label, and it stops as soon as something is not as expected.
 */
import { z } from 'zod';
import { isConsequential } from '../../../src/shared/consequential';
import { errorMessage } from '../../../src/shared/errors';
import { isEnter } from '../../../src/shared/keys';
import type { BrowserService } from './service';

export const MAX_STEPS = 25;

const modifiers = z.array(z.enum(['alt', 'ctrl', 'cmd', 'shift'])).optional();

export const keyFields = { key: z.string(), modifiers };
export const direction = z.enum(['up', 'down', 'left', 'right']);

export const stepSchema = z.object({
  action: z.enum(['click', 'type', 'key', 'select', 'scroll', 'back', 'expect']),
  ref: z.string().optional().describe('Element ref from the latest look at this tab.'),
  role: z.string().optional().describe('Role as the snapshot shows it, for example button.'),
  label: z.string().optional().describe('The element’s label, instead of a ref.'),
  text: z.string().optional().describe('For type: what to type. For expect: text that must appear.'),
  submit: z.boolean().optional().describe('For type: press Enter afterwards.'),
  option: z.string().optional().describe('For select.'),
  key: z.string().optional(),
  modifiers,
  direction: direction.optional()
});

export type PlanStep = z.infer<typeof stepSchema>;

const EXPECT_SECONDS = 10;

/** Throws for a plan that could not run, before any of it does. */
function checkSteps(steps: PlanStep[]): void {
  steps.forEach((step, i) => {
    const isTargeted = !!(step.ref || step.label || step.role);
    const needs: Record<PlanStep['action'], boolean> = {
      click: isTargeted,
      type: isTargeted && step.text !== undefined,
      key: !!step.key,
      select: isTargeted && step.option !== undefined,
      scroll: !!step.direction,
      back: true,
      expect: !!step.text
    };
    if (!needs[step.action]) {
      throw new Error(`Step ${i + 1} (${step.action}) is missing what it needs.`);
    }
  });
}

interface Plan {
  page: BrowserService;
  signal: AbortSignal | undefined;
  isControlled: () => boolean;
  /** How many dialogs the page showed at the last read. */
  dialogs: number;
}

const refOf = ({ page }: Plan, step: PlanStep) => step.ref ?? (step.label || step.role ? page.tree.find(step.role, step.label).ref : undefined);

/** Refuses a step that may send, pay or delete: a click on such a control, or Enter in a form whose button is one. */
async function checkConsequential({ page }: Plan, step: PlanStep, ref: string | undefined): Promise<void> {
  const isSubmitting = (step.action === 'type' && step.submit) || (step.action === 'key' && isEnter(step.key!));
  let label = '';
  if (step.action === 'click') {
    label = `${page.tree.nameOf(ref!)} ${step.label ?? ''}`;
  } else if (isSubmitting) {
    label = await page.submitLabel(ref);
  }

  if (isConsequential(label)) {
    const alone = step.action === 'click' ? 'browser_click' : 'browser_type or browser_key';
    throw new Error(`This may send, pay or delete. Ask the user, then use ${alone} on it alone.`);
  }
}

const perform: Record<Exclude<PlanStep['action'], 'expect'>, (page: BrowserService, step: PlanStep, ref: string) => Promise<string>> = {
  click: (page, _step, ref) => page.click(ref),
  type: (page, step, ref) => page.type(ref, step.text!, step.submit),
  key: (page, step) => page.press(step.key!, step.modifiers),
  select: (page, step, ref) => page.select(ref, step.option!),
  scroll: (page, step, ref) => page.scroll(step.direction!, ref || undefined),
  back: (page) => page.back()
};

const originOf = (address: string) => URL.parse(address)?.origin ?? '';

/** Does one step, or throws saying why the plan cannot go on. */
async function runStep(plan: Plan, step: PlanStep, isLastStep: boolean): Promise<void> {
  const { page, signal } = plan;
  if (signal?.aborted) {
    throw new Error('Stopped by the user.');
  }

  if (plan.isControlled()) {
    throw new Error('The user has taken over the tab.');
  }

  if (step.action === 'expect') {
    if (!(await page.waitFor(step.text!, EXPECT_SECONDS, signal))) {
      throw new Error(`"${step.text}" did not appear.`);
    }

    const settled = await page.settle();
    plan.dialogs = settled.dialogs;

    return;
  }

  const ref = refOf(plan, step);
  await checkConsequential(plan, step, ref);
  const origin = originOf(page.wc.getURL());
  await perform[step.action](page, step, ref ?? '');
  const { dialogs } = await page.settle();
  const isNewDialog = dialogs > plan.dialogs;
  plan.dialogs = dialogs;
  if (isLastStep) {
    return;
  }

  if (isNewDialog) {
    throw new Error('A dialog opened.');
  }

  if (step.action !== 'back' && originOf(page.wc.getURL()) !== origin) {
    throw new Error('The page moved to another site.');
  }
}

/** Runs the steps and says how it went. */
export async function runSteps(steps: PlanStep[], context: Omit<Plan, 'dialogs'>): Promise<string> {
  checkSteps(steps);
  const before = await context.page.settle();
  const plan: Plan = { ...context, dialogs: before.dialogs };
  for (const [i, step] of steps.entries()) {
    try {
      await runStep(plan, step, i === steps.length - 1);
    } catch (e) {
      // A step that acted and then found something unexpected has still happened.
      return `Stopped at step ${i + 1} of ${steps.length} (${step.action}): ${errorMessage(e)} Steps before it were done; look at the page for the rest.`;
    }
  }

  return `Did all ${steps.length} steps. Check the page below for the result.`;
}
