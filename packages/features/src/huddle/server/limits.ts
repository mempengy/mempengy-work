import { MENTION_DEPTH_LIMIT } from '@mempengy/shared/features/huddle/common/hats';
import type { Settings } from '@mempengy/feature-api/main';
import type { HuddleSettingsStore } from './settings';

/** The limits the user sets. Each is read when it is used, so a change applies at once. */
export interface HuddleLimitDeps {
  /** How many agents may run at once. */
  maxParallelAgents?: () => number;
  /** The token budget a new huddle starts with; the default when not given. */
  budget?: () => number;
  /** The most experts the facilitator may hatch in one chat. */
  hatchLimit?: () => number;
  /** Messages one member-to-member thread may hold; `options.threadLimit` when not given. */
  threadLimit?: () => number;
  /** How many messages may follow from one another. */
  depthLimit?: () => number;
}

export function readLimitsFrom(settings: Settings, huddleSettings: HuddleSettingsStore): Required<HuddleLimitDeps> {
  return {
    maxParallelAgents: () => settings.maxParallelAgents,
    budget: () => huddleSettings.get().budget,
    hatchLimit: () => huddleSettings.get().hatchLimit,
    threadLimit: () => huddleSettings.get().threadLimit,
    depthLimit: () => huddleSettings.get().depthLimit
  };
}

export function getThreadLimit(deps: HuddleLimitDeps, fallback: number): number {
  return deps.threadLimit?.() ?? fallback;
}

export function getDepthLimit(deps: HuddleLimitDeps): number {
  return deps.depthLimit?.() ?? MENTION_DEPTH_LIMIT;
}
