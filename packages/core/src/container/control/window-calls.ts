// Who answers a window's call (docs/container-contract.md, "Events and window calls"): this server from its data, the user's container,
// or one and then the other.
import type { ControlHandlers } from '../../ipc/control';
import type { SplitPlan } from '../../ipc/split';
import { placementOf } from '../placement';
import type { ContainerHub, WindowCall } from './hub';
import { isUndelivered } from './pending-calls';
import { ContainerRefusal } from './refusal';
import type { ControlSideHost } from './user-control';

export type ContainerCalls = Pick<ContainerHub, 'call' | 'isLive'>;

export type ControlSide = Pick<ControlSideHost, 'use'>;

export async function answerWindowCall(control: ControlSide, containers: ContainerCalls, request: WindowCall): Promise<unknown> {
  const { channel, senderId, args, ownerId } = request;
  const here = (kind: keyof ControlHandlers) => control.use(ownerId, async (handlers) => handlers[kind][channel](senderId, ...args));
  switch (placementOf(channel)) {
    case 'control':
      return here('answers');
    case 'live':
      if (!(await containers.isLive(ownerId))) {
        return here('atRest');
      }

      try {
        return await containers.call({ ...request, isForLiveOnly: true });
      } catch (error) {
        // The container was lost before it was asked. What it was doing ended with it.
        if (isUndelivered(error)) {
          return here('atRest');
        }

        throw error;
      }

    case 'container':
      return containers.call(request);
    case 'split': {
      const first = await control.use(ownerId, async (handlers) => {
        const plan = (await handlers.firstHalves[channel](senderId, ...args)) as SplitPlan<unknown>;
        if (!('handover' in plan)) {
          return plan;
        }

        return plan.alone && !(await containers.isLive(ownerId)) ? { value: await plan.alone() } : { handover: plan.handover };
      });

      return 'handover' in first ? containers.call({ ...request, args: [first.handover] }) : first.value;
    }

    default:
      throw new ContainerRefusal('not_allowed', 'This server does not answer that call.');
  }
}
