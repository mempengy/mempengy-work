import type { RunLimits } from '@mempengy/shared/limits';

/** What a profile is matched on. Built once by `modelInfo`, so no profile takes a model id apart itself. */
export interface ModelInfo {
  /** "openrouter" in "openrouter:anthropic/claude-haiku-5.5". */
  provider: string;
  /** The model without its provider or vendor prefix: "claude-haiku-5.5". */
  name: string;
  /** In tokens, after the user's override. */
  contextWindow: number;
}

/** Where a model's harness differs from the usual one. Everything is optional: a setting left out keeps the harness default. */
export interface ProfileSettings {
  /** Added to the end of the system prompt. Helpers get the suffix of their own model's profile. */
  promptSuffix?: string;
  /** Tools never offered to this model. */
  excludedTools?: readonly string[];
  /** Tool groups a chat starts without, in place of the chat type's own list. */
  deferredGroups?: readonly string[];
  /** Which of the app's helpers are offered, by name. The framework's own general-purpose helper is not affected. */
  subagents?: readonly string[];
  /** Share of the window at which old tool results are cleared, the most tokens to wait for, and how many results stay whole. */
  clearAt?: number;
  clearMax?: number;
  keepRecent?: number;
  /** Share of the window at which the history is summarized. */
  compactAt?: number;
  loop?: Partial<Pick<RunLimits, 'warnAt' | 'refuseAt'>>;
  /** Tokens one run may use before it asks whether to go on. */
  runBudget?: number;
}

export interface ModelProfile {
  id: string;
  /** Why a model got this profile, in words for the user. */
  matchReason: string;
  appliesTo(model: ModelInfo): boolean;
  settings: ProfileSettings;
}
