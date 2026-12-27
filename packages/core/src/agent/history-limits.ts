// What keeps the history a model reads within its window.
import { createSummarizationMiddleware } from 'deepagents';
import { AIMessage } from '@langchain/core/messages';
import type { BaseLanguageModel } from '@langchain/core/language_models/base';
import { countTokensApproximately } from 'langchain';
import type { ThreadMode } from '@mempengy/shared/events';
import type { AgentBlueprint } from './agent-factory';
import { clearOldResults, clearThreshold, KEEP_RECENT, STEP } from './clear-results';
import { CODE_SUMMARY_PROMPT, continuationContext, continuationMessages, persistContinuationSummary, summarizationFor } from './context';
import type { ProfileSettings } from './profiles';
import { withSubagentSummaryReport } from './steering';
import { streamSummaries } from './summaries';

type Backend = Parameters<typeof createSummarizationMiddleware>[0]['backend'];

/**
 * The summarizer, with old tool results cleared first. It sits in the summarizer's own place in the stack, so what it measures against
 * its trigger is the history after clearing: most long runs then never need a summary, and one that does has less to read.
 */
function withClearedResults<TMiddleware extends { wrapModelCall?: (request: never, handler: never) => unknown }>(
  summarization: TMiddleware,
  limit: number,
  tuning: ProfileSettings,
  options: { continuation: boolean; skipReply: boolean }
): TMiddleware {
  const inner = summarization.wrapModelCall as ((request: unknown, handler: unknown) => unknown) | undefined;
  if (!inner) {
    return summarization;
  }

  return {
    ...summarization,
    wrapModelCall: async (request: { messages?: Parameters<typeof clearOldResults>[0]; state?: { messages?: unknown[] } }, handler: unknown) => {
      const block = options.continuation && request.state?.messages ? continuationContext(request.state.messages, limit) : '';
      const nextHandler = options.skipReply
        ? async (req: { messages?: unknown[] }) => {
            const input = countTokensApproximately((req?.messages ?? []) as never);

            return new AIMessage({ content: 'OK', usage_metadata: { input_tokens: input, output_tokens: 1, total_tokens: input + 1 } });
          }
        : async (req: { messages?: unknown[] }) => {
            const projected = continuationMessages(req.messages ?? [], block);

            return (handler as (value: unknown) => Promise<unknown>)({ ...req, messages: projected });
          };

      const messages = request.messages ?? [];
      const keep = tuning.keepRecent ?? KEEP_RECENT;
      if (messages.length > keep + STEP && countTokensApproximately(messages as never) >= clearThreshold(limit, tuning.clearAt, tuning.clearMax)) {
        const cleared = clearOldResults(messages, keep);
        if (cleared !== messages) {
          return persistContinuationSummary(await inner.call(summarization, { ...request, messages: cleared }, nextHandler), block);
        }
      }

      return persistContinuationSummary(await inner.call(summarization, request, nextHandler), block);
    }
  };
}

/** The summarizer for an agent with this window, on the quick model when there is one. */
export function summarizerFor(
  blueprint: AgentBlueprint,
  backend: Backend,
  { mode, model, limit, tuning, isNow = false }: { mode: ThreadMode; model: BaseLanguageModel; limit: number; tuning: ProfileSettings; isNow?: boolean }
) {
  const compaction = summarizationFor(limit, tuning.compactAt, isNow);

  const summarizer = withClearedResults(
    createSummarizationMiddleware({
      model: blueprint.helpers?.quick ? streamSummaries(blueprint.helpers.quick) : model,
      backend,
      trigger: compaction.trigger,
      keep: compaction.keep,
      truncateArgsSettings: compaction.truncateArgsSettings,
      ...(mode === 'code' ? { summaryPrompt: CODE_SUMMARY_PROMPT } : {})
    }),
    limit,
    tuning,
    { continuation: mode === 'code', skipReply: isNow }
  );

  return withSubagentSummaryReport(summarizer);
}

/** A helper's summarizer: the same limits as the chat's, sized for the model the helper runs on. */
export function helperSummarizer(
  blueprint: AgentBlueprint,
  backend: Backend,
  { role, mode, model, tuning }: { role: 'explore' | 'research' | 'build'; mode: ThreadMode; model: BaseLanguageModel; tuning: ProfileSettings }
) {
  const own = blueprint.helpers?.[role];
  const limit = blueprint.helperLimits?.[role] ?? blueprint.contextLimit;

  return summarizerFor(blueprint, backend, {
    mode,
    model: own ? streamSummaries(own) : model,
    // The quick model is only known to hold as much as the chat's window, and it has to read all it summarizes.
    limit: blueprint.helpers?.quick ? Math.min(limit, blueprint.contextLimit) : limit,
    tuning: blueprint.helperProfiles?.[role]?.settings ?? tuning
  });
}
