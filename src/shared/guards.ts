/** A plain object with unknown contents: what JSON from outside looks like until it has been checked. */
export const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The value if it is a string, otherwise undefined. */
export const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
