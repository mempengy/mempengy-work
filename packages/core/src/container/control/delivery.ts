// Getting a window's call to the user's container when there may be none to take it for a while.
import type { WindowCall } from './hub-parts';
import type { ContainerLeases } from './leases';
import { isUndelivered, UndeliveredCall } from './pending-calls';
import { ContainerRefusal } from './refusal';

/** Between two looks for a container that can take a call. */
const LOOK_AGAIN_MS = 250;

export interface DeliveryParts {
  leases: Pick<ContainerLeases, 'current' | 'isCurrent'>;
  /** How long a container is waited for. */
  readyTimeoutMs: number;
  isClosed: () => boolean;
  /** Sends the call to whichever container the user has now, one that is still starting for so long. */
  send: (request: WindowCall, readyTimeoutMs: number) => Promise<unknown>;
}

/** Refuses a call that is only for the container that was live when it was made, once that one is gone. */
async function checkLive({ leases }: DeliveryParts, { ownerId, isForLiveOnly }: WindowCall, epoch: number | undefined): Promise<void> {
  if (isForLiveOnly && (epoch === undefined || !(await leases.isCurrent({ ownerId, epoch })))) {
    throw new UndeliveredCall('The container is gone.');
  }
}

/**
 * Sends the call to the user's container, wherever it is. While it has reached none, because the container or its server was lost first,
 * the user's next one is waited for. A call that was sent is not sent again.
 */
export async function deliverCall(parts: DeliveryParts, request: WindowCall): Promise<unknown> {
  const { leases, readyTimeoutMs, isClosed, send } = parts;
  const live = request.isForLiveOnly ? await leases.current(request.ownerId) : undefined;
  let givenUpAt: number | undefined;
  for (;;) {
    request.signal?.throwIfAborted();
    if (isClosed()) {
      throw new UndeliveredCall('This server is shutting down.');
    }

    await checkLive(parts, request, live?.epoch);
    try {
      return await send(request, givenUpAt === undefined ? readyTimeoutMs : givenUpAt - Date.now());
    } catch (error) {
      if (!isUndelivered(error) || request.isSentNow) {
        throw error;
      }
    }

    givenUpAt ??= Date.now() + readyTimeoutMs;
    if (Date.now() + LOOK_AGAIN_MS >= givenUpAt) {
      throw new ContainerRefusal('unavailable', 'Your session could not be reached. Try again.');
    }

    request.onWait?.();
    await new Promise((resolve) => setTimeout(resolve, LOOK_AGAIN_MS));
  }
}
