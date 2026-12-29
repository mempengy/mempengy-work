// The calls waiting for one container's answer: sent when it is ready, given up when it takes too long or the caller cancels.
import { randomUUID } from 'node:crypto';
import { decodeValue, encodeValue } from '../../data/wire';
import type { ContainerFrame, ControlFrame } from '../protocol';
import type { LentModel } from '../../chat-lends';
import type { ContainerSocket, WindowCall } from './hub';
import { ContainerRefusal } from './refusal';

export interface PendingCall {
  frame: Extract<ControlFrame, { type: 'call' }>;
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
}

export interface CallTarget {
  socket?: ContainerSocket;
  isReady: boolean;
  calls: Map<string, PendingCall>;
  /** When something was last asked of it or done by it. */
  busyAt: number;
}

export interface CallLimits {
  readyTimeoutMs: number;
  callTimeoutMs: number;
  now: () => number;
}

export const sendFrame = (container: Pick<CallTarget, 'socket'>, frame: ControlFrame) => container.socket?.send(JSON.stringify(frame));

export function failCalls(container: Pick<CallTarget, 'calls'> | undefined, error: Error): void {
  for (const call of container?.calls.values() ?? []) {
    call.reject(error);
  }

  container?.calls.clear();
}

export function answerCall(container: Pick<CallTarget, 'calls' | 'busyAt'>, frame: Extract<ContainerFrame, { type: 'answer' }>, now: () => number): void {
  const pending = container.calls.get(frame.id);
  container.busyAt = now();
  if (frame.isOk) {
    pending?.resolve(decodeValue(frame.value));
  } else {
    pending?.reject(Object.assign(new Error(frame.error.message), { name: frame.error.name }, frame.error.details));
  }
}

/** What of a call's lend may leave this server: the model, never the key. */
export function lentModelOf({ lend, lentModel }: WindowCall): LentModel | undefined {
  return lentModel ?? (lend && { providerId: lend.providerId, model: lend.model, variant: lend.variant });
}

/** Puts the call on the user's container, which may still be on its way. */
export function queueCall(container: CallTarget, request: WindowCall, { readyTimeoutMs, callTimeoutMs, now }: CallLimits): Promise<unknown> {
  const { senderId, channel, args, signal } = request;
  signal?.throwIfAborted();
  const id = randomUUID();
  const lentModel = lentModelOf(request);
  const frame = { type: 'call' as const, id, channel, senderId, args: args.map((arg) => encodeValue(arg)), ...(lentModel ? { lentModel } : {}) };
  container.busyAt = now();

  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      if (!container.isReady) {
        fail(new ContainerRefusal('unavailable', 'The container did not start in time.'));
      }
    }, readyTimeoutMs);
    timer.unref();
    const limit = setTimeout(() => {
      sendFrame(container, { type: 'cancel', id });
      fail(new ContainerRefusal('unavailable', 'The call took too long and was cancelled.'));
    }, callTimeoutMs);
    limit.unref();
    const cancel = () => {
      sendFrame(container, { type: 'cancel', id });
      fail(new Error('The call was cancelled.'));
    };

    const settle = () => {
      clearTimeout(timer);
      clearTimeout(limit);
      signal?.removeEventListener('abort', cancel);
      container.calls.delete(id);
    };

    const fail = (error: Error) => {
      settle();
      reject(error);
    };

    const succeed = (value: unknown) => {
      settle();
      resolve(value);
    };

    container.calls.set(id, { frame, resolve: succeed, reject: fail });
    signal?.addEventListener('abort', cancel, { once: true });
    if (container.isReady) {
      sendFrame(container, frame);
    }
  });
}
