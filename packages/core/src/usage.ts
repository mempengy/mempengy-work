// Records the tokens of each model call.
import { BaseCallbackHandler } from '@langchain/core/callbacks/base';
import type { BaseMessage, UsageMetadata } from '@langchain/core/messages';
import type { LLMResult } from '@langchain/core/outputs';
import type { UsageCall, UsageData } from './data/types';
import { runAsOwner } from './ownership';

export type { UsageCall } from './data/types';

/**
 * A callback that records each call of one model. It never throws: a lost count must not break a reply. With `ownerId`, for a
 * registry that is one user's, every call is theirs, also one made with nobody acting. Without it the call is whoever's it is.
 */
export function createUsageRecorder(usage: Pick<UsageData, 'record'>, provider: string, model: string, ownerId?: string): BaseCallbackHandler {
  const record = (call: UsageCall) => (ownerId ? runAsOwner(ownerId, () => usage.record(call)) : usage.record(call));

  return new UsageRecorder(record, provider, model);
}

/** The token counts of a model call, zero where the provider did not say. */
function tokensOf(output: LLMResult) {
  const generation = output.generations[0]?.[0] as { message?: { usage_metadata?: UsageMetadata } } | undefined;
  const usage = generation?.message?.usage_metadata;

  return {
    input: usage?.input_tokens ?? 0,
    output: usage?.output_tokens ?? 0,
    cacheRead: usage?.input_token_details?.cache_read ?? 0,
    cacheWrite: usage?.input_token_details?.cache_creation ?? 0,
    reported: !!usage && usage.input_tokens + usage.output_tokens > 0
  };
}

class UsageRecorder extends BaseCallbackHandler {
  name = 'token-usage';
  awaitHandlers = true;
  private threads = new Map<string, string>(); // run id -> chat, from the call's start to its end

  constructor(
    private readonly record: (call: UsageCall) => Promise<void>,
    private readonly provider: string,
    private readonly model: string
  ) {
    super();
  }

  // oxlint-disable-next-line max-params -- LangChain's callback signature
  handleChatModelStart(
    _llm: unknown,
    _messages: BaseMessage[][],
    runId: string,
    _parent?: string,
    _extra?: Record<string, unknown>,
    _tags?: string[],
    metadata?: Record<string, unknown>
  ) {
    if (typeof metadata?.thread_id === 'string') {
      this.threads.set(runId, metadata.thread_id);
    }
  }

  handleLLMError(_error: unknown, runId: string) {
    this.threads.delete(runId);
  }

  async handleLLMEnd(output: LLMResult, runId: string) {
    const threadId = this.threads.get(runId) ?? null;
    this.threads.delete(runId);
    try {
      await this.record({ threadId, provider: this.provider, model: this.model, ...tokensOf(output) });
    } catch (err) {
      console.warn('[usage] Could not record a model call:', err);
    }
  }
}
