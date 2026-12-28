import { createMiddleware } from 'langchain';
import { AIMessage, HumanMessage, type BaseMessage } from '@langchain/core/messages';
import { getConfig } from '@langchain/langgraph';
import { unsavedWorkNote, type UnsavedWorkChecker } from '../unsaved-work';
import { writableFoldersOf } from './roots';

/** How many times in one turn a model that is about to finish is sent back to save its work. */
export const MAX_SAVE_REMINDERS = 2;

const MARK = 'mempengy_unsaved_work';

/** How many reminders went out since the user last spoke: they follow the last message that was not one. */
export function remindersSince(messages: BaseMessage[], mark = MARK): number {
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

/**
 * Sends a model that is about to finish back to its work while the computer holds work that is not saved: a repository with changes not
 * committed, or commits not pushed. It runs before the run ends because the git credential serves only while a run goes on, so the model
 * can still push. It stops asking after `MAX_SAVE_REMINDERS`, and never fails the run: a computer that cannot be asked is no reason to stop.
 */
export function unsavedWorkGuard(checkerFor: (threadId: string) => UnsavedWorkChecker | undefined) {
  return createMiddleware({
    name: 'unsavedWork',
    afterModel: {
      canJumpTo: ['model' as const],
      hook: async (state: { messages: BaseMessage[] }, runtime: unknown) => {
        const last = state.messages.at(-1);
        const isSubagent = !!getConfig().metadata?.lc_subagent_tool_call_id;
        if (isSubagent || !AIMessage.isInstance(last) || last.tool_calls?.length || remindersSince(state.messages) >= MAX_SAVE_REMINDERS) {
          return;
        }

        const configurable = (runtime as { configurable?: { thread_id?: unknown; workspace?: unknown } }).configurable;
        const checker = checkerFor(String(configurable?.thread_id ?? ''));
        if (!checker || typeof configurable?.workspace !== 'string') {
          return;
        }

        try {
          const repositories = await checker.find([configurable.workspace, ...writableFoldersOf({ configurable })]);
          if (!repositories.length) {
            return;
          }

          const reminder = new HumanMessage({ content: unsavedWorkNote(repositories, checker.branch), additional_kwargs: { steered: true, [MARK]: true } });

          return { messages: [reminder], jumpTo: 'model' as const };
        } catch {
          return;
        }
      }
    }
  });
}
