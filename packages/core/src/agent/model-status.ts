import { BaseCallbackHandler } from '@langchain/core/callbacks/base';
import type { AgentEvent } from '@mempengy/shared/events';

type Emit = (e: AgentEvent) => void;

/**
 * Reports where each model call is: sent, first token seen, retried, failed or done. The thinking row shows a retry or failure, so a silent wait
 * can be told from a retry or an error.
 */
export class ModelStatus extends BaseCallbackHandler {
  name = 'model-status';
  /** Calls in flight, and whether each one's first token has come. */
  private calls = new Map<string, { first: boolean }>();

  constructor(private emit: Emit) {
    super();
  }

  private say(phase: Extract<AgentEvent, { type: 'model_status' }>['phase'], detail?: string) {
    this.emit({ type: 'model_status', phase, ...(detail ? { detail } : {}), at: Date.now() });
  }

  handleChatModelStart(_llm: unknown, _messages: unknown, runId: string) {
    this.calls.set(runId, { first: false });
    this.say('sent');
  }

  handleLLMStart(_llm: unknown, _prompts: unknown, runId: string) {
    this.calls.set(runId, { first: false });
    this.say('sent');
  }

  handleLLMNewToken(_token: string, _idx: unknown, runId: string) {
    const call = this.calls.get(runId);
    if (!call || call.first) {
      return;
    }

    call.first = true;
    this.say('streaming');
  }

  handleRetry(err: Error) {
    this.say('retry', err?.message?.slice(0, 200));
  }

  handleLLMEnd(_out: unknown, runId: string) {
    this.say('done');
    this.calls.delete(runId);
  }

  handleLLMError(err: Error, runId: string) {
    this.say('failed', err?.message?.slice(0, 200));
    this.calls.delete(runId);
  }
}
