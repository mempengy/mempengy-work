export type AttributeType = 'string' | 'path-segment' | 'integer';

export interface AttributeSpec {
  /** Where to read the value in the authenticator's claims. Dots reach into objects: `profile.uid`. */
  claim: string;
  as: AttributeType;
  min?: number;
  max?: number;
  /** Used when the claim is missing, never when it is present but invalid. */
  fallback?: string | number;
  required?: boolean;
  /** Plain words shown to the user when a required value is missing. */
  missingMessage?: string;
}

/** A value is wrong, or a required one is missing. The message is safe to show to the user. */
export class AttributeError extends Error {
  constructor(
    message: string,
    readonly isMissing: boolean
  ) {
    super(message);
    this.name = 'AttributeError';
  }
}

function readClaim(claims: Record<string, unknown>, path: string): unknown {
  let current: unknown = claims;
  for (const part of path.split('.')) {
    if (!current || typeof current !== 'object' || Array.isArray(current) || !Object.hasOwn(current, part)) {
      return undefined;
    }

    current = (current as Record<string, unknown>)[part];
  }

  return current;
}

function invalidValue(name: string): AttributeError {
  return new AttributeError(`Your account has an invalid ${name}. Ask your administrator.`, false);
}

function convertInteger(name: string, spec: AttributeSpec, raw: unknown): number {
  const value = typeof raw === 'string' && /^-?\d+$/.test(raw.trim()) ? Number(raw) : raw;
  const isInRange = typeof value === 'number' && (spec.min === undefined || value >= spec.min) && (spec.max === undefined || value <= spec.max);
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || !isInRange) {
    throw invalidValue(name);
  }

  return value;
}

function isUnsafeSegment(text: string): boolean {
  return text === '' || text.includes('/') || text.includes('\\') || text.includes('..') || text.includes('\0');
}

function convert(name: string, spec: AttributeSpec, raw: unknown): string | number {
  if (spec.as === 'integer') {
    return convertInteger(name, spec, raw);
  }

  if (typeof raw !== 'string' && typeof raw !== 'number') {
    throw invalidValue(name);
  }

  const text = String(raw);
  if (text === '' || (spec.as === 'path-segment' && isUnsafeSegment(text))) {
    throw invalidValue(name);
  }

  return text;
}

/**
 * Reads the administrator's named attributes from claims. A missing value uses `fallback`, then is left out, unless `required`, which is an error.
 * A present value that fails its type or limits is always an error and never falls back, so a misconfigured identity provider is not hidden.
 * The Hub has no idea what an attribute means: `uid` and `gid` are only names.
 */
export function extractAttributes(specs: Record<string, AttributeSpec>, claims: Record<string, unknown>): Record<string, string | number> {
  const attributes: Record<string, string | number> = {};
  for (const [name, spec] of Object.entries(specs)) {
    const raw = readClaim(claims, spec.claim);
    if (raw === undefined || raw === null) {
      if (spec.fallback !== undefined) {
        attributes[name] = convert(name, spec, spec.fallback);
      } else if (spec.required) {
        throw new AttributeError(spec.missingMessage ?? `Your account has no ${name}. Ask your administrator.`, true);
      }

      continue;
    }

    attributes[name] = convert(name, spec, raw);
  }

  return attributes;
}

const ATTRIBUTE_TYPES: readonly string[] = ['string', 'path-segment', 'integer'];

function isValidShape(name: string, entry: Record<string, unknown>, as: string): boolean {
  const hasBadLimit = (['min', 'max'] as const).some((limit) => entry[limit] !== undefined && typeof entry[limit] !== 'number');
  const hasBadMessage = entry.missingMessage !== undefined && typeof entry.missingMessage !== 'string';
  const hasGoodClaim = typeof entry.claim === 'string' && entry.claim !== '';

  return /^[a-zA-Z][a-zA-Z0-9_]*$/.test(name) && hasGoodClaim && ATTRIBUTE_TYPES.includes(as) && !hasBadLimit && !hasBadMessage;
}

function parseOneSpec(name: string, raw: unknown): AttributeSpec {
  const entry = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const as = String(entry.as ?? 'string');
  if (!isValidShape(name, entry, as)) {
    throw new Error(`Invalid attribute ${name}`);
  }

  return {
    claim: entry.claim as string,
    as: as as AttributeType,
    ...(entry.min === undefined ? {} : { min: entry.min as number }),
    ...(entry.max === undefined ? {} : { max: entry.max as number }),
    ...(entry.fallback === undefined ? {} : { fallback: entry.fallback as string | number }),
    ...(entry.required === true ? { required: true } : {}),
    ...(entry.missingMessage === undefined ? {} : { missingMessage: entry.missingMessage as string })
  };
}

/** Validates the `attributes` map of one authenticator in the configuration. */
export function parseAttributeSpecs(value: unknown): Record<string, AttributeSpec> {
  if (value === undefined) {
    return {};
  }

  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Invalid attributes');
  }

  return Object.fromEntries(Object.entries(value).map(([name, raw]) => [name, parseOneSpec(name, raw)]));
}
