/**
 * Where the time of a computer call goes. What is running is kept with the async context, so the parts deep inside a call can be
 * measured without passing a clock along. Only names and durations are kept, never what a window shows or what is typed.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import type { ComputerDriver } from './driver';

/**
 * `act` is the driver doing something, `read` reading a window, `find` listing apps and windows, `settle` waiting between reads,
 * and `overlay` showing the user what is about to happen.
 */
const PARTS = ['act', 'read', 'find', 'settle', 'overlay'] as const;

export type TimedPart = (typeof PARTS)[number];

export interface Timing {
  name: string;
  /** From `performance.now()`. */
  startedAt: number;
  totalMs: number;
  parts: Partial<Record<TimedPart, number>>;
  /** The steps of a plan. Their parts are counted in the call's own too. */
  steps: Timing[];
}

export interface CallTiming extends Timing {
  threadId: string;
}

interface Running {
  timing: Timing;
  parent: Running | undefined;
}

const running = new AsyncLocalStorage<Running>();

/** Adds the time `work` takes to one part of the call it is in, and of the step, if any. */
export async function timePart<Result>(part: TimedPart, work: () => Promise<Result>): Promise<Result> {
  const startedAt = performance.now();
  try {
    return await work();
  } finally {
    const spentMs = performance.now() - startedAt;
    for (let owner = running.getStore(); owner; owner = owner.parent) {
      owner.timing.parts[part] = (owner.timing.parts[part] ?? 0) + spentMs;
    }
  }
}

/** Times a whole call, or a step when it runs inside one, and gives the timing to `onDone` also when the work fails. */
export async function timeWhole<Result>(name: string, work: () => Promise<Result>, onDone?: (timing: Timing) => void): Promise<Result> {
  const parent = running.getStore();
  const timing: Timing = { name, startedAt: performance.now(), totalMs: 0, parts: {}, steps: [] };
  parent?.timing.steps.push(timing);
  try {
    return await running.run({ timing, parent }, work);
  } finally {
    timing.totalMs = performance.now() - timing.startedAt;
    onDone?.(timing);
  }
}

/** The same driver, with its calls timed. */
export const timedDriver = (driver: ComputerDriver): ComputerDriver => ({
  apps: () => timePart('find', () => driver.apps()),
  windows: () => timePart('find', () => driver.windows()),
  call: (name, args) => timePart(name === 'get_window_state' || name === 'zoom' ? 'read' : 'act', () => driver.call(name, args))
});

const rounded = (durationMs: number) => `${Math.round(durationMs)} ms`;

function partsLine({ totalMs, parts }: Pick<Timing, 'totalMs' | 'parts'>): string {
  const known = PARTS.filter((part) => parts[part] !== undefined);
  const otherMs = totalMs - known.reduce((sum, part) => sum + parts[part]!, 0);

  return [...known.map((part) => `${part} ${rounded(parts[part]!)}`), `other ${rounded(otherMs)}`].join(', ');
}

/** Writes a line for each call and its steps, and one for the whole turn. */
export class TimingLog {
  private calls: CallTiming[] = [];
  private betweenMs = 0;

  constructor(private write: (line: string) => void) {}

  add(call: CallTiming): void {
    const previous = this.calls.filter((earlier) => earlier.threadId === call.threadId).at(-1);
    // Mostly the model, but also other tools and waiting for the user to answer.
    const gapMs = previous ? Math.max(0, call.startedAt - previous.startedAt - previous.totalMs) : 0;
    this.betweenMs += gapMs;
    this.calls.push(call);
    this.write(`${call.name} ${rounded(call.totalMs)} (${partsLine(call)})${previous ? `, ${rounded(gapMs)} after the last call` : ''}`);
    call.steps.forEach((step, i) => this.write(`  step ${i + 1} ${step.name} ${rounded(step.totalMs)} (${partsLine(step)})`));
  }

  /** Forgets the calls so far, so a new turn does not count the time since the last one. */
  start(): void {
    this.calls = [];
    this.betweenMs = 0;
  }

  /** The turn's totals. */
  finish(): void {
    if (this.calls.length) {
      const parts: Timing['parts'] = {};
      for (const [part, spentMs] of this.calls.flatMap((call) => Object.entries(call.parts) as [TimedPart, number][])) {
        parts[part] = (parts[part] ?? 0) + spentMs;
      }

      const totalMs = this.calls.reduce((sum, call) => sum + call.totalMs, 0);
      this.write(`Turn: ${this.calls.length} calls, ${rounded(totalMs)} (${partsLine({ totalMs, parts })}), ${rounded(this.betweenMs)} between calls`);
    }

    this.start();
  }
}
