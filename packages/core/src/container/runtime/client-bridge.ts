// Container-side ClientBridge: tracks what the user's connected Desktop client(s) offer and sends reverse RPC calls over ControlConnection.
import { randomUUID } from 'node:crypto';
import type { FeatureClientBridge, FeatureClientBridgeCall } from '../../contrib-host/types';
import { reviveError } from '../../data/errors';
import { decodeValue, encodeValue } from '../../data/wire';
import type { ClientBridgeSnapshot, ControlFrame } from '../protocol';

type ClientAnswerFrame = Extract<ControlFrame, { type: 'clientAnswer' }>;

interface PendingCall {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  cleanup: () => void;
}

export interface ContainerClientBridgeTransport {
  sendClientCall(call: { id: string; feature: string; method: string; threadId: string; args: unknown[] }): boolean;
  sendClientCancel(id: string): void;
}

export class ContainerClientBridge implements FeatureClientBridge {
  private snapshot: ClientBridgeSnapshot = { capabilities: [], threadCapabilities: {} };
  private readonly listeners = new Set<() => void>();
  private readonly pending = new Map<string, PendingCall>();

  constructor(private readonly transport: ContainerClientBridgeTransport) {}

  has(capability: string, threadId?: string): boolean {
    if (this.snapshot.capabilities.includes(capability)) {
      return true;
    }

    if (threadId && this.snapshot.threadCapabilities[threadId]?.includes(capability)) {
      return true;
    }

    return false;
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);

    return () => {
      this.listeners.delete(listener);
    };
  }

  applySnapshot(next: ClientBridgeSnapshot | undefined): void {
    const normalized: ClientBridgeSnapshot = {
      capabilities: [...(next?.capabilities ?? [])],
      threadCapabilities: Object.fromEntries(Object.entries(next?.threadCapabilities ?? {}).map(([threadId, caps]) => [threadId, [...caps]]))
    };
    if (JSON.stringify(normalized) === JSON.stringify(this.snapshot)) {
      return;
    }

    this.snapshot = normalized;
    for (const listener of [...this.listeners]) {
      try {
        listener();
      } catch {
        // Isolate feature listener errors.
      }
    }
  }

  call<Result = unknown>({ feature, method, threadId, args, signal }: FeatureClientBridgeCall): Promise<Result> {
    if (signal?.aborted) {
      return Promise.reject(new Error('The action was cancelled.'));
    }

    const id = randomUUID();

    return new Promise<Result>((resolve, reject) => {
      const onAbort = () => {
        const entry = this.pending.get(id);
        if (!entry) {
          return;
        }

        this.pending.delete(id);
        entry.cleanup();
        this.transport.sendClientCancel(id);
        reject(new Error('The action was cancelled.'));
      };

      signal?.addEventListener('abort', onAbort, { once: true });
      const cleanup = () => {
        signal?.removeEventListener('abort', onAbort);
      };

      this.pending.set(id, { resolve: resolve as (value: unknown) => void, reject, cleanup });
      const wasSent = this.transport.sendClientCall({
        id,
        feature,
        method,
        threadId,
        args: args.map(encodeValue)
      });
      if (!wasSent) {
        this.pending.delete(id);
        cleanup();
        reject(new Error('The connection to the control plane is not ready.'));
      }
    });
  }

  receiveAnswer(frame: ClientAnswerFrame): void {
    const entry = this.pending.get(frame.id);
    if (!entry) {
      return;
    }

    this.pending.delete(frame.id);
    entry.cleanup();
    if (frame.isOk) {
      entry.resolve(frame.value === undefined ? undefined : decodeValue(frame.value));
    } else {
      entry.reject(reviveError(frame.error));
    }
  }

  failAll(message: string): void {
    for (const [id, entry] of [...this.pending.entries()]) {
      this.pending.delete(id);
      entry.cleanup();
      entry.reject(new Error(message));
    }
  }
}
