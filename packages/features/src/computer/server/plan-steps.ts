/** What a `computer_do` plan may hold, and turning it into single steps, all checked before the first is done. */
import { z } from 'zod';
import { isEnter } from '@mempengy/shared/feature-api/shared';
import { systemChord } from './guard';

export const MAX_STEPS = 25;
const MAX_REPEATED = 10;
const MAX_ROWS = 50;
/** How many single steps a plan may come to. */
const MAX_ACTIONS = 200;

const singleStep = z.object({
  action: z.enum(['click', 'type', 'key', 'set_value', 'scroll', 'expect', 'read']),
  element: z.string().optional().describe('Element id from the latest view of this window.'),
  role: z.string().optional().describe('Role as the view shows it, for example Button.'),
  label: z.string().optional().describe('The element’s label, instead of an id.'),
  near: z.string().optional().describe('With role or label: text in the same row, to tell alike elements apart.'),
  x: z.number().optional().describe('For click, with y, instead of an element: X in pixels of the latest screenshot.'),
  y: z.number().optional(),
  text: z.string().optional().describe('For type: what to type. For expect: text that must appear.'),
  value: z.string().optional().describe('For set_value: all the field should hold. Line breaks are fine.'),
  as: z.string().regex(/^\w+$/).optional().describe('For read: a name for what is read. Later steps can use it in text and value as {name}.'),
  key: z.string().optional(),
  modifiers: z.array(z.enum(['cmd', 'shift', 'option', 'ctrl', 'fn'])).optional(),
  direction: z.enum(['up', 'down', 'left', 'right']).optional(),
  isHarmless: z.boolean().optional().describe('For an Enter key, or typed text with a line break: true when it cannot send, pay or delete.')
});

export const stepSchema = singleStep.extend({
  action: z.enum([...singleStep.shape.action.options, 'repeat']),
  steps: z.array(singleStep).min(1).max(MAX_REPEATED).optional().describe('For repeat: the steps done for each row.'),
  names: z
    .array(z.string().regex(/^\w+$/))
    .min(1)
    .optional()
    .describe('For repeat: a name for each column, used in the steps’ label, near, text and value as {name}.'),
  rows: z.array(z.array(z.string())).min(1).max(MAX_ROWS).optional().describe('For repeat: one list per round, with a value for each name.')
});

export type SingleStep = z.infer<typeof singleStep>;
export type PlanStep = z.infer<typeof stepSchema>;

/** A step as it is done, and where in the plan it stands. */
export interface PlacedStep {
  step: SingleStep;
  place: string;
  /** Which round of a repeat it belongs to. */
  round?: number;
}

/** Whether a step names its target, instead of going to whatever has the focus. */
export const isAimed = (step: SingleStep) => !!(step.element || step.label || step.role);

export const isPoint = (step: SingleStep) => step.x !== undefined && step.y !== undefined;

const PLACEHOLDER = /\{(\w+)\}/g;

/** The text with each {name} that has a value replaced by it. */
export const fillIn = (text: string, values: Map<string, string>) => text.replace(PLACEHOLDER, (whole, name: string) => values.get(name) ?? whole);

const FILLED = ['label', 'near', 'text', 'value'] as const;

function withRow(step: SingleStep, values: Map<string, string>): SingleStep {
  const filled = FILLED.flatMap((field) => (step[field] === undefined ? [] : [[field, fillIn(step[field], values)] as const]));

  return { ...step, ...Object.fromEntries(filled) };
}

function rounds({ steps, names, rows }: PlanStep, place: string): PlacedStep[] {
  if (!steps || !names || !rows) {
    throw new Error(`${place} (repeat) needs steps, names and rows.`);
  }

  return rows.flatMap((row, i) => {
    if (row.length !== names.length) {
      throw new Error(`${place} (repeat): row ${i + 1} has ${row.length} values for ${names.length} names.`);
    }

    const values = new Map(names.map((name, column) => [name, row[column]]));

    return steps.map((step, j) => ({ step: withRow(step, values), place: `${place}, row ${i + 1} of ${rows.length}, its step ${j + 1}`, round: i + 1 }));
  });
}

/** Refuses an Enter that may send, pay or delete: a window does not say what Enter will do there, so the model must have marked it harmless. */
function checkEnter(step: SingleStep): void {
  const isEnterKey = step.action === 'key' && isEnter(step.key!);
  const hasLineBreak = step.action === 'type' && /[\r\n]/.test(step.text!);
  if ((isEnterKey || hasLineBreak) && !step.isHarmless) {
    const alone = isEnterKey ? 'computer_key' : 'computer_type';
    throw new Error(
      `Enter may send, pay or delete, so none of the steps was done. To put several lines in a field, use set_value, which presses no key. If this Enter cannot do harm, mark the step isHarmless. If it might, ask the user, then use ${alone} on it alone.`
    );
  }
}

function checkStep({ step, place }: PlacedStep): void {
  const isTargeted = isAimed(step);
  const needs: Record<SingleStep['action'], boolean> = {
    click: isTargeted || isPoint(step),
    type: step.text !== undefined,
    key: !!step.key,
    set_value: isTargeted && step.value !== undefined,
    scroll: !!step.direction,
    expect: !!step.text,
    read: isTargeted && !!step.as
  };
  if (!needs[step.action]) {
    throw new Error(`${place} (${step.action}) is missing what it needs.`);
  }

  if (step.action !== 'click' && (step.x !== undefined || step.y !== undefined)) {
    throw new Error(`${place} (${step.action}) cannot take x and y; only click does.`);
  }

  checkEnter(step);
  if (step.action === 'key' && systemChord(step.key!, step.modifiers)) {
    throw new Error('That shortcut acts on the whole computer, so it is not allowed.');
  }
}

/**
 * What a window says must not choose what is clicked, so a name that is read may stand only in what is written or waited for, and
 * only after it was read, or the braces would be typed.
 */
function checkNames(steps: PlacedStep[]): void {
  const read = new Set(steps.flatMap(({ step }) => step.as ?? []));
  const known = new Set<string>();
  const namesIn = (texts: (string | undefined)[]) => texts.flatMap((text) => [...(text ?? '').matchAll(PLACEHOLDER)].map((found) => found[1]));
  for (const { step, place } of steps) {
    const early = namesIn([step.text, step.value]).find((candidate) => read.has(candidate) && !known.has(candidate));
    if (early) {
      throw new Error(`${place} (${step.action}) uses {${early}} before it is read.`);
    }

    if (step.as) {
      known.add(step.as);
    }

    const name = namesIn([step.label, step.near]).find((candidate) => read.has(candidate));
    if (name) {
      throw new Error(`${place} (${step.action}) uses {${name}}, which is read from the window, to choose its target. Only text and value can use it.`);
    }
  }
}

/** The plan as single steps. Throws when it could not or should not run, before any of it does. */
export function planned(steps: PlanStep[]): PlacedStep[] {
  const placed = steps.flatMap((step, i): PlacedStep[] => {
    const place = `Step ${i + 1} of ${steps.length}`;

    return step.action === 'repeat' ? rounds(step, place) : [{ step: step as SingleStep, place }];
  });
  if (placed.length > MAX_ACTIONS) {
    throw new Error(`This comes to ${placed.length} steps, and a plan may have ${MAX_ACTIONS}. Do it in parts.`);
  }

  placed.forEach(checkStep);
  checkNames(placed);

  return placed;
}
