/**
 * Sends one request to the facilitator and records whether it asks the user anything before it hatches an expert or proposes a Huddle
 * session. The run stops there, so no expert ever starts. Every question gets the task's answer.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentEvent, AskQuestion } from '@mempengy/shared/events';
import { sumUsage } from '../code/meter';
import { createWorld, type HuddleRunOptions } from './run';
import type { ScopeTask } from './scope-tasks';

/** A facilitator still asking after this many rounds is stopped. */
export const MAX_ROUNDS = 6;

const PROPOSING_TOOLS = ['huddle_hatch', 'huddle_start'];

export interface ScopeRun {
  task: string;
  model: string;
  isHuddleMode: boolean;
  shouldAsk: boolean;
  /** proposed: it went on to a Huddle session. answered: the turn ended without one. */
  ended: 'proposed' | 'answered' | 'kept-asking' | 'timeout' | 'error';
  error?: string;
  /** The questions of each ask_user call, in order. */
  rounds: string[][];
  inputTokens: number;
  outputTokens: number;
}

export interface ScopeRunOptions extends HuddleRunOptions {
  /** Whether Huddle mode is on for the chat. */
  isHuddleMode: boolean;
}

type Ending = Pick<ScopeRun, 'ended' | 'error'>;

/** How an event ends the run, if it does. */
function endingOf(event: AgentEvent): Ending | undefined {
  if (event.type === 'tool_start' && PROPOSING_TOOLS.includes(event.call.name)) {
    return { ended: 'proposed' };
  }

  if (event.type === 'interrupt' && event.requests.some((request) => PROPOSING_TOOLS.includes(request.call.name))) {
    return { ended: 'proposed' };
  }

  if (event.type === 'error') {
    return { ended: 'error', error: event.message.slice(0, 300) };
  }

  return event.type === 'run_end' && event.reason === 'done' ? { ended: 'answered' } : undefined;
}

/** Runs one request once. Never throws: a failure is a result with `ended: 'error'`. */
export async function runScope(task: ScopeTask, options: ScopeRunOptions): Promise<ScopeRun> {
  const dir = mkdtempSync(join(tmpdir(), 'pengy-scope-'));
  const spill = mkdtempSync(join(tmpdir(), 'pengy-scope-spill-'));
  const rounds: string[][] = [];
  let finish: (ending: Ending) => void = () => {};
  const ending = new Promise<Ending>((resolve) => {
    finish = resolve;
  });

  const answerQuestions = (threadId: string, callId: string, questions: AskQuestion[]) => {
    rounds.push(questions.map((question) => question.question));
    if (rounds.length >= MAX_ROUNDS) {
      finish({ ended: 'kept-asking' });

      return;
    }

    const answers = questions.map((question) => ({ question: question.question, selected: [], text: task.answer }));
    setImmediate(() => world.runs.answer(threadId, callId, answers));
  };

  const handleEvent = (threadId: string, event: AgentEvent): boolean => {
    const eventEnding = endingOf(event);
    if (eventEnding) {
      finish(eventEnding);
      // Stop before the tool takes effect or the turn goes on: what was measured has happened.
      setImmediate(() => world.runs.stop(threadId));

      return true;
    }

    if (event.type === 'ask') {
      answerQuestions(threadId, event.callId, event.questions);

      return true;
    }

    return false;
  };

  const world = createWorld('threads', options, { dir, spill }, { canHatch: true, handleEvent });
  const chat = await world.threads.create(null, options.model, { title: task.id });
  await world.threads.setMode(chat.id, 'huddle', options.isHuddleMode);
  const timer = setTimeout(() => finish({ ended: 'timeout' }), options.timeoutMs ?? 3 * 60_000);
  let outcome: Ending;
  try {
    world.runs.start(chat.id, task.request);
    outcome = await ending;
  } catch (e) {
    outcome = { ended: 'error', error: String((e as Error)?.message ?? e).slice(0, 300) };
  }

  clearTimeout(timer);
  world.runs.stop(chat.id);
  const used = sumUsage(Object.values(world.meter.snapshot()));
  rmSync(dir, { recursive: true, force: true });
  rmSync(spill, { recursive: true, force: true });

  return {
    task: task.id,
    model: options.model,
    isHuddleMode: options.isHuddleMode,
    shouldAsk: task.shouldAsk,
    ...outcome,
    rounds,
    inputTokens: used.input,
    outputTokens: used.output
  };
}

const averageRounds = (runs: ScopeRun[]) => (runs.reduce((sum, run) => sum + run.rounds.length, 0) / runs.length).toFixed(1);

/** One line for each kind of request, with Huddle mode on and off. Runs that failed are counted apart. */
export function scopeSummary(runs: ScopeRun[]): string {
  const lines: string[] = [];
  for (const shouldAsk of [true, false]) {
    for (const isHuddleMode of [true, false]) {
      const group = runs.filter((run) => run.shouldAsk === shouldAsk && run.isHuddleMode === isHuddleMode);
      const finished = group.filter((run) => run.ended !== 'error' && run.ended !== 'timeout');
      if (!group.length) {
        continue;
      }

      const asked = finished.filter((run) => run.rounds.length > 0);
      const label = `${shouldAsk ? 'open (should ask)' : 'complete (should not ask)'}, Huddle mode ${isHuddleMode ? 'on' : 'off'}`;
      const rounds = asked.length ? `, ${averageRounds(asked)} rounds when it asked` : '';
      const keptAsking = finished.filter((run) => run.ended === 'kept-asking').length;
      const failed = group.length - finished.length;
      lines.push(
        `${label}: asked in ${asked.length} of ${finished.length}${rounds}${keptAsking ? `, ${keptAsking} kept asking` : ''}${failed ? `, ${failed} failed` : ''}`
      );
    }
  }

  return lines.join('\n');
}
