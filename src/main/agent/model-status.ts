import { BaseCallbackHandler } from '@langchain/core/callbacks/base'
import type { AgentEvent } from '../../shared/events'

type Emit = (e: AgentEvent) => void

/**
 * Reports where each model call is: sent, first token seen, retried, failed or done. The thinking row shows it, so a silent wait
 * can be told from a retry or an error, and each step is logged with its timing for when a call really is stuck.
 */
export class ModelStatus extends BaseCallbackHandler {
  name = 'model-status'
  /** Calls in flight: when each was sent, and whether its first token has come. */
  private calls = new Map<string, { at: number; first: boolean }>()

  constructor(private emit: Emit, private label = 'model') { super() }

  private say(phase: Extract<AgentEvent, { type: 'model_status' }>['phase'], detail?: string, id?: string) {
    const c = id ? this.calls.get(id) : undefined
    const ms = c ? Date.now() - c.at : undefined
    console.info(`[model:${this.label}] ${phase}${ms !== undefined ? ` after ${ms}ms` : ''}${detail ? `: ${detail}` : ''}`)
    this.emit({ type: 'model_status', phase, ...(detail ? { detail } : {}), at: Date.now() })
  }

  handleChatModelStart(_llm: unknown, _messages: unknown, runId: string) { this.calls.set(runId, { at: Date.now(), first: false }); this.say('sent', undefined, runId) }
  handleLLMStart(_llm: unknown, _prompts: unknown, runId: string) { this.calls.set(runId, { at: Date.now(), first: false }); this.say('sent', undefined, runId) }

  handleLLMNewToken(_token: string, _idx: unknown, runId: string) {
    const c = this.calls.get(runId)
    if (!c || c.first) return
    c.first = true
    this.say('streaming', undefined, runId)
  }

  handleRetry(err: Error, runId?: string) { this.say('retry', err?.message?.slice(0, 200), runId) }

  handleLLMEnd(_out: unknown, runId: string) { this.say('done', undefined, runId); this.calls.delete(runId) }
  handleLLMError(err: Error, runId: string) { this.say('failed', err?.message?.slice(0, 200), runId); this.calls.delete(runId) }
}
