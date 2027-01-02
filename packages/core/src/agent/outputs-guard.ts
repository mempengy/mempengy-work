import { createMiddleware } from 'langchain';
import { AIMessage, HumanMessage, type BaseMessage } from '@langchain/core/messages';
import { getConfig } from '@langchain/langgraph';
import { freshComputerNote, outputsProblemsNote, type OutputsPublisher } from '../outputs-sync';
import { writableFoldersOf } from './roots';

const MARK = 'mempengy_outputs';

/** How many reminders went out since the user last spoke: they follow the last message that was not one. */
function remindersSince(messages: BaseMessage[], mark = MARK): number {
  let count = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (message.additional_kwargs?.[mark]) {
      count++;
    } else if (HumanMessage.isInstance(message) && message.additional_kwargs?.steered !== true) {
      break;
    }
  }

  return count;
}

/** How many times in one turn a model that is about to finish is told that some files could not be kept. */
export const MAX_OUTPUT_REMINDERS = 1;

/**
 * Stores the files a chat left in its outputs folder when the model is about to finish. A file that could not be kept is told to the
 * model once, while it can still change it. Never fails the run: a computer that cannot be read is no reason to stop.
 */
export function outputsGuard(publisherFor: (threadId: string) => OutputsPublisher | undefined) {
  return createMiddleware({
    name: 'outputs',
    afterModel: {
      canJumpTo: ['model' as const],
      hook: async (state: { messages: BaseMessage[] }, runtime: unknown) => {
        const last = state.messages.at(-1);
        const isSubagent = !!getConfig().metadata?.lc_subagent_tool_call_id;
        if (isSubagent || !AIMessage.isInstance(last) || last.tool_calls?.length) {
          return;
        }

        const configurable = (runtime as { configurable?: { thread_id?: unknown; workspace?: unknown } }).configurable;
        const publisher = publisherFor(String(configurable?.thread_id ?? ''));
        if (!publisher || typeof configurable?.workspace !== 'string') {
          return;
        }

        try {
          const { problems } = await publisher.publish([configurable.workspace, ...writableFoldersOf({ configurable })]);
          if (!problems.length || remindersSince(state.messages, MARK) >= MAX_OUTPUT_REMINDERS) {
            return;
          }

          const reminder = new HumanMessage({ content: outputsProblemsNote(problems), additional_kwargs: { steered: true, [MARK]: true } });

          return { messages: [reminder], jumpTo: 'model' as const };
        } catch {
          return;
        }
      }
    }
  });
}

const FRESH_MARK = 'mempengy_fresh_computer';

/** Whether the chat has had a turn already: an answer stands in what it was sent. */
const hasEarlierTurns = (messages: BaseMessage[]) => messages.some((message) => AIMessage.isInstance(message));

/**
 * Tells the model, once, at the start of a run on a computer that was started again since the chat's earlier turns. The computer holds the
 * mark, so the server keeps nothing. A chat's first turn is not told: there is nothing it could have lost. Never fails the run.
 */
export function freshComputerGuard(publisherFor: (threadId: string) => OutputsPublisher | undefined, isCode: boolean) {
  return createMiddleware({
    name: 'freshComputer',
    beforeAgent: {
      hook: async (state: { messages: BaseMessage[] }, runtime: unknown) => {
        const configurable = (runtime as { configurable?: { thread_id?: unknown } }).configurable;
        const publisher = publisherFor(String(configurable?.thread_id ?? ''));
        if (!publisher || getConfig().metadata?.lc_subagent_tool_call_id) {
          return;
        }

        try {
          // Asked on a chat's first turn too, so the mark is there for the turns after it.
          const isFresh = await publisher.isFreshComputer();
          if (!isFresh || !hasEarlierTurns(state.messages)) {
            return;
          }

          const note = new HumanMessage({
            content: freshComputerNote(isCode),
            additional_kwargs: { steered: true, [FRESH_MARK]: true }
          });

          return { messages: [note] };
        } catch {
          return;
        }
      }
    }
  });
}
