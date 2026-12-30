import { randomUUID } from 'node:crypto';
import type { EventHub } from '@mempengy/core/platform/types';
import type { RpcReply, RpcResponse } from '@mempengy/shared/transport';

/** How long a call may hold its request. */
const HOLD_MS = 500;

export interface RpcAnswer {
  status: number;
  body: RpcResponse;
}

/**
 * What to say to a call's request now: the answer if it is there soon, or else that it comes later, as an event to the window that
 * called. A browser opens only six connections to a server without HTTP/2, so calls that wait for a session would keep every other one,
 * Stop among them, from leaving the page.
 */
export async function replyInTime(
  answer: Promise<RpcAnswer>,
  { clientId, events, runAsCaller }: { clientId: string; events: Pick<EventHub, 'push'>; runAsCaller: (send: () => void) => void }
): Promise<{ status: number; body: RpcReply; afterReply?: () => void }> {
  let timer: NodeJS.Timeout | undefined;
  const isLate = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), HOLD_MS);
  });
  const early = await Promise.race([answer, isLate]);
  clearTimeout(timer);
  if (early) {
    return early;
  }

  const id = randomUUID();
  const afterReply = () => {
    void answer.then(({ body: response }) => runAsCaller(() => events.push(clientId, 'rpc:answer', { id, response })));
  };

  return { status: 202, body: { ok: true, late: id }, afterReply };
}
