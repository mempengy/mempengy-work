import { performance } from 'node:perf_hooks';
import type { AgentEvent } from '@mempengy/shared/events';
import { categoryOf } from '@mempengy/shared/policy';
import type { VerificationEvent, VerificationObservation } from '@mempengy/core/agent/verification/verification';

export interface RunObservationFields {
  firstOutputMs?: number;
  firstUsefulToolMs?: number;
  wallTimeMs?: number;
  userResponseWaitMs?: number;
  toolIntervals?: Array<{ namespace: string; callId: string; startedAtMs: number; endedAtMs?: number; name: string; failed?: boolean }>;
  failedEdits?: number;
  retries?: number;
  helperFallbacks?: number;
  repeatedChecks?: number;
  staleResults?: number;
  verificationGaps?: number;
}

interface ObservationTarget extends RunObservationFields {
  ended: 'done' | 'asked' | 'stopped' | 'error' | 'timeout';
  error?: string;
  toolCalls: number;
  toolErrors: number;
  tools: Record<string, number>;
  loopWarnings: number;
  loopRefusals: number;
  compactions: number;
  peakInput: number;
}

export class VerificationMeter {
  private observed = false;
  private hasVerificationEvidence = false;
  private changed = new Map<string, string>();
  private checked = new Map<string, string>();
  private seenChecks = new Set<string>();
  private gaps = 0;
  private stale = 0;
  private repeated = 0;
  private failedEdits = 0;

  observe(outcome: VerificationObservation): void {
    this.observed = true;
    if (outcome.failed && categoryOf(outcome.toolName) === 'edit') {
      this.failedEdits++;
    }

    for (const event of outcome.events ?? []) {
      this.hasVerificationEvidence = true;
      this.record(event);
    }
  }

  apply(result: ObservationTarget): void {
    if (!this.observed) {
      return;
    }

    if (this.failedEdits > 0) {
      result.failedEdits = this.failedEdits;
    }

    if (!this.hasVerificationEvidence) {
      return;
    }

    result.repeatedChecks = this.repeated;
    result.staleResults = this.stale;
    result.verificationGaps = this.gaps + [...this.changed].filter(([root, revision]) => this.checked.get(root) !== revision).length;
  }

  private record(event: VerificationEvent): void {
    if (event.kind === 'uncertain') {
      this.gaps++;
    } else if (event.kind === 'changed') {
      this.changed.set(event.root, event.revision);
    } else if (event.kind === 'checked') {
      if (
        event.scope !== 'all' ||
        event.unmatched.length > 0 ||
        event.rows.length === 0 ||
        event.rows.some((row) => row.status === 'skipped' || row.status === 'incomplete')
      ) {
        this.gaps++;
      }

      const key = `${event.root}\0${event.revision ?? 'unknown'}`;
      if (this.seenChecks.has(key)) {
        this.repeated++;
      }

      this.seenChecks.add(key);
      const latest = this.changed.get(event.root);
      if (latest !== undefined && latest !== event.revision) {
        this.stale++;
      } else if (event.revision) {
        this.checked.set(event.root, event.revision);
      }
    }
  }
}

export class RunObserver {
  answer = '';
  acceptsEvents = true;
  sawModelStatus = false;
  readonly startedAt = performance.now();
  readonly verification = new VerificationMeter();
  private toolStarts = new Map<string, { startedAtMs: number; name: string }>();

  constructor(private readonly result: ObservationTarget) {}

  accept(event: AgentEvent): void {
    if (!this.acceptsEvents) {
      return;
    }

    const now = performance.now();
    if (event.type === 'token' && event.text && !event.ns.length && this.result.firstOutputMs === undefined) {
      this.result.firstOutputMs = now - this.startedAt;
    }

    if (event.type === 'tool_start') {
      this.startTool(event, now);
    } else if (event.type === 'tool_end') {
      this.endTool(event, now);
    } else if (event.type === 'ask') {
      this.askStartedAt = now;
    } else if (event.type === 'answered') {
      this.recordResponse(now);
    } else if (event.type === 'model_status') {
      this.recordModelStatus(event);
    } else if (event.type === 'build_fallback') {
      this.result.helperFallbacks = (this.result.helperFallbacks ?? 0) + 1;
    }

    this.recordCommon(event);
  }

  finish(): void {
    this.verification.apply(this.result);
    if (this.sawModelStatus) {
      this.result.retries ??= 0;
    }
  }

  private askStartedAt?: number;

  private startTool(event: Extract<AgentEvent, { type: 'tool_start' }>, now: number): void {
    const namespace = event.ns.join('/');
    const key = `${namespace}\0${event.call.id}`;
    this.toolStarts.set(key, { startedAtMs: now - this.startedAt, name: event.call.name });
    this.result.toolCalls++;
    this.result.tools[event.call.name] = (this.result.tools[event.call.name] ?? 0) + 1;
    if (!event.ns.length) {
      this.answer = '';
    }
  }

  private endTool(event: Extract<AgentEvent, { type: 'tool_end' }>, now: number): void {
    const namespace = event.ns.join('/');
    const key = `${namespace}\0${event.id}`;
    const started = this.toolStarts.get(key);
    this.toolStarts.delete(key);
    if (started) {
      (this.result.toolIntervals ??= []).push({
        namespace,
        callId: event.id,
        name: started.name,
        startedAtMs: started.startedAtMs,
        endedAtMs: now - this.startedAt,
        ...(event.error ? { failed: true } : {})
      });
    }

    if (!event.error && this.result.firstUsefulToolMs === undefined) {
      this.result.firstUsefulToolMs = now - this.startedAt;
    }

    this.result.toolErrors += event.error ? 1 : 0;
    this.result.loopWarnings += event.output.includes('You have made this exact call') ? 1 : 0;
    this.result.loopRefusals += event.output.startsWith('Refused:') ? 1 : 0;
  }

  private recordResponse(now: number): void {
    if (this.askStartedAt === undefined) {
      return;
    }

    this.result.userResponseWaitMs = (this.result.userResponseWaitMs ?? 0) + now - this.askStartedAt;
    this.askStartedAt = undefined;
  }

  private recordModelStatus(event: Extract<AgentEvent, { type: 'model_status' }>): void {
    this.sawModelStatus = true;
    if (event.phase === 'retry') {
      this.result.retries = (this.result.retries ?? 0) + 1;
    }
  }

  private recordCommon(event: AgentEvent): void {
    if (event.type === 'compacted') {
      this.result.compactions++;
    } else if (event.type === 'usage') {
      this.result.peakInput = Math.max(this.result.peakInput, event.input);
    } else if (event.type === 'ask' || event.type === 'interrupt') {
      this.result.ended = 'asked';
    } else if (event.type === 'error') {
      this.result.ended = 'error';
      this.result.error = event.message.slice(0, 300);
    } else if (event.type === 'run_end' && event.reason === 'stopped') {
      this.result.ended = 'stopped';
    } else if (event.type === 'token' && !event.ns.length) {
      this.answer += event.text;
    }
  }
}
