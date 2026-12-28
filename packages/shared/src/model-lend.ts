import type { Modality } from './provider';
import type { ModelEntry } from './ipc/settings';

/**
 * A provider key a person lends to a cloud for one turn, with the model they chose from it. It travels beside a call that makes the
 * cloud use a model (`RpcRequest.lend`), is held in memory only until the chat's turn ends, and is never stored, logged or echoed.
 */
export interface ModelLend {
  /** The provider the key belongs to, as the app names it: `openai`, `anthropic`. */
  providerId: string;
  key: string;
  kind: 'apiKey' | 'oauth';
  /** The model chosen from that provider, as the cloud lists it: `desktop-openai:gpt-5`. */
  model: string;
  variant?: string;
}

const MAX_KEY_LENGTH = 16_384;
const MAX_NAME_LENGTH = 200;

const isText = (value: unknown, maxLength: number): value is string => typeof value === 'string' && value.length > 0 && value.length <= maxLength;

/** The lend a request carries, or undefined when it carries none. Throws on one that is malformed, so a bad request is refused whole. */
export function parseModelLend(value: unknown): ModelLend | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }

  if (typeof value !== 'object') {
    throw new Error('Invalid model lend');
  }

  const { providerId, key, kind, model, variant } = value as Record<string, unknown>;
  const isShaped =
    isText(providerId, MAX_NAME_LENGTH) && isText(key, MAX_KEY_LENGTH) && (kind === 'apiKey' || kind === 'oauth') && isText(model, MAX_NAME_LENGTH);
  if (!isShaped || (variant !== undefined && !isText(variant, MAX_NAME_LENGTH))) {
    throw new Error('Invalid model lend');
  }

  return { providerId, key, kind, model, ...(variant === undefined ? {} : { variant }) };
}

/** What a cloud calls a provider's models once a person lends it: `desktop-openai:gpt-5` comes from `openai`. */
export const LENT_PROVIDER_PREFIX = 'desktop-';

/** The provider a lent model belongs to, or undefined for a model that is not lent. */
export function lentProviderOf(model: unknown): string | undefined {
  if (typeof model !== 'string' || !model.startsWith(LENT_PROVIDER_PREFIX)) {
    return undefined;
  }

  const provider = model.slice(LENT_PROVIDER_PREFIX.length).split(':')[0];

  return provider || undefined;
}

const MAX_MODELS = 1000;
const MAX_VARIANTS = 32;
const MODALITIES: readonly Modality[] = ['text', 'image', 'audio', 'video', 'pdf'];

const modalitiesOf = (value: unknown): Modality[] | undefined => {
  if (!Array.isArray(value)) {
    return undefined;
  }

  return value.filter((entry): entry is Modality => MODALITIES.includes(entry as Modality));
};

/**
 * The models a person's desktop listed for a provider they lend, as the cloud takes them: only the fields it uses, each checked. The
 * list is the person's own word about their own account, so what the cloud does not need or understand is dropped, not trusted.
 */
export function parseLentModels(value: unknown, providerId: string): Omit<ModelEntry, 'source'>[] {
  if (!Array.isArray(value) || value.length > MAX_MODELS) {
    throw new Error('Invalid model list');
  }

  return value.flatMap((entry): Omit<ModelEntry, 'source'>[] => {
    if (typeof entry !== 'object' || entry === null || !isText((entry as { id?: unknown }).id, MAX_NAME_LENGTH)) {
      return [];
    }

    const { id, name, variants, modalities, vision, contextWindow } = entry as Record<string, unknown>;
    const input = modalitiesOf((modalities as { input?: unknown } | undefined)?.input);
    const output = modalitiesOf((modalities as { output?: unknown } | undefined)?.output);

    return [
      {
        provider: providerId,
        id: id as string,
        ...(isText(name, MAX_NAME_LENGTH) ? { name } : {}),
        ...(Array.isArray(variants)
          ? { variants: variants.filter((variant): variant is string => isText(variant, MAX_NAME_LENGTH)).slice(0, MAX_VARIANTS) }
          : {}),
        ...(input ? { modalities: { input, ...(output ? { output } : {}) } } : {}),
        ...(typeof vision === 'boolean' ? { vision } : {}),
        ...(typeof contextWindow === 'number' && Number.isFinite(contextWindow) && contextWindow > 0 ? { contextWindow: Math.floor(contextWindow) } : {})
      }
    ];
  });
}
