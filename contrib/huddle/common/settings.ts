import { DEFAULT_BUDGET_TOKENS, DEFAULT_HATCH_LIMIT, DEPTH_LIMIT_RANGE, MENTION_DEPTH_LIMIT, THREAD_LIMIT_RANGE, THREAD_MESSAGE_LIMIT } from './hats';

/** What the user chose about huddles. They are kept in the huddle's own settings file, not in the app's. */
export interface HuddleSettings {
  /** Experimental: whether huddles are available at all. */
  isEnabled: boolean;
  /** Tokens a new huddle may spend before it pauses and asks. */
  budget: number;
  /** Whether the facilitator may hatch experts of its own for a chat (huddle_hatch). */
  canHatch: boolean;
  /** The most experts the facilitator may hatch in one chat. */
  hatchLimit: number;
  /** Messages in one expert-to-expert thread, counting the question. */
  threadLimit: number;
  /** How many messages may follow from one another before experts cannot ask or wake each other. */
  depthLimit: number;
}

export const HATCH_LIMIT_RANGE = { min: 1, max: 100 } as const;
export const MIN_BUDGET_TOKENS = 100_000;

export const DEFAULT_HUDDLE_SETTINGS: HuddleSettings = {
  isEnabled: false,
  budget: DEFAULT_BUDGET_TOKENS,
  canHatch: true,
  hatchLimit: DEFAULT_HATCH_LIMIT,
  threadLimit: THREAD_MESSAGE_LIMIT,
  depthLimit: MENTION_DEPTH_LIMIT
};

export const SETTING_RANGES = { hatchLimit: HATCH_LIMIT_RANGE, threadLimit: THREAD_LIMIT_RANGE, depthLimit: DEPTH_LIMIT_RANGE } as const;
