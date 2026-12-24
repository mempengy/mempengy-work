import { messageKind } from './messages';
import type { StateMessage } from './stream-payloads';

/**
 * What the stream of one chat remembers from run to run. A resumed run replays calls it already announced, and a sub-agent's
 * events only name their delegation through the "tasks" stream that came earlier.
 */
export class ThreadStream {
  /** Tool calls already announced, so a resume does not announce them again. */
  readonly seenCalls = new Set<string>();
  /**
   * Tool calls whose result was already reported. A step before the model that changes the state (reading the skills, on every turn)
   * makes the framework send the chat's whole history again as an update.
   */
  readonly finishedCalls = new Set<string>();
  /** Sub-agent task id → the `task` tool call that started it. */
  readonly delegations = new Map<string, string>();
  /** `task` tool call → the "provider:model" its sub-agent runs on. */
  readonly subModels = new Map<string, string>();
  /** The last compaction reported, so one summary is shown once. */
  lastCut?: number;

  /** `history` is the chat as saved: the calls in it were reported before, perhaps by an earlier session of the app. */
  constructor(history: readonly unknown[] = []) {
    for (const message of history as StateMessage[]) {
      const kind = messageKind(message);
      if (kind === 'tool') {
        this.finishedCalls.add(message.tool_call_id);
      } else if (kind === 'ai') {
        message.tool_calls?.forEach((call) => this.seenCalls.add(call.id));
      }
    }
  }
}
