// The calls waiting for one container's answer: sent when it is ready, given up when it takes too long or the caller cancels. A call that
// was sent is never sent to another container, as it may have been done, unless that does no harm; one that was not is handed back to be
// tried again.
import { randomUUID } from 'node:crypto';
import { decodeValue, encodeValue } from '../../data/wire';
import type { ContainerFrame, ControlFrame } from '../protocol';
import type { LentModel } from '../../chat-lends';
import type { CarriedWithCall } from './call-tokens';
import type { ContainerSocket, WindowCall } from './hub-parts';
import { ContainerRefusal } from './refusal';

type CallFrame = Extract<ControlFrame, { type: 'call' }>;

/** The call never reached a container, so another may be asked. */
export class UndeliveredCall extends Error {
  override readonly name = 'UndeliveredCall';
}

/** By name: it also comes from another server. */
export const isUndelivered = (error: unknown): boolean => error instanceof Error && error.name === 'UndeliveredCall';

export interface PendingCall {
  id: string;
  /** Makes the frame, once the container is there to take it. */
  build: () => Promise<CallFrame>;
  frame?: CallFrame;
  isSent: boolean;
  isRepeatable: boolean;
  onWait?: () => void;
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
}

export interface CallTarget {
  socket?: ContainerSocket;
  isReady: boolean;
  calls: Map<string, PendingCall>;
  /** The sending of the calls before, which keep their order. */
  sending: Promise<void>;
  /** When something was last asked of it or done by it. */
  busyAt: number;
}

export interface CallLimits {
  readyTimeoutMs: number;
  callTimeoutMs: number;
  now: () => number;
}

const OPEN = 1;

/** Whether the frame was handed to an open connection. */
export function sendFrame({ socket }: Pick<CallTarget, 'socket'>, frame: ControlFrame): boolean {
  if (!socket || (socket.readyState ?? OPEN) !== OPEN) {
    return false;
  }

  socket.send(JSON.stringify(frame));

  return true;
}

/** The container is gone: calls it was sent and may have done fail with `error`, and the others may be tried elsewhere. */
export function loseCalls(container: Pick<CallTarget, 'calls'> | undefined, error: Error): void {
  for (const call of container?.calls.values() ?? []) {
    call.reject(call.isSent && !call.isRepeatable ? error : new UndeliveredCall(error.message));
  }

  container?.calls.clear();
}

/** The container's connection was lost, and it may come back: what was sent may have been lost with it, so every call waits. */
export function awaitReconnect(container: Pick<CallTarget, 'calls'>): void {
  for (const call of container.calls.values()) {
    call.onWait?.();
  }
}

/** Fails every call, for a reason that another container would not change. */
export function failCalls(container: Pick<CallTarget, 'calls'>, error: Error): void {
  for (const call of container.calls.values()) {
    call.reject(error);
  }

  container.calls.clear();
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

/** What of a call's lend may be read outside this server: the model, never the key. */
export function lentModelOf({ lend, lentModel }: WindowCall): LentModel | undefined {
  return (
    lentModel ??
    (lend && {
      providerId: lend.providerId,
      model: lend.model,
      variant: lend.variant,
      ...(lend.modalities !== undefined ? { modalities: lend.modalities } : {}),
      ...(lend.contextWindow !== undefined ? { contextWindow: lend.contextWindow } : {})
    })
  );
}

/** Sends a call when those before it are, if the container is ready. One that is not gets it when it is. */
export function sendCall(container: CallTarget, call: PendingCall): void {
  const canSend = () => container.isReady && container.calls.has(call.id);
  container.sending = container.sending.then(async () => {
    try {
      if (canSend()) {
        call.frame ??= await call.build();
      }

      if (call.frame && canSend() && sendFrame(container, call.frame)) {
        call.isSent = true;
      }
    } catch (error) {
      call.reject(error as Error);
    }
  });
}

/** Puts the call on the user's container, which may still be on its way. */
export function queueCall(
  container: CallTarget,
  request: WindowCall,
  tokensFor: () => Promise<CarriedWithCall>,
  { readyTimeoutMs, callTimeoutMs, now }: CallLimits
): Promise<unknown> {
  const { senderId, channel, args, signal } = request;
  signal?.throwIfAborted();
  if (!container.isReady) {
    if (request.isSentNow) {
      throw new UndeliveredCall('The container is not connected.');
    }

    request.onWait?.();
  }

  const id = randomUUID();
  const build = async (): Promise<CallFrame> => {
    const { lentKey } = await tokensFor();
    const lentModel = lentModelOf(request);

    return {
      type: 'call',
      id,
      channel,
      senderId,
      args: args.map((arg) => encodeValue(arg)),
      ...(lentModel ? { lentModel: { ...lentModel, ...(lentKey ? { token: lentKey } : {}) } } : {})
    };
  };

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

    const { isRepeatable = false, onWait } = request;
    const call: PendingCall = { id, build, isSent: false, isRepeatable, onWait, resolve: succeed, reject: fail };
    container.calls.set(id, call);
    signal?.addEventListener('abort', cancel, { once: true });
    sendCall(container, call);
  });
}
