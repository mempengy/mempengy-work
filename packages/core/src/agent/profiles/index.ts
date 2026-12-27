import { base } from './base';
import { claude } from './claude';
import { claudeSmall } from './claude-small';
import { gemini } from './gemini';
import { gpt } from './gpt';
import { local } from './local';
import { open } from './open';
import type { ModelInfo, ModelProfile } from './types';
import { parseModelRef } from '@mempengy/shared/model-ref';

export type { ModelInfo, ModelProfile, ProfileSettings } from './types';
export { base };

/**
 * Asked in order; the first that applies wins, and `base` takes what is left. The name-based ones never claim the same model, so the
 * only order that matters is `local` first: a local or small-window model needs its limits whatever its name is.
 */
export const PROFILES: readonly ModelProfile[] = [local, claudeSmall, claude, gemini, gpt, open];

/** `id` is "provider:model", as everywhere in the app. */
export function modelInfo(id: string, contextWindow: number): ModelInfo {
  const { provider, id: model } = parseModelRef(id);

  return { provider, name: model.slice(model.lastIndexOf('/') + 1), contextWindow };
}

export const profileById = (id: string): ModelProfile | undefined => [...PROFILES, base].find((profile) => profile.id === id);

/** `added` are the profiles of `contrib/` features. They are asked before the name-based ones, but after `local`. */
export function profileFor(model: ModelInfo, added: readonly ModelProfile[] = []): ModelProfile {
  const [first, ...named] = PROFILES;

  return [first, ...added, ...named].find((profile) => profile.appliesTo(model)) ?? base;
}
