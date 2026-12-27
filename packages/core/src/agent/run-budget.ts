import { randomUUID } from 'node:crypto';
import { AIMessage } from '@langchain/core/messages';
import { interrupt } from '@langchain/langgraph';
import { createMiddleware } from 'langchain';
import type { AskAnswer } from '@mempengy/shared/events';
import type { HelperUsage } from './helper-usage';

/**
 * A long run can cost far more than the user expects, and nothing in a loop says "that is enough". This adds up the tokens the model
 * calls of one run have used (what was sent plus what came back, each call counted in full, as it is billed) and, when the total passes
 * a ceiling, pauses on a question card: carry on for another stretch, or stop here. A run is everything since the user's last message.
 *
 * The helpers' calls count too: they run apart from the main agent's messages, so `HelperUsage` adds them up.
 */

export const CONTINUE = 'Keep going';
export const STOP = 'Stop here';

interface Usage {
  total_tokens?: number;
  input_tokens?: number;
  output_tokens?: number;
}

const kindOf = (message: unknown): string | undefined => (message as { _getType?: () => string })?._getType?.();

/** Pauses the run here. It resumes with the answer, and the caller runs again up to this point. */
function askToContinue(used: number, budget: number): AskAnswer | undefined {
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

  return reply?.answers?.[0];
}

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
  for (const message of messages.slice(start)) {
    if (kindOf(message) !== 'ai') {
      continue;
    }

    const usage = (message as { usage_metadata?: Usage }).usage_metadata;
    used += usage?.total_tokens ?? (usage?.input_tokens ?? 0) + (usage?.output_tokens ?? 0);
  }

  const first = messages[start] as { id?: string } | undefined;

  return { used, runId: first?.id ?? String(start) };
}

const millions = (count: number) => `${(count / 1_000_000).toFixed(1)} million`;

/** The chat a model call is for, and what its run has used up to it, helpers included. */
function spentSoFar({ runtime, messages }: { runtime: unknown; messages: unknown[] }, helperUsage: HelperUsage | undefined) {
  const thread = String((runtime as { configurable?: { thread_id?: unknown } } | undefined)?.configurable?.thread_id ?? '');
  const { used, runId } = tokensThisRun(messages);

  return { thread, used: used + (helperUsage?.duringRun(thread, runId) ?? 0), runId };
}

/** `budget` is the ceiling in tokens; each time the user says to carry on, it goes up by that much again. */
export function runBudget(budget: number, helperUsage?: HelperUsage) {
  // Where the ceiling stands for the run a chat is in. A new user message is a new run, which starts from the base again.
  const ceilings = new Map<string, { runId: string; at: number; stopped: boolean }>();

  const stopped = () => new AIMessage({ content: 'Stopped: this task reached its token limit and you chose to stop. Send a message to carry on.' });

  return createMiddleware({
    name: 'runBudget',
    wrapModelCall: (request, handler) => {
      const { thread, used, runId } = spentSoFar(request, helperUsage);
      let ceiling = ceilings.get(thread);
      if (!ceiling || ceiling.runId !== runId) {
        ceilings.set(thread, (ceiling = { runId, at: budget, stopped: false }));
      }

      if (used < ceiling.at && !ceiling.stopped) {
        return handler(request);
      }

      if (ceiling.stopped) {
        return stopped() as never;
      }

      const firstAnswer = askToContinue(used, budget);
      if (firstAnswer?.selected.includes(CONTINUE) || (firstAnswer?.text?.trim() && !firstAnswer.selected.includes(STOP))) {
        ceiling.at = used + budget;

        return handler(request);
      }

      ceiling.stopped = true;

      return stopped() as never;
    }
  });
}
