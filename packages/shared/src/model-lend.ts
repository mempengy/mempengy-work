import type { Modality, ModelModalities } from './provider';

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
  /** Input/output modalities reported by Desktop's model listing for this lent model. */
  modalities?: ModelModalities;
  /** Context window reported by Desktop's model listing for this lent model. */
  contextWindow?: number;
}

const MAX_KEY_LENGTH = 16_384;
const MAX_NAME_LENGTH = 200;
const MAX_CONTEXT_WINDOW = 10_000_000;
const VALID_MODALITIES: ReadonlySet<string> = new Set<Modality>(['text', 'image', 'audio', 'video', 'pdf']);

const isText = (value: unknown, maxLength: number): value is string => typeof value === 'string' && value.length > 0 && value.length <= maxLength;
const isOptionalText = (value: unknown, maxLength: number): value is string | undefined => value === undefined || isText(value, maxLength);
const isModalityList = (value: unknown): value is Modality[] =>
  Array.isArray(value) && value.length <= VALID_MODALITIES.size && value.every((item) => typeof item === 'string' && VALID_MODALITIES.has(item));
const isOptionalModalities = (value: unknown): value is ModelModalities | undefined => {
  if (value === undefined) {
    return true;
  }

  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }

  const { input, output } = value as Record<string, unknown>;

  return isModalityList(input) && (output === undefined || isModalityList(output));
};

const isOptionalContextWindow = (value: unknown): value is number | undefined =>
  value === undefined || (typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= MAX_CONTEXT_WINDOW);

function isValidLend(record: Record<string, unknown>): boolean {
  return (
    isText(record.providerId, MAX_NAME_LENGTH) &&
    isText(record.key, MAX_KEY_LENGTH) &&
    (record.kind === 'apiKey' || record.kind === 'oauth') &&
    isText(record.model, MAX_NAME_LENGTH) &&
    isOptionalText(record.variant, MAX_NAME_LENGTH) &&
    isOptionalModalities(record.modalities) &&
    isOptionalContextWindow(record.contextWindow)
  );
}

function normalizeModalities(modalities: ModelModalities): ModelModalities {
  return {
    input: [...modalities.input],
    ...(modalities.output === undefined ? {} : { output: [...modalities.output] })
  };
}

/** The lend a request carries, or undefined when it carries none. Throws on one that is malformed, so a bad request is refused whole. */
export function parseModelLend(value: unknown): ModelLend | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }

  if (typeof value !== 'object' || !isValidLend(value as Record<string, unknown>)) {
    throw new Error('Invalid model lend');
  }

  const { providerId, key, kind, model, variant, modalities, contextWindow } = value as ModelLend;

  return {
    providerId,
    key,
    kind,
    model,
    ...(variant === undefined ? {} : { variant }),
    ...(modalities === undefined ? {} : { modalities: normalizeModalities(modalities) }),
    ...(contextWindow === undefined ? {} : { contextWindow })
  };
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
