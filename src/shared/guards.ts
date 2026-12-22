/** A plain object with unknown contents: what JSON from outside looks like until it has been checked. */
export const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** The value if it is a string, otherwise undefined. */
export const str = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined);
