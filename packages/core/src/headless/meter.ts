/** Counts what every model call of a run used, sub-agents included, kept apart by model. */
import { BaseCallbackHandler } from '@langchain/core/callbacks/base';
import type { BaseMessage, UsageMetadata } from '@langchain/core/messages';
import type { ChatGeneration, LLMResult } from '@langchain/core/outputs';
import { parseModelRef } from '@mempengy/shared/model-ref';

export interface ModelInterval {
  model: string;
  callId: string;
  startedAtMs: number;
  endedAtMs?: number;
  helper?: boolean;
}

export interface ModelUsage {
  calls: number;
  /** All tokens sent, including the two cache counts below. */
  input: number;
  output: number;
  /** Read from the provider's cache. */
  cached: number;
  /** Written to the provider's cache, which some providers charge extra for. */
  cacheWrite: number;
  /** Calls the provider answered without token counts. */
  unreported: number;
}

/** A call whose model did not say what it is. It is counted here, so that the models still add up to the run's total. */
export const UNKNOWN_MODEL = 'unknown';

export const noUsage = (): ModelUsage => ({ calls: 0, input: 0, output: 0, cached: 0, cacheWrite: 0, unreported: 0 });

export function sumUsage(usages: ModelUsage[]): ModelUsage {
  const total = noUsage();
  for (const usage of usages) {
    for (const key of Object.keys(total) as (keyof ModelUsage)[]) {
      total[key] += usage[key];
    }
  }

  return total;
}

export class Meter extends BaseCallbackHandler {
  name = 'headless-meter';
  private byModel = new Map<string, ModelUsage>();
  private running = new Map<string, string>();
  private starts = new Map<string, number>();
  private intervals: ModelInterval[] = [];

  /** `ids` are the "provider:model" ids the run was started with. */
  constructor(
    private ids: string[],
    private readonly now: () => number = () => performance.now(),
    private readonly leadModel?: string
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
    const model = this.idOf(metadata);
    this.running.set(runId, model);
    const startedAtMs = this.now();
    this.starts.set(runId, startedAtMs);
    this.intervals.push({ model, callId: runId, startedAtMs, ...(this.leadModel && model !== this.leadModel ? { helper: true } : {}) });
  }

  handleLLMError(_error: unknown, runId: string) {
    this.running.delete(runId);
    this.finishInterval(runId);
  }

  handleLLMEnd(output: LLMResult, runId: string) {
    const id = this.running.get(runId) ?? UNKNOWN_MODEL;
    this.running.delete(runId);
    this.finishInterval(runId);
    const usage = this.byModel.get(id) ?? noUsage();
    this.byModel.set(id, usage);
    usage.calls++;
    const generation = output.generations.flat()[0] as Partial<ChatGeneration> | undefined;
    const reported = (generation?.message as { usage_metadata?: UsageMetadata } | undefined)?.usage_metadata;
    if (!reported) {
      usage.unreported++;

      return;
    }

    usage.input += reported.input_tokens ?? 0;
    usage.output += reported.output_tokens ?? 0;
    usage.cached += reported.input_token_details?.cache_read ?? 0;
    usage.cacheWrite += reported.input_token_details?.cache_creation ?? 0;
  }

  /** What each model has used so far. A copy, so it does not move while a run that timed out goes on. */
  snapshot(): Record<string, ModelUsage> {
    return Object.fromEntries([...this.byModel].map(([id, usage]) => [id, { ...usage }]));
  }

  /** Model call spans retain overlapping work separately from wall time. */
  snapshotIntervals(startedAtMs = 0): ModelInterval[] {
    return this.intervals.map((interval) => ({
      ...interval,
      startedAtMs: Math.max(0, interval.startedAtMs - startedAtMs),
      ...(interval.endedAtMs === undefined ? {} : { endedAtMs: Math.max(0, interval.endedAtMs - startedAtMs) })
    }));
  }

  private finishInterval(runId: string): void {
    const startedAtMs = this.starts.get(runId);
    this.starts.delete(runId);
    const interval = this.intervals.find((item) => item.callId === runId);
    if (startedAtMs !== undefined && interval) {
      interval.endedAtMs = this.now();
    }
  }

  /** The run's id for the model LangChain names. */
  private idOf(metadata: Record<string, unknown> | undefined): string {
    const name = metadata?.ls_model_name;
    if (typeof name !== 'string' || !name) {
      return UNKNOWN_MODEL;
    }

    const matches = this.ids.filter((id) => parseModelRef(id).id === name);

    return matches.length === 1 ? matches[0] : `${String(metadata?.ls_provider ?? UNKNOWN_MODEL)}:${name}`;
  }
}
