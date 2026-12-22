import type { ToolConfig } from './tool-helpers';
import { tool } from 'langchain';
import { interrupt } from '@langchain/langgraph';
import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import type { AskAnswer, AskQuestion } from '../../../shared/events';

const Question = z.object({
  question: z.string().min(1).describe('The full question, ending with a question mark.'),
  header: z.string().min(1).max(14).describe('A very short label for the question, like "Audience" or "Format".'),
  options: z
    .array(
      z.object({
        label: z.string().min(1).describe('The choice, a few words.'),
        description: z.string().optional().describe('What choosing it means or implies.')
      })
    )
    .max(4)
    .default([])
    .describe(
      'The choices (2 to 4). Leave empty for an open question the user answers by typing, such as a name or a number. With choices, the user can always write their own answer too, so do not add "Other".'
    ),
  placeholder: z.string().optional().describe('For an open question: a hint shown in the empty text box, like "e.g. Acme Cloud".'),
  multiSelect: z.boolean().default(false).describe('True when several options can be chosen together.')
});

/** How the answers read to the model. */
export function formatAnswers(answers: AskAnswer[] | null): string {
  if (!answers) {
    return 'The user skipped these questions. Continue with your best judgment, state the assumption you made, or ask in chat.';
  }

  return `The user answered:\n${answers
    .map((answer) => {
      const parts = [...answer.selected, ...(answer.text?.trim() ? [`(own words) ${answer.text.trim()}`] : [])];

      return `- ${answer.question} → ${parts.length ? parts.join('; ') : '(no answer)'}`;
    })
    .join('\n')}`;
}

/** The agent can pause and ask the user to choose. The run stops at the question and continues with the answer. */
export function askTools() {
  return [
    tool(
      async ({ questions }: { questions: AskQuestion[] }, cfg: ToolConfig): Promise<string> => {
        const bad = questions.find((question) => question.options.length === 1);
        if (bad) {
          return `Error: "${bad.header}" has one option. Give 2 to 4 options, or none for an open question.`;
        }

        const callId = String(cfg?.toolCall?.id ?? randomUUID());
        // Pauses the run here. When the user answers, the run resumes and this call returns their answer.
        const reply = interrupt({ kind: 'ask_user', callId, questions }) as { answers: AskAnswer[] | null } | undefined;

        return formatAnswers(reply?.answers ?? null);
      },
      {
        name: 'ask_user',
        description:
          'Ask the user one to four questions and wait for the answers: multiple choice (2-4 options, one or several can be picked) or open (no options; the user types an answer). Use it when the request is ambiguous, when a choice changes the work (audience, scope, format, tone, which of several approaches), or before something hard to undo. Do not use it for things you can find out yourself, for confirming ordinary steps, or for questions with an obvious default. Ask everything you need in a single call, and make each option a real, distinct choice. Use an open question only for something you cannot offer choices for, like a name, a number or a path. The user can always answer in their own words instead.',
        schema: z.object({ questions: z.array(Question).min(1).max(4) })
      }
    )
  ];
}
