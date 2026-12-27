import { theme } from './active';

const isPlain = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** `defaults` with what the theme says in its place, field by field. A field the theme leaves out keeps the feature's own words. */
export function mergeWords(defaults: Record<string, unknown>, override: Record<string, unknown>): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...defaults };
  for (const [key, value] of Object.entries(override)) {
    const own = defaults[key];
    merged[key] = isPlain(own) && isPlain(value) ? mergeWords(own, value) : value;
  }

  return merged;
}

/**
 * The words a feature ships with, reworded wherever the theme sets `theme.featureCopy[id]`. A feature keeps its words in its own
 * `copy.ts` and builds them with this, so a theme can still change them without the core knowing the feature.
 */
export function featureCopy<Words extends object>(id: string, defaults: Words): Words {
  const override = theme.featureCopy?.[id];

  return override ? (mergeWords(defaults as Record<string, unknown>, override) as Words) : defaults;
}
