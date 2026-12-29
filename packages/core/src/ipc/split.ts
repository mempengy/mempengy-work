// A window call with two halves (docs/container-contract.md, "Events and window calls"): the first runs in the control plane, the second
// where the agent is. Desktop and today's server run one after the other in one process, from the same two functions.
import type { QuoteAnchor } from '@mempengy/shared/quote-anchor';
import type { Channel, FileAnchor } from '@mempengy/shared/ipc';
import type { TurnRecord } from '../snapshots';

/** Either the answer, or plain values for the second half. */
export type SplitPlan<Handover> =
  | { value: unknown }
  | {
      handover: Handover;
      /** Finishes the call in the control plane, when no container runs and none need be started for it. */
      alone?: () => Promise<unknown>;
    };

/** What the first half of each split channel hands to the second. */
export interface Handovers {
  'comments:add': { threadId: string; docId: number; passage: { quote: string; anchor?: QuoteAnchor; pin?: FileAnchor }; body: string };
  'comments:reply': { threadId: string; parentId: number; body: string };
  'threads:rewind': { threadId: string; userIndex: number; restoreFiles: boolean };
  'threads:rewindPreview': { threadId: string; turns: TurnRecord[] };
}

export type SplitChannel = keyof Handovers & Channel;

export type FirstHalf<Name extends SplitChannel> = (e: unknown, ...args: unknown[]) => Promise<SplitPlan<Handovers[Name]>>;
export type SecondHalf<Name extends SplitChannel> = (e: unknown, handover: Handovers[Name]) => unknown;

export type FirstHalves = { [Name in SplitChannel]: FirstHalf<Name> };
export type SecondHalves = { [Name in SplitChannel]: SecondHalf<Name> };

/** The two halves as one handler, for a process that has both sides. */
export function joinHalves<Name extends SplitChannel>(first: FirstHalf<Name>, second: SecondHalf<Name>) {
  return async (e: unknown, ...args: unknown[]): Promise<unknown> => {
    const plan = await first(e, ...args);

    return 'handover' in plan ? second(e, plan.handover) : plan.value;
  };
}
