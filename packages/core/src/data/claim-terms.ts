/** How long a claim on a part of an artifact holds unless it is renewed. */
export const CLAIM_TTL_MS = 600_000;

/** How long a part is held for the one that reached the head of the line, until it works on it. */
export const RESERVE_TTL_MS = 120_000;
