// What a chat's helpers have used, so that the ceiling of a run counts them beside the chat's own agent.
import { AIMessage } from '@langchain/core/messages';
import { createMiddleware } from 'langchain';

/** Held by the agent service, so that the counts outlast a rebuilt agent. */
export class HelperUsage {
  private totals = new Map<string, number>();
  /** Where each chat's count stood when its current run started. */
  private runs = new Map<string, { runId: string; at: number }>();

  add(threadId: string, tokens: number) {
    this.totals.set(threadId, (this.totals.get(threadId) ?? 0) + tokens);
  }

  /** What the helpers used since this run started. The first call for a run marks its start. */
  duringRun(threadId: string, runId: string): number {
    const total = this.totals.get(threadId) ?? 0;
    let run = this.runs.get(threadId);
    if (run?.runId !== runId) {
      this.runs.set(threadId, (run = { runId, at: total }));
    }

    return total - run.at;
  }
}

/** Sits on a helper and counts each of its model calls, in full, as the chat's own are. */
export function helperMeter(usage: HelperUsage) {
  return createMiddleware({
    name: 'helperMeter',
    wrapModelCall: async (request, handler) => {
      const response = await handler(request);
      const threadId = String((request.runtime as { configurable?: { thread_id?: unknown } } | undefined)?.configurable?.thread_id ?? '');
      if (AIMessage.isInstance(response)) {
        const used = response.usage_metadata;
        usage.add(threadId, used?.total_tokens ?? (used?.input_tokens ?? 0) + (used?.output_tokens ?? 0));
      }

      return response;
    }
  });
}
