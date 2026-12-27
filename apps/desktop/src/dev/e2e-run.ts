/** What the end-to-end run (e2e.ts) prints, and how it answers the agent when it stops to ask. */
import type { AgentService } from '@mempengy/core/agent/service';
import type { AgentEvent } from '@mempengy/shared/events';

type Emit = (e: AgentEvent) => void;
type Options = Parameters<AgentService['send']>[0];

/** One line per event worth seeing, by event type. */
const LINES: { [Type in AgentEvent['type']]?: (e: Extract<AgentEvent, { type: Type }>) => unknown[] } = {
  usage: (e) => ['E2E> usage', e.input, 'of', e.limit],
  compacted: (e) => ['E2E> COMPACTED', JSON.stringify((e.summary ?? '').slice(0, 120))],
  artifact_draft: (e) => ['E2E> draft', e.heading, e.markdown.length],
  tool_start: (e) => ['E2E> tool_start', e.call.name, JSON.stringify(e.call.args).slice(0, 120)],
  tool_end: (e) => ['E2E> tool_end', e.name, e.error ? '(error)' : '', JSON.stringify(e.output.slice(0, 100))],
  interrupt: (e) => ['E2E> interrupt', e.requests.map((request) => request.call.name).join(',')],
  error: (e) => ['E2E> ERROR', e.message.slice(0, 300)],
  todos: (e) => ['E2E> todos', e.todos.map((todo) => todo.status[0]).join('')]
};

/** Keeps the run's events, printing the ones worth seeing and counting what was streamed. */
export function createRecorder() {
  const events: AgentEvent[] = [];
  const streamed = { summaryChars: 0, thoughtChars: 0 };
  const emit: Emit = (e) => {
    events.push(e);
    if (e.type === 'summary_token') {
      streamed.summaryChars += e.text.length;
    }

    if (e.type === 'thought') {
      streamed.thoughtChars += e.text.length;
    }

    const line = (LINES[e.type] as ((event: AgentEvent) => unknown[]) | undefined)?.(e);
    if (line) {
      console.log(...line);
    }
  };

  return { events, streamed, emit };
}

/** The first of the model's reply that is in these events. */
export const replyOf = (events: AgentEvent[]) =>
  events
    .flatMap((e) => (e.type === 'token' ? [e.text] : []))
    .join('')
    .slice(0, 300);

const latest = <Type extends AgentEvent['type']>(events: AgentEvent[], type: Type) =>
  [...events].reverse().find((e) => e.type === type) as Extract<AgentEvent, { type: Type }> | undefined;

/** Answers questions (with the first option) and approves tool calls until the run stops asking. */
export async function answerInterrupts(svc: AgentService, runOptions: Options, events: AgentEvent[], emit: Emit) {
  for (let round = 0; round < 6; round++) {
    const last = latest(events, 'run_end');
    if (!last || last.reason !== 'interrupted') {
      break;
    }

    const ask = latest(events, 'ask');
    const pending = latest(events, 'interrupt');
    events.length = 0;
    if (ask) {
      console.log(
        'E2E> ask',
        JSON.stringify(ask.questions.map((question) => [question.header, question.multiSelect, question.options.map((option) => option.label)]))
      );
      const isSkipped = process.env['PENGY_E2E_SKIP'] === '1';
      await svc.answer(
        runOptions,
        isSkipped
          ? null
          : ask.questions.map((question) => ({
              question: question.question,
              selected: question.options[0] ? [question.options[0].label] : [],
              text: question.options[0] ? undefined : 'Acme Cloud'
            })),
        emit
      );
    } else if (pending) {
      await svc.resume(
        runOptions,
        pending.requests.map(() => ({ type: 'approve' as const })),
        emit
      );
    } else {
      break;
    }
  }
}
