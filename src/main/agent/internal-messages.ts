import { HumanMessage } from '@langchain/core/messages';
import { textOf } from './messages';

/** What the app says to the agent in the user's place, by the key it is marked with in the saved message. */
type InternalMessage = 'compaction';

const MARK = 'mempengy_internal';

interface SavedMessage {
  getType?: () => string;
  _getType?: () => string;
  content?: unknown;
  additional_kwargs?: Record<string, unknown>;
}

export const typeOf = (message: SavedMessage | undefined) => message?.getType?.() ?? message?._getType?.();

/** The turn that makes the library summarize now. The prefix also lets the summarizer's plain-text copy of the chat leave it out. */
export function compactionNote(): HumanMessage {
  return new HumanMessage({
    content: '[Mempengy] The earlier conversation was just summarized to free up space. Do not use any tools. Reply with "OK" and nothing else.',
    additional_kwargs: { [MARK]: 'compaction' satisfies InternalMessage }
  });
}

/** Whether this is a compaction note. Checkpoints saved before notes were marked have only the prefix, with the note's own first words. */
export function isCompactionNote(message: SavedMessage | undefined): boolean {
  if (typeOf(message) !== 'human') {
    return false;
  }

  return message?.additional_kwargs?.[MARK] === 'compaction' || textOf(message?.content).startsWith('[Mempengy] ');
}
