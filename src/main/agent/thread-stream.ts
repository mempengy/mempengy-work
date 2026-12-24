/**
 * What the stream of one chat remembers from run to run. A resumed run replays calls it already announced, and a sub-agent's
 * events only name their delegation through the "tasks" stream that came earlier.
 */
export class ThreadStream {
  /** Tool calls already announced, so a resume does not announce them again. */
  readonly seenCalls = new Set<string>();
  /** Sub-agent task id → the `task` tool call that started it. */
  readonly delegations = new Map<string, string>();
  /** `task` tool call → the "provider:model" its sub-agent runs on. */
  readonly subModels = new Map<string, string>();
  /** The last compaction reported, so one summary is shown once. */
  lastCut?: number;
}
