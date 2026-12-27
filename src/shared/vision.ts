/**
 * Which models can be shown pictures. What a provider reports about a model wins; otherwise it goes by provider and name.
 * A wrong yes is recoverable (the call is retried without the pictures), so the names are read generously.
 */
import { parseModelRef } from './model-ref';

const VISION_NAMES =
  /gpt-4o|gpt-4\.[15]|gpt-4-turbo|gpt-5|(^|\/)o1(?!-mini|-preview)|(^|\/)o3(?!-mini)|(^|\/)o4|claude|gemini|gemma-?[34]|llava|pixtral|vision|[-.]vl\b|\bvl-|\d+v\b|llama-?4|minicpm-v|moondream|mistral-(small|medium)-3/i;
const NOT_SEEING = /embed|audio|whisper|tts|realtime|transcribe|search-preview/i;

export function seesImages(model: string | undefined, reported?: boolean): boolean {
  if (!model) {
    return false;
  }

  if (reported !== undefined) {
    return reported;
  }

  const { provider, id: name } = parseModelRef(model);
  if (provider === 'anthropic' || provider === 'google') {
    return true;
  }

  return !NOT_SEEING.test(name) && VISION_NAMES.test(name);
}

/** Providers whose API takes a picture inside a tool result. The others only take one in a message from the user's side. */
export const takesImagesInToolResults = (model: string): boolean => /^(anthropic|google)$/.test(parseModelRef(model).provider);
