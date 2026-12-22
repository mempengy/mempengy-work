/**
 * How the app names a model: "provider:model", as in `openrouter:meta-llama/llama-4:free`. Only the first colon separates the two,
 * because a model's own id may hold more of them.
 */
export interface ModelRef {
  provider: string;
  id: string;
}

export const formatModelRef = (model: ModelRef): string => `${model.provider}:${model.id}`;

/** `provider` is empty when the text names none, so nothing answers to it; `id` is then the whole text. */
export function parseModelRef(ref: string): ModelRef {
  const i = ref.indexOf(':');

  return { provider: ref.slice(0, Math.max(i, 0)), id: ref.slice(i + 1) };
}

/** Finds the entry a reference names. */
export const findModel = <Model extends ModelRef>(models: readonly Model[], ref: string | null | undefined): Model | undefined =>
  ref ? models.find((model) => formatModelRef(model) === ref) : undefined;
