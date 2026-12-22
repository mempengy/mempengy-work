import { randomUUID } from 'node:crypto';
import { AIMessage } from '@langchain/core/messages';
import { interrupt } from '@langchain/langgraph';
import { createMiddleware } from 'langchain';
import type { AskAnswer } from '../../shared/events';

/**
 * A long run can cost far more than the user expects, and nothing in a loop says "that is enough". This adds up the tokens the model
 * calls of one run have used (what was sent plus what came back, each call counted in full, as it is billed) and, when the total passes
 * a ceiling, pauses on a question card: carry on for another stretch, or stop here. A run is everything since the user's last message.
 *
 * Only the main agent's own calls are counted. Helpers (explorer, reviewer, researcher) run separately and are not.
 */

export const CONTINUE = 'Keep going';
export const STOP = 'Stop here';

interface Usage {
  total_tokens?: number;
  input_tokens?: number;
  output_tokens?: number;
}

const kindOf = (m: unknown): string | undefined => (m as { _getType?: () => string })?._getType?.();

/** Tokens the model calls since the last user message used. Pure. */
export function tokensThisRun(messages: unknown[]): { used: number; runId: string } {
  let start = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (kindOf(messages[i]) === 'human' && !(messages[i] as { additional_kwargs?: { steered?: boolean } }).additional_kwargs?.steered) {
      start = i;
      break;
    }
  }

  let used = 0;
  for (const m of messages.slice(start)) {
    if (kindOf(m) !== 'ai') {
      continue;
    }

    const u = (m as { usage_metadata?: Usage }).usage_metadata;
    used += u?.total_tokens ?? (u?.input_tokens ?? 0) + (u?.output_tokens ?? 0);
  }

  const first = messages[start] as { id?: string } | undefined;

  return { used, runId: first?.id ?? String(start) };
}

const millions = (n: number) => `${(n / 1_000_000).toFixed(1)} million`;

/** `budget` is the ceiling in tokens; each time the user says to carry on, it goes up by that much again. */
export function runBudget(budget: number) {
  // Where the ceiling stands for the run a chat is in. A new user message is a new run, which starts from the base again.
  const ceilings = new Map<string, { runId: string; at: number; stopped: boolean }>();

  return createMiddleware({
    name: 'runBudget',
    wrapModelCall: (request, handler) => {
      const thread = String((request.runtime as { configurable?: { thread_id?: unknown } } | undefined)?.configurable?.thread_id ?? '');
      const { used, runId } = tokensThisRun(request.messages as unknown[]);
      let c = ceilings.get(thread);
      if (!c || c.runId !== runId) {
        ceilings.set(thread, (c = { runId, at: budget, stopped: false }));
      }

      if (used < c.at && !c.stopped) {
        return handler(request);
      }

      if (c.stopped) {
        return new AIMessage({ content: 'Stopped: this task reached its token limit and you chose to stop. Send a message to carry on.' }) as never;
      }

      // Pauses the run here. It resumes with the answer, and this code runs again up to this point.
      const reply = interrupt({
        kind: 'ask_user',
        callId: randomUUID(),
        questions: [
          {
            question: `This task has used about ${millions(used)} tokens so far. Keep going?`,
            header: 'Token limit',
            options: [
              { label: CONTINUE, description: `Carry on; I will ask again after another ${millions(budget)}.` },
              { label: STOP, description: 'Stop now. What is done so far stays.' }
            ],
            multiSelect: false
          }
        ]
      }) as { answers: AskAnswer[] | null } | undefined;
      const a = reply?.answers?.[0];
      if (a?.selected.includes(CONTINUE) || (a?.text?.trim() && !a.selected.includes(STOP))) {
        c.at = used + budget;

        return handler(request);
      }

      c.stopped = true;

      return new AIMessage({ content: 'Stopped: this task reached its token limit and you chose to stop. Send a message to carry on.' }) as never;
    }
  });
}
