import { createMiddleware } from 'langchain';
import { AIMessage, HumanMessage, type BaseMessage } from '@langchain/core/messages';
import { getConfig } from '@langchain/langgraph';
import { outputsProblemsNote, type OutputsPublisher } from '../outputs-sync';
import { writableFoldersOf } from './roots';
import { remindersSince } from './unsaved-work-guard';

const MARK = 'mempengy_outputs';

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
