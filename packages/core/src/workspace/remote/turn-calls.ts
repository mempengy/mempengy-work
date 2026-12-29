import { randomUUID } from 'node:crypto';
import { decodeRpcValue, encodeRpcValue } from '@mempengy/shared/transport';
import type { TurnCallFrame, TurnReplyFrame } from './frames';
import type { TurnChannel } from './turns';

interface Pending {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  onChunk?: Parameters<TurnChannel['request']>[1];
}

export class TurnCalls {
  private readonly pending = new Map<string, Pending>();

  constructor(private readonly send: (frame: TurnCallFrame) => void) {}

  channel(turnId: string, signal: AbortSignal): TurnChannel {
    return {
      signal,
      request: async (request, onChunk) => {
        signal.throwIfAborted();
        const id = randomUUID();
        const cancel = () => this.pending.get(id)?.reject(new Error('The turn stopped.'));
        signal.addEventListener('abort', cancel, { once: true });
        try {
          return await new Promise<unknown>((resolve, reject) => {
            this.pending.set(id, { resolve, reject, onChunk });
            this.send({ type: 'turn-call', turnId, id, request: encodeRpcValue(request) });
          });
        } finally {
          signal.removeEventListener('abort', cancel);
          this.pending.delete(id);
        }
      }
    };
  }

  receive(frame: TurnReplyFrame) {
    const call = this.pending.get(frame.id);
    if (!call) {
      return;
    }

    if (frame.type === 'turn-chunk') {
      call.onChunk?.(decodeRpcValue(frame.value) as Parameters<NonNullable<Pending['onChunk']>>[0]);
    } else if (frame.error) {
      call.reject(new Error(frame.error));
    } else {
      call.resolve(decodeRpcValue(frame.value));
    }
  }

  disconnect() {
    for (const call of this.pending.values()) {
      call.reject(new Error('The connection to control was lost.'));
    }

    this.pending.clear();
  }
}
